/**
 * The bot's half of /update on the locked layout.
 *
 * The havn user cannot write its own code there. So `/update apply` drops a
 * tiny request file in the store, a root path unit notices it, installs the
 * release, restarts havn and leaves a status file for the bot to read on boot.
 */
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { clearRestartNotice, pendingRestartNotice, rememberRestartNotice, type RestartNotice } from '../infra/restart.js'
import { UPDATE_REQUEST_NAME, UPDATE_STATUS_FILE } from '../hosted/layout.js'

export type RootUpdateState = 'running' | 'updated' | 'failed' | 'rolled_back' | 'current'

export interface RootUpdateStatus {
  state: RootUpdateState
  from: string
  to?: string
  reason?: string
  at: number
}

/** Ask root to install the latest release. Temp file plus rename, never partial. */
export function requestRootUpdate(storeDir: string, now: () => number = Date.now): void {
  mkdirSync(storeDir, { recursive: true })
  const final = join(storeDir, UPDATE_REQUEST_NAME)
  const tmp = join(storeDir, `.${UPDATE_REQUEST_NAME}.${process.pid}.tmp`)
  const body = JSON.stringify({ want: 'latest', at: now() })
  const fd = openSync(tmp, 'w', 0o600)
  try {
    writeSync(fd, body)
  } finally {
    closeSync(fd)
  }
  try {
    renameSync(tmp, final)
  } catch (err) {
    try { unlinkSync(tmp) } catch { /* nothing to clean */ }
    throw err
  }
}

const STATES: readonly string[] = ['running', 'updated', 'failed', 'rolled_back', 'current']

/** The status root left, or null when there is none or it is not readable. */
export function readRootUpdateStatus(
  path: string = UPDATE_STATUS_FILE,
  read: (p: string) => string = (p) => readFileSync(p, 'utf-8'),
): RootUpdateStatus | null {
  try {
    const parsed = JSON.parse(read(path)) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return null
    if (typeof parsed.state !== 'string' || !STATES.includes(parsed.state)) return null
    if (typeof parsed.at !== 'number' || !Number.isFinite(parsed.at)) return null
    return {
      state: parsed.state as RootUpdateState,
      from: typeof parsed.from === 'string' ? parsed.from : '',
      to: typeof parsed.to === 'string' ? parsed.to : undefined,
      reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
      at: parsed.at,
    }
  } catch {
    return null
  }
}

const PLAIN_VERSION = /^\d+\.\d+\.\d+$/
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/** A failure reason fit to show the owner: short, non-empty, no control characters. Otherwise null. */
export function safeReason(reason: string | undefined): string | null {
  return typeof reason === 'string' && reason.length > 0 && reason.length <= 200 && !CONTROL_CHARS.test(reason) ? reason : null
}

/**
 * What to tell the owner. Root wrote the status, but nothing in it is echoed
 * unless it looks like what it should be: versions are plain, a reason is short
 * and has no control characters. Anything else gets a generic line.
 */
export function rootUpdateNotice(s: RootUpdateStatus): string | null {
  if (s.state === 'running') return null
  const fromOk = PLAIN_VERSION.test(s.from)
  const toOk = typeof s.to === 'string' && PLAIN_VERSION.test(s.to)
  switch (s.state) {
    case 'updated':
      return toOk ? `Updated to v${s.to}.` : 'The update finished.'
    case 'current':
      return fromOk ? `Already on the latest version, v${s.from}.` : 'The update finished.'
    case 'rolled_back':
      return toOk && fromOk
        ? `v${s.to} did not start, so I went back to v${s.from}.`
        : 'The update did not start, so I went back to the previous version.'
    case 'failed': {
      const reasonOk = safeReason(s.reason) !== null
      if (!fromOk) return reasonOk ? `The update did not install: ${s.reason}.` : 'The update did not install.'
      return reasonOk
        ? `The update did not install: ${s.reason}. Still on v${s.from}.`
        : `The update did not install. Still on v${s.from}.`
    }
    default:
      return 'The update finished.'
  }
}

/**
 * A `running` status this old is a root that died mid-update, not an update in
 * progress. Above the root step's own limits (about 44 minutes, unit timeout 50).
 */
export const STALE_RUNNING_MS = 60 * 60 * 1000

export function runningIsStale(s: RootUpdateStatus, now: number): boolean {
  return s.state === 'running' && now - s.at > STALE_RUNNING_MS
}

export const UPDATE_TIMEOUT_NOTICE =
  "The update is taking longer than expected. I'll keep running on the current version."

export type UpdateApplyPlan =
  | { kind: 'in_place' }
  | { kind: 'already_running'; reply: string }
  | { kind: 'ask_root'; reply: string }

/** Which way `/update apply` goes. Pure, so it can be tested without the bot. */
export function planUpdateCommand(
  locked: boolean,
  status: RootUpdateStatus | null,
  now: number = Date.now(),
): UpdateApplyPlan {
  if (!locked) return { kind: 'in_place' }
  if (status?.state === 'running' && !runningIsStale(status, now)) return { kind: 'already_running', reply: 'An update is already running.' }
  return { kind: 'ask_root', reply: "Updating now. I'll restart and tell you when it's done." }
}

export interface WatchOptions {
  /** Keep waiting when no newer status exists yet (the apply side, before root has started). */
  patient?: boolean
  pending?: () => RestartNotice | null
  clear?: () => void
  /** Mark the pending notice as timed out, keeping it pending. */
  markTimedOut?: () => void
  read?: () => RootUpdateStatus | null
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  send: (chatId: string, text: string) => Promise<void>
  pollMs?: number
  timeoutMs?: number
}

export type WatchResult = 'none' | 'fallback' | 'sent' | 'timeout'

/**
 * Wait for root's final word on an update and tell the owner once. The notice is
 * cleared before the send, in the same synchronous step as the check, so two
 * watchers (boot and apply) cannot both send.
 *
 * After 15 minutes the owner hears that it is taking longer, once (the notice
 * is marked, not cleared), and the watch goes on: the final result still
 * comes, from this watcher or from the boot watcher after root restarts us.
 * Only a `running` status old enough to mean root died ends it without one.
 */
export async function watchRootUpdate(opts: WatchOptions): Promise<WatchResult> {
  const pending = opts.pending ?? (() => pendingRestartNotice())
  const clear = opts.clear ?? (() => clearRestartNotice())
  const markTimedOut = opts.markTimedOut ?? (() => {
    const n = pendingRestartNotice()
    if (n) rememberRestartNotice({ ...n, timedOut: true })
  })
  const read = opts.read ?? (() => readRootUpdateStatus())
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const pollMs = opts.pollMs ?? 3000
  // Root writes `running` before it stages (download, npm ci, build), which can take minutes.
  const timeoutMs = opts.timeoutMs ?? 15 * 60 * 1000
  const start = now()
  let told = false

  const claim = (): RestartNotice | null => {
    const n = pending()
    if (!n) return null
    clear()
    return n
  }

  for (;;) {
    const notice = pending()
    if (!notice) return 'none'
    const status = read()
    const newer = !!status && (notice.at === undefined || status.at > notice.at)
    if (!status || !newer) {
      if (!opts.patient) return 'fallback'
    } else if (status.state !== 'running') {
      const text = rootUpdateNotice(status)
      const n = claim()
      if (!n) return 'none'
      if (text) await opts.send(n.chatId, text)
      return 'sent'
    } else if (runningIsStale(status, now())) {
      const n = claim()
      if (!n) return 'none'
      if (!n.timedOut && !told) await opts.send(n.chatId, UPDATE_TIMEOUT_NOTICE)
      return 'timeout'
    }
    if (now() - start >= timeoutMs && !notice.timedOut && !told) {
      // Checked and marked in one synchronous step, so the line goes out once.
      // `told` holds even if the mark could not be saved.
      told = true
      markTimedOut()
      await opts.send(notice.chatId, UPDATE_TIMEOUT_NOTICE)
    }
    await sleep(pollMs)
  }
}

/**
 * The bot's half of /update on the locked layout.
 *
 * The havn user cannot write its own code there. So `/update apply` drops a
 * tiny request file in the store, a root path unit notices it, installs the
 * release, restarts havn and leaves a status file for the bot to read on boot.
 */
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { join } from 'node:path'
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
      const reasonOk = typeof s.reason === 'string' && s.reason.length > 0 &&
        s.reason.length <= 200 && !CONTROL_CHARS.test(s.reason)
      if (!fromOk) return reasonOk ? `The update did not install: ${s.reason}.` : 'The update did not install.'
      return reasonOk
        ? `The update did not install: ${s.reason}. Still on v${s.from}.`
        : `The update did not install. Still on v${s.from}.`
    }
    default:
      return 'The update finished.'
  }
}

export type UpdateApplyPlan =
  | { kind: 'in_place' }
  | { kind: 'already_running'; reply: string }
  | { kind: 'ask_root'; reply: string }

/** Which way `/update apply` goes. Pure, so it can be tested without the bot. */
export function planUpdateCommand(locked: boolean, status: RootUpdateStatus | null): UpdateApplyPlan {
  if (!locked) return { kind: 'in_place' }
  if (status?.state === 'running') return { kind: 'already_running', reply: 'An update is already running.' }
  return { kind: 'ask_root', reply: "Updating now. I'll restart and tell you when it's done." }
}

/** The boot line for a pending restart notice, or null to use the usual one. */
export function bootNoticeFromRoot(
  noticeAt: number | undefined,
  status: RootUpdateStatus | null,
): string | null {
  if (!status) return null
  if (noticeAt !== undefined && !(status.at > noticeAt)) return null
  return rootUpdateNotice(status)
}

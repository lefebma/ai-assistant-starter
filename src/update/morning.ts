/**
 * The morning "what's new" message after an overnight install.
 *
 * The install restarts the process, so the attempt record (written before the
 * request, see auto-service.ts) is the only memory that the update was
 * automatic. At boot it is matched against what actually happened:
 *  - unlocked layout: applyUpdate ran in-process and left no status file, so
 *    the running version equalling the target is the proof;
 *  - locked layout: root's status file says failed or rolled_back for that target.
 * Anything else, including a manual /update apply (no attempt), says nothing.
 */
import { logger } from '../logger.js'
import { installTimezone } from '../env.js'
import { getQuietHours, quietUntil } from '../proactive/settings.js'
import type { QuietHours } from '../proactive/settings.js'
import { userFacingBullets } from './changelog.js'
import { safeReason, type RootUpdateStatus } from './root-request.js'
import {
  clearAttempt,
  clearFailure,
  clearPendingMorning,
  getAttempt,
  getPendingMorning,
  recordAttempt,
  recordFailure,
  setPendingMorning,
  type AutoUpdateAttempt,
} from './auto-state.js'

/**
 * An automatic install that did not go through: counted once, told once in
 * the morning, and the attempt kept (so the retry gap still applies) but
 * marked handled so nothing counts it again.
 */
export function settleFailure(attempt: AutoUpdateAttempt, reason: string, now: number): void {
  recordFailure(attempt.to, now)
  setPendingMorning({ version: attempt.to, from: attempt.from, at: now, failed: reason })
  recordAttempt({ ...attempt, handled: true })
}

/**
 * A boot can only claim an automatic install this long after the attempt.
 * Root takes about 44 minutes at most; anything later is some other restart,
 * such as a manual /update apply days afterwards.
 */
export const BOOT_MATCH_MS = 3 * 3600_000

export type BootOutcome =
  | { kind: 'none' }
  | { kind: 'updated'; version: string; from: string }
  | { kind: 'failed'; version: string; reason?: string }
  /** Running a version that is neither the old one nor the target: the attempt is over, but not as planned. */
  | { kind: 'drift'; version: string }
  /** The attempt is too old for this boot to say anything about it. */
  | { kind: 'stale' }

/** Root's status file says this attempt failed: terminal state, same target, written after the attempt. */
function rootFailed(status: RootUpdateStatus | null, attempt: AutoUpdateAttempt): status is RootUpdateStatus {
  return !!status && (status.state === 'failed' || status.state === 'rolled_back') && status.to === attempt.to && status.at >= attempt.at
}

export function classifyBoot(
  status: RootUpdateStatus | null,
  attempt: AutoUpdateAttempt | null,
  now: number,
  runningVersion: string,
): BootOutcome {
  if (!attempt || attempt.handled) return { kind: 'none' }
  const fresh = now - attempt.at <= BOOT_MATCH_MS
  // A held restart may come hours later; the files were already the target, so
  // booting on it is this install whenever it happens.
  if ((fresh || attempt.restartHeld === true) && runningVersion === attempt.to) return { kind: 'updated', version: attempt.to, from: attempt.from }
  if (rootFailed(status, attempt)) return { kind: 'failed', version: attempt.to, reason: status.reason }
  if (!fresh) return { kind: 'stale' }
  if (runningVersion !== attempt.from && cmp(runningVersion, attempt.from) > 0) return { kind: 'drift', version: attempt.to }
  return { kind: 'none' }
}

/**
 * Count a root failure for the open attempt, once. Called at boot and at the
 * start of every auto-update and morning pass, because root can fail without
 * restarting the bot, and then no boot ever sees it. True when it counted one.
 */
export function settleRootFailure(status: RootUpdateStatus | null, now: number): boolean {
  const attempt = getAttempt()
  if (!attempt || attempt.handled || !rootFailed(status, attempt)) return false
  settleFailure(attempt, status.reason ?? '', now)
  return true
}

const FOOTER = 'You can turn overnight updates off in Settings, General.'

export function renderMorning(p: { version: string; bullets: string[]; failed?: string }): string {
  if (p.failed !== undefined) {
    // Root and the in-process updater write this; only a short plain reason is echoed.
    const reason = safeReason(p.failed)
    const why = reason ? ` (${reason})` : ''
    return `The overnight update to v${p.version} did not go through${why}. Your assistant is still working on the version it had. /update apply installs it by hand.`
  }
  const head = `Updated overnight to v${p.version}`
  const list = p.bullets.length ? `\n\n${p.bullets.map((b) => `- ${b}`).join('\n')}` : ''
  return `${head}${list}\n\n${FOOTER}`
}

const VERSION_HEADING = /^## v?(\d+)\.(\d+)\.(\d+)\s*(?:-\s+\S+)?\s*$/
const parts = (v: string): number[] => v.replace(/^v/, '').split('.').map((n) => Number(n))
function cmp(a: string, b: string): number {
  const x = parts(a)
  const y = parts(b)
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}

/** Release headings in CHANGELOG text with from < v <= to, newest first. Falls back to the target alone. */
export function versionsBetween(changelogText: string, from: string, to: string): string[] {
  const found: string[] = []
  for (const line of changelogText.split(/\r?\n/)) {
    const m = VERSION_HEADING.exec(line)
    if (!m) continue
    const v = `${m[1]}.${m[2]}.${m[3]}`
    if (cmp(v, from) > 0 && cmp(v, to) <= 0) found.push(v)
  }
  if (!found.includes(to)) found.push(to)
  return found.sort((a, b) => cmp(b, a))
}

export interface QueueMorningDeps {
  status: () => RootUpdateStatus | null
  runningVersion: string
  now?: () => number
}

/** Once at boot: turn what the attempt record and the status say into a pending message. */
export async function queueMorningMessage(deps: QueueMorningDeps): Promise<void> {
  try {
    const now = (deps.now ?? Date.now)()
    const attempt = getAttempt()
    const outcome = classifyBoot(deps.status(), attempt, now, deps.runningVersion)
    if (outcome.kind === 'updated') {
      clearFailure()
      setPendingMorning({ version: outcome.version, from: outcome.from, at: now })
      clearAttempt()
    } else if (outcome.kind === 'failed' && attempt) {
      settleFailure(attempt, outcome.reason ?? '', now)
    } else if (outcome.kind === 'drift' && attempt) {
      // Something else landed. Counted so a repeat cannot loop; nothing is said.
      recordFailure(outcome.version, now)
      recordAttempt({ ...attempt, handled: true })
    } else if (outcome.kind === 'stale' && attempt) {
      // Retired, so a later manual install of the same version can never match it.
      recordAttempt({ ...attempt, handled: true })
    }
  } catch (err) {
    logger.warn({ err }, 'Morning message: could not classify the boot')
  }
}

export interface MorningDeps {
  notify: (text: string) => Promise<void>
  /** Root's status file, so a failure that left the bot running is told too. */
  status?: () => RootUpdateStatus | null
  changelog: (version: string) => Promise<string | null>
  /** Releases from `from` (exclusive) to `to`, newest first. Default: just `to`. */
  versions?: (from: string, to: string) => string[]
  now?: () => number
  timeZone?: () => string
  quiet?: () => QuietHours | null
}

const MAX_BULLETS = 6

export async function runMorningOnce(deps: MorningDeps): Promise<boolean> {
  try {
    const now = (deps.now ?? Date.now)()
    if (deps.status) settleRootFailure(deps.status(), now)
    const pending = getPendingMorning()
    if (!pending) return false
    // Computed fresh: the owner may have changed quiet hours or time zone since the install.
    if (quietUntil(now, (deps.timeZone ?? installTimezone)(), (deps.quiet ?? getQuietHours)()) !== null) return false

    let text: string
    if (pending.failed !== undefined) {
      text = renderMorning({ version: pending.version, bullets: [], failed: pending.failed })
    } else {
      const versions = deps.versions ? deps.versions(pending.from, pending.version) : [pending.version]
      const bullets: string[] = []
      for (const v of versions) {
        if (bullets.length >= MAX_BULLETS) break
        try {
          bullets.push(...userFacingBullets(await deps.changelog(v), MAX_BULLETS - bullets.length))
        } catch {
          // A version whose notes cannot be fetched is left out.
        }
      }
      text = renderMorning({ version: pending.version, bullets })
    }
    try {
      await deps.notify(text)
    } catch (err) {
      logger.warn({ err }, 'Morning message: could not send')
      return false
    }
    clearPendingMorning()
    logger.info({ version: pending.version }, 'Morning message sent')
    return true
  } catch (err) {
    logger.warn({ err }, 'Morning message: pass failed')
    return false
  }
}

export const MORNING_INTERVAL_MS = 5 * 60_000
let timer: ReturnType<typeof setInterval> | undefined
let inFlight = false

export function initMorningMessage(deps: MorningDeps): void {
  stopMorningMessage()
  timer = setInterval(() => {
    // One pass at a time: a slow send must not be overlapped and sent twice.
    if (inFlight) return
    inFlight = true
    void runMorningOnce(deps)
      .catch(() => {})
      .finally(() => { inFlight = false })
  }, MORNING_INTERVAL_MS)
  logger.info('Morning message service started')
}

export function stopMorningMessage(): void {
  if (timer) clearInterval(timer)
  timer = undefined
  inFlight = false
}

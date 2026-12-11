/**
 * The timer around overnight auto-install. Every rule lives in auto.ts; this
 * supplies the clock, the network and the way an install is requested.
 *
 * The attempt record is written BEFORE the install is requested. The install
 * restarts this process, so a record written afterwards would never exist and
 * the morning message could not tell an automatic update from a manual one.
 */
import { logger } from '../logger.js'
import { installTimezone } from '../env.js'
import { getQuietHours } from '../proactive/settings.js'
import type { QuietHours } from '../proactive/settings.js'
import { inQuietHours } from '../email-alerts/rules.js'
import { decideAutoInstall, MAX_FAILURES, MIN_WINDOW_HOURS, SOAK_MS, quietWindowHours, type AutoInstallDecision } from './auto.js'
import { getAutoUpdate, getAttempt, getFailure, recordAttempt } from './auto-state.js'
import { manualInSpan } from './changelog.js'
import { getCurrentVersion } from '../updater.js'
import { settleFailure, settleRootFailure } from './morning.js'
import type { RootUpdateStatus } from './root-request.js'

/** What an in-process install reported. Root installs report through the status file instead. */
export interface InstallOutcome {
  success: boolean
  reason?: string
  /** Installed, but work started meanwhile, so the restart waits for a later pass. */
  restartHeld?: boolean
}

export interface AutoUpdateDeps {
  check: () => Promise<{ currentVersion: string; latestVersion: string | null; updateAvailable: boolean }>
  /** The latest GitHub release: its tag and when it was published. */
  release: () => Promise<{ tag: string; publishedAt: number | null }>
  /** The whole CHANGELOG.md at the latest release's tag; null when it cannot be read. */
  changelogText: (version: string) => Promise<string | null>
  /** Any turn, queued web message, scheduled run or voice call, in any chat. */
  busy: () => boolean
  restartPending: () => boolean
  /** Why this box cannot install by itself (see installBlockedReason), or null. */
  installBlocked?: () => string | null
  /**
   * Ask for the install. On success the process is restarted by it. An
   * in-process install says how it went; a root request returns nothing and
   * reports through root's status file.
   */
  requestInstall: (version: string) => void | InstallOutcome | Promise<void | InstallOutcome>
  /** The version in the files on disk (VERSION). Default: getCurrentVersion. */
  diskVersion?: () => string
  /** Restart through the normal shutdown path; used to finish a held restart. */
  restart?: () => void
  /** Root's status file, read each pass so a failure that left this process running is counted. */
  rootStatus?: () => RootUpdateStatus | null
  now?: () => number
  timeZone?: () => string
  quiet?: () => QuietHours | null
}

/** Half-hourly: the window is hours long and the check is one small request. */
export const AUTO_CHECK_INTERVAL_MS = 30 * 60_000

/** After the soak, how long a release may wait for an overnight install before the notice speaks again. */
export const NOTICE_GRACE_MS = 72 * 3600_000

export interface WillInstallInput {
  version: string
  /** The manual marker; null when the notes could not be read (then it will not install). */
  manual: boolean | null
  /** When the GitHub release with this version's tag was published; null when unknown. */
  publishedAt: number | null
  now?: number
  quiet?: QuietHours | null
  /** The box cannot install by itself (see installBlockedReason). */
  blocked?: boolean
}

/**
 * Whether auto-update is going to install this version by itself, which is
 * the only time the "a new version is out" notice should stay quiet. Looks at
 * the switch, the quiet window's length, the manual marker, the failure count
 * and the release's age; not the clock or load, since those pass by
 * themselves. A release that has waited 72 hours past its soak without
 * installing is one the box is evidently not getting to, so the owner hears
 * about it.
 */
export function autoWillInstall(i: WillInstallInput): boolean {
  if (!getAutoUpdate() || i.manual !== false || i.blocked) return false
  const quiet = i.quiet === undefined ? getQuietHours() : i.quiet
  if (quietWindowHours(quiet) < MIN_WINDOW_HOURS) return false
  if (i.publishedAt === null) return false
  if ((i.now ?? Date.now()) - i.publishedAt > SOAK_MS + NOTICE_GRACE_MS) return false
  const failure = getFailure()
  return !(failure && failure.version === i.version && failure.count >= MAX_FAILURES)
}

export async function runAutoUpdateOnce(deps: AutoUpdateDeps): Promise<AutoInstallDecision> {
  try {
    return await passOnce(deps)
  } catch (err) {
    // A database or settings error must never become an unhandled rejection.
    logger.warn({ err }, 'Auto-update: pass failed')
    return { install: false, reason: 'auto-update pass failed' }
  }
}

async function passOnce(deps: AutoUpdateDeps): Promise<AutoInstallDecision> {
  const no = (reason: string): AutoInstallDecision => ({ install: false, reason })
  const now = (deps.now ?? Date.now)()
  // First, whatever the switch says: a root failure that left this process
  // running is counted here, since no boot will see it.
  if (deps.rootStatus) settleRootFailure(deps.rootStatus(), now)
  const enabled = getAutoUpdate()
  // Cheap exits first: nothing below touches the network while the switch is off.
  if (!enabled) return no('auto-update is off')
  const quiet = (deps.quiet ?? getQuietHours)()
  const timeZone = (deps.timeZone ?? installTimezone)()
  if (!quiet || !inQuietHours(new Date(now), timeZone, quiet.start, quiet.end)) return no('not in quiet hours')
  // A restart this service held after its own install: finish it once nothing
  // runs. Only while this process still runs the old code over the target's files.
  const open = getAttempt()
  if (open?.restartHeld && !open.handled && deps.restart && deps.restartPending() && (deps.diskVersion ?? getCurrentVersion)() === open.to) {
    if (deps.busy()) return no('restart held until the work in progress is done')
    logger.info({ to: open.to }, 'Auto-update: restarting into the installed update')
    deps.restart()
    return no('restarting into the installed update')
  }
  const blocked = deps.installBlocked?.() ?? null
  if (blocked) return no(blocked)

  let decision: AutoInstallDecision
  let status: Awaited<ReturnType<AutoUpdateDeps['check']>>
  let release: { tag: string; publishedAt: number | null } | null = null
  try {
    status = await deps.check()
    const offered = status.updateAvailable && status.latestVersion ? status.latestVersion : null
    release = offered ? await deps.release() : null
    // Every release the install skips over is checked, not only the target.
    // Unreadable notes are null, not "not manual": the gate refuses on null.
    const notes = offered ? await deps.changelogText(offered).catch(() => null) : null
    decision = decideAutoInstall({
      enabled,
      currentVersion: status.currentVersion,
      latestVersion: status.latestVersion,
      updateAvailable: status.updateAvailable,
      publishedAt: release?.publishedAt ?? null,
      manual: offered ? manualInSpan(notes, status.currentVersion, offered) : null,
      releaseMatches: !!offered && !!release && sameVersion(release.tag, offered),
      now,
      timeZone,
      quiet,
      busy: deps.busy(),
      restartPending: deps.restartPending(),
      lastAttemptAt: getAttempt()?.at ?? null,
      failure: getFailure(),
    })
  } catch (err) {
    logger.debug({ err }, 'Auto-update: check failed')
    return no('could not check for an update')
  }
  if (!decision.install) {
    logger.debug({ reason: decision.reason }, 'Auto-update: not installing')
    return decision
  }
  // Root installs whatever is latest when it runs, so look again right before
  // asking: a release that landed while deciding has not soaked.
  try {
    const again = await deps.check()
    const releaseAgain = await deps.release()
    if (again.latestVersion !== decision.version || !sameVersion(releaseAgain.tag, decision.version) || releaseAgain.publishedAt !== release?.publishedAt) {
      logger.info({ decided: decision.version, now: again.latestVersion }, 'Auto-update: the latest release changed, not installing')
      return no('the latest release changed while deciding')
    }
  } catch (err) {
    logger.debug({ err }, 'Auto-update: re-check failed')
    return no('could not check for an update')
  }
  // Written first: the install restarts this process.
  const attempt = { at: now, from: status.currentVersion, to: decision.version }
  recordAttempt(attempt)
  logger.info({ from: status.currentVersion, to: decision.version }, 'Auto-update: installing')
  let outcome: void | InstallOutcome
  try {
    outcome = await deps.requestInstall(decision.version)
  } catch (err) {
    logger.warn({ err }, 'Auto-update: could not request the install')
    settleFailure(attempt, 'the install could not be started', now)
    return no('could not request the install')
  }
  if (outcome && !outcome.success) {
    logger.warn({ reason: outcome.reason }, 'Auto-update: install failed')
    settleFailure(attempt, outcome.reason ?? '', now)
    return no('install failed')
  }
  if (outcome?.restartHeld) recordAttempt({ ...attempt, restartHeld: true })
  return decision
}

const sameVersion = (tag: string, version: string): boolean => tag.replace(/^v/, '') === version.replace(/^v/, '')

/**
 * An unlocked box installs in this process and only runs the new code after a
 * restart. Without a supervisor to bring it back, an install would leave old
 * code running over new files, so it does not install by itself at all.
 */
export function installBlockedReason(p: { locked: boolean; canSelfRestart: boolean }): string | null {
  return !p.locked && !p.canSelfRestart ? 'cannot restart itself after an update' : null
}

export interface InstallerDeps {
  locked: () => boolean
  requestRoot: () => void
  /** Install exactly this release in process (applyUpdate({ version })). */
  apply: (version: string) => Promise<{ success: boolean; message: string }>
  /** Restart through the normal shutdown path, as /update apply does. */
  restart: () => void
  /** Checked again after the install: work that started meanwhile holds the restart. */
  busy: () => boolean
}

/**
 * The install request. Locked layout: root, which only installs a published
 * release (the pass re-checked the latest one just before). Otherwise the
 * approved release in process, then /update apply's restart, unless something
 * started running during the install: then the restart is held, and a later
 * quiet pass performs it once nothing runs (restartPending stays true, so no
 * further install is tried meanwhile).
 */
export function makeInstaller(d: InstallerDeps): (version: string) => Promise<void | InstallOutcome> {
  return async (version: string) => {
    if (d.locked()) {
      d.requestRoot()
      return
    }
    const r = await d.apply(version)
    if (r.success && d.busy()) {
      logger.info({ version }, 'Auto-update: installed; restart held until the work in progress is done')
      return { success: true, reason: r.message, restartHeld: true }
    }
    if (r.success) d.restart()
    return { success: r.success, reason: r.message }
  }
}

let timer: ReturnType<typeof setInterval> | undefined
let inFlight = false

export function initAutoUpdate(deps: AutoUpdateDeps): void {
  timer = setInterval(() => {
    // One pass at a time: a slow check must not be overlapped by the next tick.
    if (inFlight) return
    inFlight = true
    // Outside quiet hours the pass exits before any network call.
    runAutoUpdateOnce(deps)
      .catch(() => {})
      .finally(() => { inFlight = false })
  }, AUTO_CHECK_INTERVAL_MS)
  logger.info('Auto-update service started')
}

export function stopAutoUpdate(): void {
  if (timer) clearInterval(timer)
  timer = undefined
  inFlight = false
}

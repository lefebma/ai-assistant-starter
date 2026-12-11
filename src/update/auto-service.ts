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
import { decideAutoInstall, MAX_FAILURES, type AutoInstallDecision } from './auto.js'
import { getAutoUpdate, getAttempt, getFailure, recordAttempt } from './auto-state.js'
import { isManualRelease } from './changelog.js'

export interface AutoUpdateDeps {
  check: () => Promise<{ currentVersion: string; latestVersion: string | null; updateAvailable: boolean }>
  release: () => Promise<{ publishedAt: number | null }>
  changelog: (version: string) => Promise<string | null>
  /** A turn, a scheduled run or a web turn is in flight. */
  busy: () => boolean
  restartPending: () => boolean
  /** Ask for the install. The process is expected to be restarted by it. */
  requestInstall: () => void
  now?: () => number
  timeZone?: () => string
  quiet?: () => QuietHours | null
}

/** Half-hourly: the window is hours long and the check is one small request. */
export const AUTO_CHECK_INTERVAL_MS = 30 * 60_000

/**
 * Whether auto-update is going to install this version by itself, which is
 * the only time the "a new version is out" notice should stay quiet. Looks at
 * the switch, the manual marker and the failure count; not the clock or load,
 * since those pass by themselves.
 */
export function autoWillInstall(latestVersion: string, manual: boolean): boolean {
  if (!getAutoUpdate() || manual) return false
  const failure = getFailure()
  return !(failure && failure.version === latestVersion && failure.count >= MAX_FAILURES)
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
  const enabled = getAutoUpdate()
  // Cheap exits first: nothing below touches the network while the switch is off.
  if (!enabled) return no('auto-update is off')
  const quiet = (deps.quiet ?? getQuietHours)()
  const timeZone = (deps.timeZone ?? installTimezone)()
  if (!quiet || !inQuietHours(new Date(now), timeZone, quiet.start, quiet.end)) return no('not in quiet hours')

  let decision: AutoInstallDecision
  let status: Awaited<ReturnType<AutoUpdateDeps['check']>>
  try {
    status = await deps.check()
    const release = status.updateAvailable && status.latestVersion ? await deps.release() : { publishedAt: null }
    const section = status.updateAvailable && status.latestVersion ? await deps.changelog(status.latestVersion).catch(() => null) : null
    decision = decideAutoInstall({
      enabled,
      currentVersion: status.currentVersion,
      latestVersion: status.latestVersion,
      updateAvailable: status.updateAvailable,
      publishedAt: release.publishedAt,
      manual: isManualRelease(section),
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
  // Written first: the install restarts this process.
  recordAttempt({ at: now, from: status.currentVersion, to: decision.version })
  logger.info({ from: status.currentVersion, to: decision.version }, 'Auto-update: installing')
  try {
    deps.requestInstall()
  } catch (err) {
    logger.warn({ err }, 'Auto-update: could not request the install')
    return no('could not request the install')
  }
  return decision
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

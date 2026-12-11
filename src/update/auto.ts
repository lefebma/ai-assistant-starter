/**
 * Overnight auto-install: the decision, and only the decision.
 *
 * Pure, like notice.ts, so the timer that calls it stays trivial and every
 * rule is testable without a clock or a box. Every "no" carries a reason, so a
 * box that does not update can say why in its log. Rules are checked in a
 * fixed order, which keeps the reason deterministic when several apply.
 */
import { inQuietHours } from '../email-alerts/rules.js'
import type { QuietHours } from '../proactive/settings.js'

/** A release must have been out this long before it installs itself. */
export const SOAK_MS = 48 * 3600_000
/** A quiet window shorter than this is too tight to update and restart in. */
export const MIN_WINDOW_HOURS = 2
/** Minimum gap between attempts. */
export const RETRY_GAP_MS = 20 * 3600_000
/** Consecutive failures of one version after which it is left for the owner. */
export const MAX_FAILURES = 2

export interface AutoInstallInput {
  enabled: boolean
  currentVersion: string
  latestVersion: string | null
  updateAvailable: boolean
  /** Epoch ms the release was published, or null when unknown. */
  publishedAt: number | null
  /** The changelog marks this release as one the owner must apply by hand. */
  manual: boolean
  now: number
  timeZone: string
  quiet: QuietHours | null
  busy: boolean
  restartPending: boolean
  lastAttemptAt: number | null
  /** Consecutive failures, counted for one version only. */
  failure: { version: string; count: number } | null
}

export type AutoInstallDecision = { install: true; version: string } | { install: false; reason: string }

function minutes(clock: string): number {
  const [h, m] = clock.split(':').map(Number)
  return (h ?? 0) * 60 + (m ?? 0)
}

/** Length of the quiet window in hours; 0 for none. Handles crossing midnight. */
export function quietWindowHours(q: QuietHours | null): number {
  if (!q) return 0
  const s = minutes(q.start)
  const e = minutes(q.end)
  if (s === e) return 0
  return (s < e ? e - s : 24 * 60 - s + e) / 60
}

export function decideAutoInstall(i: AutoInstallInput): AutoInstallDecision {
  const no = (reason: string): AutoInstallDecision => ({ install: false, reason })
  if (!i.enabled) return no('auto-update is off')
  if (!i.updateAvailable || !i.latestVersion) return no('no update available')
  if (!i.quiet || quietWindowHours(i.quiet) === 0) return no('no quiet hours set')
  if (!inQuietHours(new Date(i.now), i.timeZone, i.quiet.start, i.quiet.end)) return no('not in quiet hours')
  if (quietWindowHours(i.quiet) < MIN_WINDOW_HOURS) return no(`quiet window shorter than ${MIN_WINDOW_HOURS} hours`)
  if (i.busy) return no('busy with a turn or task')
  if (i.restartPending) return no('restart pending')
  if (i.publishedAt === null || i.now - i.publishedAt < SOAK_MS) return no('release too new (under 48 hours old)')
  if (i.manual) return no('release is marked as a manual update')
  if (i.lastAttemptAt !== null && i.now - i.lastAttemptAt < RETRY_GAP_MS) return no('tried recently')
  if (i.failure && i.failure.version === i.latestVersion && i.failure.count >= MAX_FAILURES) {
    return no(`${i.latestVersion} failed twice, leaving it for the owner`)
  }
  return { install: true, version: i.latestVersion }
}

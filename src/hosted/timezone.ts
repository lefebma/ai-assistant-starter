import { getAppState } from '../db.js'
import { setTimezoneOverride } from '../env.js'
import { TIMEZONE_STATE_KEY } from '../onboarding/profile.js'
import { onLockedLayout } from './layout.js'

/**
 * On a locked box .env is root-owned, so the owner's timezone lives in the
 * store. Every entry point (the bot and the standalone CLIs) calls this before
 * its first installTimezone(). Any failure falls back to the old order.
 */
export function applyStoredTimezone(
  deps: { locked?: boolean; getState?: (k: string) => string | null | undefined } = {},
): void {
  try {
    if (!(deps.locked ?? onLockedLayout())) return
    const tz = (deps.getState ?? getAppState)(TIMEZONE_STATE_KEY)
    if (tz) setTimezoneOverride(tz)
  } catch {
    // keep the .env / host order
  }
}

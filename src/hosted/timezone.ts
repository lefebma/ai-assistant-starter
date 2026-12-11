import { getAppState } from '../db.js'
import { setTimezoneOverride } from '../env.js'
import { TIMEZONE_STATE_KEY } from '../onboarding/profile.js'

/**
 * The owner's timezone lives in the store: on a locked box .env is root-owned,
 * and General settings writes it there on every layout.
 * Every entry point (the bot and the standalone CLIs) calls this before its first installTimezone(). Any failure falls back to the old order.
 */
export function applyStoredTimezone(
  deps: { getState?: (k: string) => string | null | undefined } = {},
): void {
  try {
    const tz = (deps.getState ?? getAppState)(TIMEZONE_STATE_KEY)
    if (tz) setTimezoneOverride(tz)
  } catch {
    // keep the .env / host order
  }
}

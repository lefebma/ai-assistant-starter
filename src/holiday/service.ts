/**
 * Ends holiday mode on its end date (ADO #227) and sends the welcome-back
 * message. Checked every minute. The message goes first: if it cannot be sent,
 * holiday mode stays on (its gates are already open, since the end time has
 * passed) and the next check tries again.
 */
import { logger } from '../logger.js'
import { welcomeBack } from './command.js'
import { endHoliday, getHoliday } from './state.js'

export interface HolidayTimerDeps {
  send: (text: string) => Promise<unknown>
  now?: () => number
}

export async function holidayTick(deps: HolidayTimerDeps): Promise<boolean> {
  const nowMs = (deps.now ?? Date.now)()
  const s = getHoliday()
  if (!s.on || s.until === null || nowMs < s.until) return false
  try {
    await deps.send(welcomeBack(s, 'ended'))
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'Holiday mode: could not send the welcome-back message')
    return false
  }
  endHoliday()
  logger.info('Holiday mode ended on its end date')
  return true
}

let timer: ReturnType<typeof setInterval> | null = null

export function startHolidayTimer(deps: HolidayTimerDeps, everyMs = 60_000): void {
  if (timer) return
  timer = setInterval(() => {
    void holidayTick(deps).catch(() => {})
  }, everyMs)
  timer.unref?.()
}

export function stopHolidayTimer(): void {
  if (timer) clearInterval(timer)
  timer = null
}

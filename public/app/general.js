// What Settings > General says. Pure, no DOM, so tests can import it.

export const QUIET_HINT = 'Quiet hours also hold proactive messages and email alerts. Quiet hours need different start and end times.'

export const timeFormatLabel = (h24) => (h24 ? '24-hour' : '12-hour')

/** "10:00 PM" or "22:00" from an "HH:MM" string; the string back if it is not one. */
function clock(hhmm, h24) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '')
  if (!m) return String(hhmm || '')
  const hour = Number(m[1])
  if (h24) return String(hour).padStart(2, '0') + ':' + m[2]
  return (hour % 12 || 12) + ':' + m[2] + ' ' + (hour < 12 ? 'AM' : 'PM')
}

/** "10:00 PM to 7:00 AM", or "Not set". */
export function quietSummary(q, h24) {
  if (!q || !q.start || !q.end) return 'Not set'
  return clock(q.start, h24) + ' to ' + clock(q.end, h24)
}

/** What to post for quiet hours: null (off) when the switch is off, a time is missing, or start equals end. */
export function quietPayload(on, start, end) {
  if (!on || !start || !end || start === end) return null
  return { start, end }
}

/** Why quiet hours cannot be saved as they stand, or '' when they can. */
export function quietProblem(on, start, end) {
  return on && start && end && start === end ? 'Pick different start and end times.' : ''
}

/** The line under "Install updates overnight". */
export function updateHelp(g, h24) {
  const a = g && g.autoUpdate
  if (a && a.warning) return a.warning
  return 'Uses your quiet hours, ' + quietSummary(g && g.quietHours, h24) + '.'
}

/** A time of day in the chosen clock; undefined means the browser's own. */
export function formatClock(date, h24) {
  const opts = { hour: 'numeric', minute: '2-digit' }
  if (h24 === true) return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
  if (h24 === false) return date.toLocaleTimeString('en-US', { ...opts, hour12: true })
  return date.toLocaleTimeString(undefined, opts)
}

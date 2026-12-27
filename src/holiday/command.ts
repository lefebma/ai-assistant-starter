/**
 * /holiday (ADO #227). Pure text in, text out, so the chat apps and the web
 * app share it.
 *
 *   /holiday                      status
 *   /holiday on [until <date>]    turn on; ends that morning at 08:00 local
 *   /holiday off                  turn off, with what was skipped
 *   /holiday keep <kind|task>     keep something going while on
 *   /holiday unkeep <kind|task>   stop keeping it
 */
import {
  HOLIDAY_KINDS,
  KIND_ALIASES,
  KIND_LABELS,
  endHoliday,
  getHoliday,
  holidayActive,
  saveHoliday,
  startHoliday,
  type HolidayKind,
  type HolidayState,
} from './state.js'

export interface HolidayTask {
  id: string
  name: string
}

export interface HolidayCtx {
  primary: boolean
  nowMs: number
  tz: string
  /** The owner's scheduled tasks, for keep by name or id. */
  tasks: HolidayTask[]
}

/** Local hour holiday mode ends on its end date. */
export const END_HOUR = 8

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

function offsetMinutes(at: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at)
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value)
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'))
  return Math.round((asUtc - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000)
}

/** Local y-m-d of an instant. */
function zonedYmd(ms: number, tz: string): [number, number, number] {
  const s = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
  const [y, m, d] = s.split('-').map(Number)
  return [y!, m!, d!]
}

/** Epoch ms of a local wall-clock date at HH:00, settled across a DST shift. */
export function localDateAt(y: number, m: number, d: number, hour: number, tz: string): number {
  const utc = Date.UTC(y, m - 1, d, hour, 0)
  let t = utc - offsetMinutes(new Date(utc), tz) * 60_000
  t = utc - offsetMinutes(new Date(t), tz) * 60_000
  return t
}

/**
 * The end time for "until <text>": a date like 2027-01-05, "Jan 5" / "5 Jan"
 * (the next one that is not in the past), "tomorrow", or "<n> days". The end is
 * that day at 08:00 local. Null when the text is not understood or not in the future.
 */
export function parseUntil(text: string, nowMs: number, tz: string): number | null {
  const t = text.trim().toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ')
  if (!t) return null
  const [ny, nm, nd] = zonedYmd(nowMs, tz)
  let y: number
  let m: number
  let d: number
  let match: RegExpMatchArray | null
  if ((match = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) {
    y = Number(match[1])
    m = Number(match[2])
    d = Number(match[3])
  } else if (t === 'tomorrow') {
    const next = new Date(Date.UTC(ny, nm - 1, nd + 1))
    ;[y, m, d] = [next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate()]
  } else if ((match = t.match(/^(\d{1,3}) ?days?$/))) {
    const n = Number(match[1])
    if (n < 1) return null
    const next = new Date(Date.UTC(ny, nm - 1, nd + n))
    ;[y, m, d] = [next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate()]
  } else if ((match = t.match(/^([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/)) || (match = t.match(/^(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3,9})\.?(?: (\d{4}))?$/))) {
    const word = /^\d/.test(match[1]!) ? match[2]! : match[1]!
    const day = /^\d/.test(match[1]!) ? match[1]! : match[2]!
    const mi = MONTHS.indexOf(word.slice(0, 3))
    if (mi < 0) return null
    m = mi + 1
    d = Number(day)
    y = match[3] ? Number(match[3]) : ny
    if (!match[3] && localDateAt(y, m, d, END_HOUR, tz) <= nowMs) y += 1
  } else {
    return null
  }
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  const check = new Date(Date.UTC(y, m - 1, d))
  if (check.getUTCMonth() !== m - 1) return null
  const at = localDateAt(y, m, d, END_HOUR, tz)
  return at > nowMs ? at : null
}

export function formatWhen(ms: number, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ms))
}

function keptLines(s: HolidayState, tasks: HolidayTask[]): string[] {
  const out: string[] = []
  for (const k of HOLIDAY_KINDS) if (s.keep.includes(k)) out.push(KIND_LABELS[k])
  for (const id of s.keepTasks) {
    const t = tasks.find((x) => x.id === id)
    out.push(t ? `the task "${t.name}"` : `task ${id}`)
  }
  return out
}

/** The welcome-back summary for a holiday that just ended. */
export function welcomeBack(s: HolidayState, reason: 'ended' | 'off'): string {
  const n = (k: HolidayKind): number => s.skipped[k] ?? 0
  const plural = (x: number, one: string, many: string): string => `${x} ${x === 1 ? one : many}`
  const counted: string[] = []
  if (n('tasks')) counted.push(`skipped ${plural(n('tasks'), 'scheduled task run', 'scheduled task runs')}`)
  if (n('vip')) counted.push(`held back ${plural(n('vip'), 'VIP email alert', 'VIP email alerts')}`)
  if (n('email')) counted.push(`did not check ${plural(n('email'), 'new email', 'new emails')} for alerts`)
  const head = reason === 'ended' ? 'Welcome back. Holiday mode has ended.' : 'Holiday mode is off. Welcome back.'
  const lines = [head]
  if (counted.length > 0) lines.push(`While you were away I ${counted.join(', ')}.`)
  const paused = (['briefings', 'tips', 'updates'] as const).filter((k) => !s.keep.includes(k)).map((k) => KIND_LABELS[k])
  if (paused.length > 0) lines.push(`Paused too: ${paused.join('; ')}. An update notice, if one is waiting, comes next.`)
  lines.push('One-off reminders that came due run now. Everything else is back to how it was before.')
  return lines.join('\n')
}

function statusText(ctx: HolidayCtx): string {
  const s = getHoliday()
  const kept = keptLines(s, ctx.tasks)
  if (!holidayActive(ctx.nowMs, s)) {
    const lines = ['Holiday mode is off.', 'Turn it on with /holiday on, or /holiday on until Jan 5.']
    if (kept.length > 0) lines.push(`When it is on, these keep going: ${kept.join('; ')}.`)
    return lines.join('\n')
  }
  const lines = [`Holiday mode is on${s.until ? ` until ${formatWhen(s.until, ctx.tz)}` : ' until you turn it off'}.`]
  const silenced = HOLIDAY_KINDS.filter((k) => !s.keep.includes(k) && !(k === 'vip' && s.keep.includes('email'))).map((k) => KIND_LABELS[k])
  if (silenced.length > 0) lines.push(`Silenced: ${silenced.join('; ')}.`)
  lines.push(kept.length > 0 ? `Still going: ${kept.join('; ')}.` : 'Nothing is kept on. Add something with /holiday keep, for example /holiday keep vip.')
  lines.push('Replies when you message me are never silenced. Turn it off with /holiday off.')
  return lines.join('\n')
}

function resolveTarget(word: string, tasks: HolidayTask[]): { kind: HolidayKind } | { task: HolidayTask } | null {
  const w = word.trim()
  const lower = w.toLowerCase()
  const kind = KIND_ALIASES[lower]
  if (kind) return { kind }
  const byId = tasks.find((t) => t.id === w || t.id.toLowerCase().startsWith(lower))
  if (byId && lower.length >= 4) return { task: byId }
  const byName = tasks.filter((t) => t.name.toLowerCase() === lower)
  if (byName.length === 1) return { task: byName[0]! }
  const partial = tasks.filter((t) => t.name.toLowerCase().includes(lower))
  if (partial.length === 1 && lower.length >= 3) return { task: partial[0]! }
  return null
}

const KEEP_HELP =
  'What to keep: tasks, email, vip (alerts from VIP senders), briefings, tips, updates, or the name or id of a scheduled task. Example: /holiday keep vip'

export function holidayCommand(arg: string, ctx: HolidayCtx): string {
  const raw = arg.trim()
  const [verbRaw, ...rest] = raw.split(/\s+/)
  const verb = (verbRaw ?? '').toLowerCase()
  if (!verb || verb === 'status') return statusText(ctx)
  if (!ctx.primary) return 'Holiday mode can only be changed from your own chat with me.'

  if (verb === 'on') {
    let until: number | null = null
    const tail = rest.join(' ').trim()
    if (tail) {
      const m = tail.match(/^until (.+)$/i)
      until = m ? parseUntil(m[1]!, ctx.nowMs, ctx.tz) : null
      if (until === null) return `I did not understand "${tail}". Try /holiday on until Jan 5, /holiday on until 2027-01-05 or /holiday on until 7 days.`
    }
    startHoliday(ctx.nowMs, until)
    return statusText(ctx)
  }

  if (verb === 'off') {
    const s = getHoliday()
    if (!s.on) return 'Holiday mode is already off.'
    return welcomeBack(endHoliday(), 'off')
  }

  if (verb === 'keep' || verb === 'unkeep') {
    const target = rest.join(' ').trim()
    if (!target) return KEEP_HELP
    const hit = resolveTarget(target, ctx.tasks)
    if (!hit) return `I could not find "${target}". ${KEEP_HELP}`
    const s = getHoliday()
    if ('kind' in hit) {
      s.keep = verb === 'keep' ? [...new Set([...s.keep, hit.kind])] : s.keep.filter((k) => k !== hit.kind)
      saveHoliday(s)
      const what = KIND_LABELS[hit.kind]
      return verb === 'keep' ? `Kept on during holiday mode: ${what}.` : `No longer kept on during holiday mode: ${what}.`
    }
    s.keepTasks = verb === 'keep' ? [...new Set([...s.keepTasks, hit.task.id])] : s.keepTasks.filter((t) => t !== hit.task.id)
    saveHoliday(s)
    return verb === 'keep'
      ? `The task "${hit.task.name}" keeps running during holiday mode.`
      : `The task "${hit.task.name}" is silenced during holiday mode again.`
  }

  return 'Try /holiday, /holiday on, /holiday on until Jan 5, /holiday off, or /holiday keep vip.'
}

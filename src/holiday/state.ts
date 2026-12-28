/**
 * Holiday mode (ADO #227): one switch that silences what the assistant sends
 * on its own while the owner is away. Replies to the owner's own messages are
 * never touched.
 *
 * Nothing here changes another feature's settings. Each sender asks
 * `holidayMutes(kind)` (or `taskMuted(id)`) before it sends, so turning holiday
 * mode off puts everything back exactly as it was, by construction.
 *
 * Stored in app_state under `holiday.state`. What the owner chose to keep on is
 * remembered between holidays.
 */
import { getAppState, setAppState } from '../db.js'

/** What holiday mode can silence. Order is the order shown to the owner. */
export const HOLIDAY_KINDS = ['tasks', 'email', 'vip', 'briefings', 'tips', 'updates'] as const
export type HolidayKind = (typeof HOLIDAY_KINDS)[number]

export const KIND_LABELS: Record<HolidayKind, string> = {
  tasks: 'scheduled tasks',
  email: 'email alerts',
  vip: 'email alerts from VIP senders',
  briefings: 'meeting briefings, travel messages and timing warnings',
  tips: 'tips and name suggestions',
  updates: 'update notices',
}

/** Short words the owner can type after /holiday keep. */
export const KIND_ALIASES: Record<string, HolidayKind> = {
  tasks: 'tasks',
  task: 'tasks',
  scheduled: 'tasks',
  email: 'email',
  emails: 'email',
  alerts: 'email',
  vip: 'vip',
  vips: 'vip',
  urgent: 'vip',
  briefings: 'briefings',
  briefing: 'briefings',
  meetings: 'briefings',
  proactive: 'briefings',
  travel: 'briefings',
  tips: 'tips',
  tip: 'tips',
  suggestions: 'tips',
  updates: 'updates',
  update: 'updates',
}

export interface HolidayState {
  on: boolean
  /** When holiday mode was turned on, epoch ms. 0 when off. */
  startedAt: number
  /** When it ends by itself, epoch ms; null means until the owner turns it off. */
  until: number | null
  /** Kinds that keep going while on. Remembered between holidays. */
  keep: HolidayKind[]
  /** Scheduled task ids that keep running while on. Remembered between holidays. */
  keepTasks: string[]
  /** What was silenced during the current holiday, by kind. Reset when it starts. */
  skipped: Partial<Record<HolidayKind, number>>
  /**
   * When the last holiday with briefings silenced ended, epoch ms (0 if never): its end date if that
   * passed first, else when it was turned off. Proactive drops anything decided before it.
   */
  endedAt: number
  /** Briefings were silenced at some point during the current holiday (not kept all along). */
  briefingsMuted: boolean
}

const KEY = 'holiday.state'

export function defaultState(): HolidayState {
  return { on: false, startedAt: 0, until: null, keep: [], keepTasks: [], skipped: {}, endedAt: 0, briefingsMuted: false }
}

function normalize(raw: unknown): HolidayState {
  const d = defaultState()
  if (!raw || typeof raw !== 'object') return d
  const r = raw as Record<string, unknown>
  const keep = Array.isArray(r.keep) ? r.keep.filter((k): k is HolidayKind => (HOLIDAY_KINDS as readonly string[]).includes(String(k))) : []
  const keepTasks = Array.isArray(r.keepTasks) ? r.keepTasks.filter((t): t is string => typeof t === 'string' && t.length > 0 && t.length <= 64) : []
  const skipped: Partial<Record<HolidayKind, number>> = {}
  if (r.skipped && typeof r.skipped === 'object') {
    for (const k of HOLIDAY_KINDS) {
      const n = (r.skipped as Record<string, unknown>)[k]
      if (typeof n === 'number' && Number.isFinite(n) && n > 0) skipped[k] = Math.floor(n)
    }
  }
  return {
    on: r.on === true,
    startedAt: typeof r.startedAt === 'number' && Number.isFinite(r.startedAt) ? r.startedAt : 0,
    until: typeof r.until === 'number' && Number.isFinite(r.until) ? r.until : null,
    keep: [...new Set(keep)],
    keepTasks: [...new Set(keepTasks)],
    skipped,
    endedAt: typeof r.endedAt === 'number' && Number.isFinite(r.endedAt) ? r.endedAt : 0,
    // A holiday stored before this field existed (v1.112.0) and silencing briefings now did so all along.
    briefingsMuted: r.briefingsMuted === true || (r.briefingsMuted === undefined && r.on === true && !keep.includes('briefings')),
  }
}

export function getHoliday(): HolidayState {
  const raw = getAppState(KEY)
  if (!raw) return defaultState()
  try {
    return normalize(JSON.parse(raw))
  } catch {
    return defaultState()
  }
}

export function saveHoliday(s: HolidayState): void {
  const next = normalize(s)
  // Remembered for the end of this holiday, whatever the keep boxes say by then.
  if (next.on && !next.keep.includes('briefings')) next.briefingsMuted = true
  setAppState(KEY, JSON.stringify(next))
}

/**
 * Proactive messages decided at or before this time (epoch ms) are never sent: the end of the
 * last holiday that silenced briefings. A holiday whose end date has passed but whose welcome
 * back has not gone out yet counts as ended at that date.
 */
export function briefingCutoff(nowMs: number = Date.now()): number {
  const s = getHoliday()
  const silenced = s.briefingsMuted || !s.keep.includes('briefings')
  if (s.on && silenced && s.until !== null && s.until <= nowMs) return Math.max(s.endedAt, s.until)
  return s.endedAt
}

/** On, and its end time (if any) has not passed. An end time that passed waits for the timer to close it. */
export function holidayActive(nowMs: number = Date.now(), s: HolidayState = getHoliday()): boolean {
  return s.on && (s.until === null || nowMs < s.until)
}

/**
 * True when holiday mode silences this kind now. VIP email alerts go out when
 * either `vip` or `email` is kept.
 */
export function holidayMutes(kind: HolidayKind, nowMs: number = Date.now()): boolean {
  const s = getHoliday()
  if (!holidayActive(nowMs, s)) return false
  if (s.keep.includes(kind)) return false
  if (kind === 'vip' && s.keep.includes('email')) return false
  return true
}

/**
 * True when holiday mode skips this scheduled task's run now. A task created
 * after the holiday started (`createdAtSec`, the row's created_at in seconds)
 * is something the owner asked for while away, so it runs. Compared in whole
 * seconds: one made in the second holiday mode came on still counts as before.
 */
export function taskMuted(taskId: string, nowMs: number = Date.now(), createdAtSec?: number): boolean {
  const s = getHoliday()
  if (!holidayActive(nowMs, s)) return false
  if (s.keep.includes('tasks')) return false
  if (typeof createdAtSec === 'number' && s.startedAt > 0 && createdAtSec > Math.floor(s.startedAt / 1000)) return false
  return !s.keepTasks.includes(taskId)
}

/** Count something holiday mode silenced, for the welcome-back message. */
export function noteSkipped(kind: HolidayKind, n = 1): void {
  if (n <= 0) return
  const s = getHoliday()
  if (!s.on) return
  s.skipped[kind] = (s.skipped[kind] ?? 0) + n
  saveHoliday(s)
}

export function startHoliday(nowMs: number, until: number | null): HolidayState {
  const s = getHoliday()
  const next: HolidayState = { ...s, on: true, startedAt: s.on ? s.startedAt : nowMs, until, skipped: s.on ? s.skipped : {}, briefingsMuted: s.on ? s.briefingsMuted : false }
  saveHoliday(next)
  return next
}

/** Turns holiday mode off. Returns what it was, for the summary. Keep choices stay for next time. */
export function endHoliday(): HolidayState {
  const s = getHoliday()
  // Only a holiday that silenced briefings at some point moves the cutoff, and to the moment the
  // gates opened: a briefing decided after its end date, while the welcome back waited, is not dropped.
  const nowMs = Date.now()
  const silenced = s.briefingsMuted || !s.keep.includes('briefings')
  const endedAt = s.on && silenced ? (s.until !== null && s.until < nowMs ? s.until : nowMs) : s.endedAt
  saveHoliday({ ...s, on: false, startedAt: 0, until: null, skipped: {}, endedAt, briefingsMuted: false })
  return s
}

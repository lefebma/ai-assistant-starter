/**
 * Web routes: Holiday mode (ADO #227). Same state as /holiday in chat.
 * Primary chat only: another authorized chat gets 403.
 */
import { registerWebRoutes } from './http.js'
import { sendJson, sendError, readJsonCapped, BodyError } from './respond.js'
import { PRIMARY_CHAT_ID } from '../config.js'
import { getAllTasks } from '../db.js'
import { installTimezone } from '../env.js'
import { END_HOUR, localDateAt, welcomeBack } from '../holiday/command.js'
import { HOLIDAY_KINDS, KIND_LABELS, endHoliday, getHoliday, holidayActive, saveHoliday, startHoliday, type HolidayKind } from '../holiday/state.js'

export interface HolidayChange {
  on?: boolean
  /** YYYY-MM-DD, or null for no end date. */
  until?: string | null
  /** One kind at a time, applied to the stored state, so two quick clicks cannot undo each other. */
  keep?: { kind: HolidayKind; kept: boolean }
  keepTask?: { id: string; kept: boolean }
}

export function parseHolidayChange(b: unknown): HolidayChange | null {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null
  const r = b as Record<string, unknown>
  const c: HolidayChange = {}
  if (r['on'] !== undefined) {
    if (typeof r['on'] !== 'boolean') return null
    c.on = r['on']
  }
  if (r['until'] !== undefined) {
    if (r['until'] !== null && (typeof r['until'] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r['until']))) return null
    c.until = r['until'] as string | null
  }
  if (r['keep'] !== undefined) {
    const k = r['keep'] as Record<string, unknown> | null
    if (!k || typeof k !== 'object' || typeof k['kept'] !== 'boolean' || typeof k['kind'] !== 'string') return null
    if (!(HOLIDAY_KINDS as readonly string[]).includes(k['kind'])) return null
    c.keep = { kind: k['kind'] as HolidayKind, kept: k['kept'] }
  }
  if (r['keepTask'] !== undefined) {
    const t = r['keepTask'] as Record<string, unknown> | null
    if (!t || typeof t !== 'object' || typeof t['kept'] !== 'boolean' || typeof t['id'] !== 'string') return null
    if (t['id'].length === 0 || t['id'].length > 64) return null
    c.keepTask = { id: t['id'], kept: t['kept'] }
  }
  return c
}

function view(nowMs: number = Date.now()) {
  const s = getHoliday()
  const tz = installTimezone()
  return {
    on: holidayActive(nowMs, s),
    until: s.until,
    timeZone: tz,
    endHour: END_HOUR,
    kinds: HOLIDAY_KINDS.map((k) => ({ id: k, label: KIND_LABELS[k], kept: s.keep.includes(k) })),
    tasks: getAllTasks()
      .filter((t) => t.status === 'active' && !t.run_once)
      .map((t) => ({ id: t.id, name: t.name ?? t.prompt.slice(0, 60), kept: s.keepTasks.includes(t.id) })),
  }
}

const isPrimary = (chatId: string): boolean => PRIMARY_CHAT_ID !== '' && chatId === PRIMARY_CHAT_ID

registerWebRoutes([
  {
    method: 'GET',
    pattern: /^\/api\/web\/holiday$/,
    auth: true,
    handler(ctx) {
      if (!isPrimary(ctx.chatId)) return sendError(ctx.res, 403, 'primary_only')
      sendJson(ctx.res, 200, view())
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/web\/holiday$/,
    auth: true,
    async handler(ctx) {
      if (!isPrimary(ctx.chatId)) return sendError(ctx.res, 403, 'primary_only')
      let change: HolidayChange | null
      try {
        change = parseHolidayChange(await readJsonCapped(ctx.req))
      } catch (err) {
        if (err instanceof BodyError) return sendError(ctx.res, err.status, err.code)
        throw err
      }
      if (!change) return sendError(ctx.res, 400, 'bad_request')
      const nowMs = Date.now()
      let until: number | null | undefined
      if (change.until !== undefined) {
        if (change.until === null) until = null
        else {
          const [y, m, d] = change.until.split('-').map(Number)
          // A real calendar date only: 2099-02-31 must not roll over to March.
          const check = new Date(Date.UTC(y!, m! - 1, d!))
          if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m! - 1 || check.getUTCDate() !== d) {
            return sendJson(ctx.res, 400, { ok: false, error: 'bad_until', message: 'That is not a real date.' })
          }
          until = localDateAt(y!, m!, d!, END_HOUR, installTimezone())
          if (!Number.isFinite(until) || until <= nowMs) return sendJson(ctx.res, 400, { ok: false, error: 'bad_until', message: 'The end date has to be in the future.' })
        }
      }
      if (change.keep !== undefined || change.keepTask !== undefined) {
        const s = getHoliday()
        if (change.keep) {
          const { kind, kept } = change.keep
          s.keep = kept ? [...new Set([...s.keep, kind])] : s.keep.filter((k) => k !== kind)
        }
        if (change.keepTask) {
          const { id, kept } = change.keepTask
          s.keepTasks = kept ? [...new Set([...s.keepTasks, id])] : s.keepTasks.filter((t) => t !== id)
        }
        saveHoliday(s)
      }
      let message: string | null = null
      if (change.on === true) startHoliday(nowMs, until === undefined ? getHoliday().until : until)
      else if (change.on === false) {
        if (getHoliday().on) message = welcomeBack(endHoliday(), 'off')
      } else if (until !== undefined) {
        // Also while off: a date picked before the switch is kept for it (cleared again when holiday mode ends).
        saveHoliday({ ...getHoliday(), until })
      }
      sendJson(ctx.res, 200, { ok: true, message, ...view(nowMs) })
    },
  },
])

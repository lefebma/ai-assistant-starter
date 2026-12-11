/**
 * Web routes: General settings. Overnight auto-update, 12 or 24 hour clock,
 * time zone and quiet hours in one place. Quiet hours go through applyChange,
 * like the Proactive page and the chat command, so the limits and replies match.
 *
 * Primary chat only: another authorized chat gets 403.
 */
import { registerWebRoutes } from './http.js'
import { sendJson, sendError, readJsonCapped, BodyError } from './respond.js'
import { PRIMARY_CHAT_ID } from '../config.js'
import { getAppState, setAppState } from '../db.js'
import { setTimezoneOverride, installTimezone } from '../env.js'
import { TIMEZONE_STATE_KEY } from '../onboarding/profile.js'
import { applyChange, getQuietHours, getSettings, type QuietHours } from '../proactive/settings.js'
import { getAutoUpdate, setAutoUpdate } from '../update/auto-state.js'
import { MIN_WINDOW_HOURS, quietWindowHours } from '../update/auto.js'

const K_24H = 'general.timeFormat24h'
const WARNING = 'Needs quiet hours of at least 2 hours to install.'

export interface GeneralChange {
  autoUpdate?: boolean
  timeFormat24h?: boolean
  timeZone?: string
  quietHours?: QuietHours | null
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** Types only; the time zone and quiet hours values are checked when applied. */
export function parseGeneralChange(b: unknown): GeneralChange | null {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null
  const r = b as Record<string, unknown>
  const change: GeneralChange = {}
  for (const f of ['autoUpdate', 'timeFormat24h'] as const) {
    if (r[f] === undefined) continue
    if (typeof r[f] !== 'boolean') return null
    change[f] = r[f] as boolean
  }
  if (r['timeZone'] !== undefined) {
    if (typeof r['timeZone'] !== 'string') return null
    change.timeZone = r['timeZone']
  }
  if (r['quietHours'] !== undefined) {
    const q = r['quietHours'] as Record<string, unknown> | null
    if (q === null) change.quietHours = null
    else if (typeof q === 'object' && !Array.isArray(q) && typeof q['start'] === 'string' && typeof q['end'] === 'string') {
      change.quietHours = { start: q['start'], end: q['end'] }
    } else return null
  }
  return change
}

function view() {
  const quietHours = getQuietHours()
  return {
    autoUpdate: {
      on: getAutoUpdate(),
      available: true,
      warning: quietWindowHours(quietHours) < MIN_WINDOW_HOURS ? WARNING : null,
    },
    timeFormat24h: getAppState(K_24H) === '1',
    timeZone: installTimezone(),
    quietHours,
  }
}

const isPrimary = (chatId: string): boolean => PRIMARY_CHAT_ID !== '' && chatId === PRIMARY_CHAT_ID

registerWebRoutes([
  {
    method: 'GET',
    pattern: /^\/api\/web\/general$/,
    auth: true,
    handler(ctx) {
      if (!isPrimary(ctx.chatId)) return sendError(ctx.res, 403, 'primary_only')
      sendJson(ctx.res, 200, view())
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/web\/general$/,
    auth: true,
    async handler(ctx) {
      if (!isPrimary(ctx.chatId)) return sendError(ctx.res, 403, 'primary_only')
      let change: GeneralChange | null
      try {
        change = parseGeneralChange(await readJsonCapped(ctx.req))
      } catch (err) {
        if (err instanceof BodyError) return sendError(ctx.res, err.status, err.code)
        throw err
      }
      if (!change) return sendError(ctx.res, 400, 'bad_request')
      // Check everything that can be refused before writing anything.
      const tz = change.timeZone?.trim()
      if (change.timeZone !== undefined && (!tz || !isValidTimeZone(tz))) return sendError(ctx.res, 400, 'bad_timezone')
      if (change.quietHours !== undefined) {
        const r = applyChange(getSettings(), { quietHours: change.quietHours }, { calendars: [] })
        if (!r.ok) return sendJson(ctx.res, 400, { ok: false, error: 'bad_quiet_hours', message: r.message })
      }
      if (change.autoUpdate !== undefined) setAutoUpdate(change.autoUpdate)
      if (change.timeFormat24h !== undefined) setAppState(K_24H, change.timeFormat24h ? '1' : '0')
      if (tz) {
        setAppState(TIMEZONE_STATE_KEY, tz)
        setTimezoneOverride(tz)
      }
      sendJson(ctx.res, 200, { ok: true, ...view() })
    },
  },
])

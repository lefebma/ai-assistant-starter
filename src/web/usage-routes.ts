/**
 * Web route for Settings > Usage (card #290). Read only. The main chat's own
 * voice calls, as ids, times, seconds and dollars: never what was said. Any
 * other signed-in chat gets the same 404 as a missing page, so the section
 * stays hidden for it.
 */
import { registerWebRoutes } from './http.js'
import { sendJson, sendError } from './respond.js'
import { PRIMARY_CHAT_ID } from '../config.js'
import { listVoiceCalls } from '../voice-history.js'
import { installTimezone } from '../env.js'
import { buildUsage, VOICE_USD_PER_MINUTE, VOICE_STANDBY_USD_PER_MINUTE } from './usage.js'
import { logger } from '../logger.js'

const isPrimary = (chatId: string): boolean => PRIMARY_CHAT_ID !== '' && chatId === PRIMARY_CHAT_ID

registerWebRoutes([
  {
    method: 'GET',
    pattern: /^\/api\/web\/usage$/,
    auth: true,
    handler(ctx) {
      if (!isPrimary(ctx.chatId)) return sendError(ctx.res, 404, 'not_found')
      const timeZone = installTimezone()
      const calls = listVoiceCalls(ctx.chatId, { limit: 100_000, timeZone })
      const voice = buildUsage(calls, { now: Date.now(), timeZone, usdPerMinute: VOICE_USD_PER_MINUTE, standbyUsdPerMinute: VOICE_STANDBY_USD_PER_MINUTE })
      logger.debug({ voiceCalls: calls.length }, 'usage panel read')
      sendJson(ctx.res, 200, { currency: 'USD', estimate: true, timeZone, meters: [voice] })
    },
  },
])

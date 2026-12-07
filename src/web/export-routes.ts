/**
 * GET /api/web/export (card #287): the owner's account as one zip. Web session
 * auth, main chat only (any other signed-in chat gets the 404 of a missing
 * page, so Settings hides the section). One export at a time. Read only: it
 * changes and deletes nothing. Logs carry counts, never titles or text.
 */
import { registerWebRoutes } from './http.js'
import { sendError } from './respond.js'
import { PRIMARY_CHAT_ID } from '../config.js'
import { buildExport, ExportTooLarge } from './export.js'
import { logger } from '../logger.js'

const isPrimary = (chatId: string): boolean => PRIMARY_CHAT_ID !== '' && chatId === PRIMARY_CHAT_ID

/** The size cap on what an export may hold (mutable so a test can lower it). */
export const exportLimits = { maxBytes: 100 * 1024 * 1024 }

let running = false

/** Take the one export slot, or null when it is taken. Call the result to give it back. */
export function tryAcquireExport(): (() => void) | null {
  if (running) return null
  running = true
  return () => {
    running = false
  }
}

registerWebRoutes([
  {
    method: 'GET',
    pattern: /^\/api\/web\/export$/,
    auth: true,
    async handler(ctx) {
      if (!isPrimary(ctx.chatId)) return sendError(ctx.res, 404, 'not_found')
      const release = tryAcquireExport()
      if (!release) return sendError(ctx.res, 429, 'export_busy')
      try {
        const now = new Date()
        const { zip, counts } = await buildExport(ctx.chatId, { maxBytes: exportLimits.maxBytes, now })
        logger.info({ ...counts, bytes: zip.length }, 'web export built')
        ctx.res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': zip.length,
          'Content-Disposition': `attachment; filename="havn-export-${now.toISOString().slice(0, 10)}.zip"`,
          'Cache-Control': 'no-store',
        })
        ctx.res.end(zip)
      } catch (err) {
        if (err instanceof ExportTooLarge) {
          logger.warn({ maxBytes: exportLimits.maxBytes }, 'web export refused: too large')
          return sendError(ctx.res, 413, 'export_too_large')
        }
        logger.error({ err: err instanceof Error ? err.name : 'error' }, 'web export failed')
        sendError(ctx.res, 500, 'export_failed')
      } finally {
        release()
      }
    },
  },
])

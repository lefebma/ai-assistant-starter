/**
 * Web routes: AI assistant signature (card #314). One switch plus a per-account override for each
 * connected mailbox and for Slack. Primary chat only; another signed-in chat gets 403.
 */
import { registerWebRoutes } from './http.js'
import { sendJson, sendError, readJsonCapped, BodyError } from './respond.js'
import { PRIMARY_CHAT_ID } from '../config.js'
import { aiSignatureLine, getAiSignature, setAiSignature } from '../ai-signature.js'
import { connectionDeps } from './connections.js'

const isPrimary = (chatId: string): boolean => PRIMARY_CHAT_ID !== '' && chatId === PRIMARY_CHAT_ID

/** Connected mailbox addresses plus Slack. A source that is slow or throws is left out, never fatal. */
async function senders(): Promise<{ id: string; label: string }[]> {
  const deps = connectionDeps()
  const safe = async <T>(f: () => Promise<T> | T, fallback: T): Promise<T> => {
    try {
      return await Promise.race([Promise.resolve(f()), new Promise<T>((r) => setTimeout(() => r(fallback), 3000))])
    } catch {
      return fallback
    }
  }
  const [gmail, outlook, imap] = await Promise.all([
    safe(() => deps.gmailAccounts(), null as string[] | null),
    safe(() => deps.outlookAccounts(), [] as string[]),
    safe(() => deps.imapAccounts(), [] as string[]),
  ])
  const seen = new Set<string>()
  const out: { id: string; label: string }[] = []
  for (const a of [...(gmail ?? []), ...outlook, ...imap]) {
    const id = a.trim().toLowerCase()
    if (id && !seen.has(id)) {
      seen.add(id)
      out.push({ id, label: a })
    }
  }
  out.push({ id: 'slack', label: 'Slack posts' })
  return out
}

async function view() {
  const s = getAiSignature()
  return {
    enabled: s.enabled,
    line: aiSignatureLine(),
    accounts: (await senders()).map((a) => ({ ...a, override: Object.hasOwn(s.accounts, a.id) ? s.accounts[a.id]! : null })),
  }
}

registerWebRoutes([
  {
    method: 'GET',
    pattern: /^\/api\/web\/ai-signature$/,
    auth: true,
    async handler(ctx) {
      if (!isPrimary(ctx.chatId)) return sendError(ctx.res, 403, 'primary_only')
      sendJson(ctx.res, 200, await view())
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/web\/ai-signature$/,
    auth: true,
    async handler(ctx) {
      if (!isPrimary(ctx.chatId)) return sendError(ctx.res, 403, 'primary_only')
      let b: unknown
      try {
        b = await readJsonCapped(ctx.req)
      } catch (err) {
        if (err instanceof BodyError) return sendError(ctx.res, err.status, err.code)
        throw err
      }
      if (!b || typeof b !== 'object' || Array.isArray(b)) return sendError(ctx.res, 400, 'bad_request')
      const r = b as Record<string, unknown>
      if (r['enabled'] !== undefined && typeof r['enabled'] !== 'boolean') return sendError(ctx.res, 400, 'bad_request')
      let account: { id: string; value: boolean | null } | undefined
      if (r['account'] !== undefined) {
        const a = r['account'] as Record<string, unknown> | null
        if (!a || typeof a !== 'object' || typeof a['id'] !== 'string') return sendError(ctx.res, 400, 'bad_account')
        const id = a['id'].trim().toLowerCase()
        if (!(await senders()).some((s) => s.id === id)) return sendError(ctx.res, 400, 'bad_account')
        const v = a['value']
        if (v !== null && typeof v !== 'boolean') return sendError(ctx.res, 400, 'bad_request')
        account = { id, value: v }
      }
      if (r['enabled'] === undefined && !account) return sendError(ctx.res, 400, 'bad_request')
      setAiSignature({ ...(r['enabled'] !== undefined ? { enabled: r['enabled'] as boolean } : {}), ...(account ? { account } : {}) })
      sendJson(ctx.res, 200, { ok: true, ...(await view()) })
    },
  },
])

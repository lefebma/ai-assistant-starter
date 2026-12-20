import { hideRememberMarkers } from './memory/remember.js'
import { createServer, IncomingMessage, ServerResponse, Server } from 'node:http'
import { readFileSync, writeFileSync, unlinkSync, existsSync, mkdirSync } from 'node:fs'
import { resolve, extname } from 'node:path'
import { readEnvFile } from './env.js'
import { PROJECT_ROOT, HTTP_PORT, HTTP_BEARER_TOKEN, OPENAI_API_KEY, PRIMARY_CHAT_ID, PUBLIC_HOSTNAME, SHORTCUT_WAIT_SECONDS } from './config.js'
import {
  transcribeAudio, synthesizeSpeechAudio, voiceCapabilities, audioExtension,
  ttsEngine, effectiveVoice, setEffectiveVoice, isOpenAIVoice, OPENAI_VOICES,
} from './voice.js'
import { resolveVoiceToken, exchangeVoiceToken } from './voice-links.js'
import { resolveVoiceSession, sessionIdFromCookies, voiceSessionCookie } from './voice-sessions.js'
import { runAgent } from './agent.js'
import { withActor } from './assurance/audit-trail.js'
import { createLiveSession, liveStatus, LiveSessionError, endLiveSession, memoryChatId } from './voice-live.js'
import { listVoiceCalls, getVoiceCall, deleteVoiceCall } from './voice-history.js'
import { isLimitedChat } from './chat-access.js'
import { conversationSessions, trackVoiceRun } from './voice-conversations.js'
import { sendPlatformMessage, runShortcutTurn, deliverToChat, isChatAllowed } from './bot.js'
import { isChatBusy } from './agent.js'
import { resolveShortcutToken } from './shortcut-tokens.js'
import { handleShortcut } from './shortcut-route.js'
import { logger } from './logger.js'
import { handleWebRequest, webPathFor } from './web/index.js'
import { detectPlatform, type PlatformName } from './platform/index.js'
import { getUsageSnapshot, getActivitySeries } from './cockpit/usage.js'
import { readRecentActivity } from './cockpit/activity.js'
import { getDeclaredMcpServers } from './cockpit/mcp.js'
import { publicRegistry } from './cockpit/registry.js'
import { handleRun, handleCancel, readLastRun, getActiveRun } from './cockpit/run.js'
import { sessionToStore } from './runtime/missing-session.js'

export type RouteHandler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>

// Routes registered by platform adapters (the Teams webhook). Consulted at
// request time, before the built-in routes, so registration order relative to
// listen() does not matter. They carry their own authentication and are
// deliberately not behind requireAuth().
const registeredRoutes = new Map<string, RouteHandler>()

function routeKey(method: string, pathname: string): string {
  return `${method.toUpperCase()} ${pathname}`
}

export function registerHttpRoute(method: string, pathname: string, handler: RouteHandler): () => void {
  const key = routeKey(method, pathname)
  registeredRoutes.set(key, handler)
  return () => {
    if (registeredRoutes.get(key) === handler) registeredRoutes.delete(key)
  }
}

/**
 * How long a voice turn may go without producing a word before the answer is
 * handed to the chat surface instead of spoken.
 *
 * This is not a vendor constraint. The comment here used to say it was working
 * around "ElevenLabs' 15s hard cutoff on tool-use turns" and there is no such
 * cutoff: ElevenLabs has a soft timeout (0.5-8s) that plays one filler phrase,
 * a backup-LLM cascade timeout (2-15s, which is almost certainly where the 15
 * came from), and a max conversation duration defaulting to 600s. Nothing ends
 * a turn at 15 seconds. Card #118 has the research.
 *
 * The number that does matter is ours. Measured over 49 real agent turns, time
 * to first word had a median of 12.1s and a p90 of 22.3s, so the old 12s
 * budget was handing roughly half of all voice questions to the chat surface
 * rather than answering them, which is the opposite of what a voice interface
 * is for. 30s clears p90 with room. Nothing upstream is counting: the response
 * is an SSE stream with a keep-alive heartbeat and the browser waits.
 *
 * Set VOICE_HANDOFF_SECONDS=0 to never hand off and wait however long it takes.
 */
const VOICE_HANDOFF_MS = parseHandoffSeconds(readEnvFile()['VOICE_HANDOFF_SECONDS']) * 1000

/**
 * Exported for tests. Longhand because `parseInt(raw) || 30` reads a
 * configured 0 as unset: 0 is meaningful here (never hand off) and is also
 * falsy, so the shorthand would quietly give 30 seconds to an operator who
 * asked for no limit at all.
 */
export function parseHandoffSeconds(raw: string | undefined, fallback = 30): number {
  const parsed = parseInt(raw ?? '', 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

/**
 * What voice says when it gives up and sends the answer to chat instead.
 *
 * Named per surface because this shipped saying "I'll send the details to
 * Telegram" on every box, including the Teams boxes the voice page was
 * validated on, where there is no Telegram to send anything to.
 */
export function handoffAck(platform: PlatformName): string {
  const surface = platform === 'teams' ? 'Teams' : platform === 'slack' ? 'Slack' : 'Telegram'
  return `On it. I'll send the details to ${surface}.`
}

type Msg = { role: 'system' | 'user' | 'assistant'; content: string }


const PUBLIC_DIR = resolve(PROJECT_ROOT, 'public')

function mime(path: string): string {
  const ext = extname(path).toLowerCase()
  return (
    {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
    }[ext] ?? 'application/octet-stream'
  )
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (chunk) => (data += chunk))
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

/**
 * readBody with a ceiling: stops buffering and rejects once the body passes
 * `max` bytes, instead of holding whatever a caller sends in memory first.
 */
export function readBodyCapped(req: IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > max) {
        req.removeAllListeners('data')
        req.resume()
        reject(new Error('body too large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')))
    req.on('error', reject)
  })
}

/** Bare token from an `Authorization: Bearer <token>` header, or ''. */
function bearerFrom(req: IncomingMessage): string {
  const h = req.headers.authorization ?? ''
  return h.startsWith('Bearer ') ? h.slice(7) : ''
}

/**
 * Who is calling. Two credentials are accepted:
 *   - HTTP_BEARER_TOKEN, the box-wide operator credential (no chat identity)
 *   - a per-chat voice link minted by `/voice ui` (carries the chat id)
 * With no HTTP_BEARER_TOKEN configured, only a plainly local caller gets in
 * without a credential (see decideAuth); a box with a public edge never does.
 */
function authContext(req: IncomingMessage): { ok: boolean; chatId: string | null } {
  const token = bearerFrom(req)
  return decideAuth({
    boxToken: HTTP_BEARER_TOKEN,
    presented: token,
    linkChat: token ? resolveVoiceToken(token) : null,
    sessionChat: resolveVoiceSession(sessionIdFromCookies(req.headers.cookie)),
    publicHostname: PUBLIC_HOSTNAME,
    proxied: cameThroughProxy(req),
  })
}

/**
 * A request relayed by the edge carries X-Forwarded-* headers. Caddy sets them
 * on every proxied request, so their presence means the caller is on the
 * internet side of the box even if PUBLIC_HOSTNAME was never recorded (an edge
 * set up without --voice, or by hand).
 */
function cameThroughProxy(req: IncomingMessage): boolean {
  return Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-proto'] || req.headers['x-forwarded-host'])
}

/**
 * The auth decision, kept pure so it can be tested without a server.
 *
 * With no HTTP_BEARER_TOKEN the API used to be open to every caller, on the
 * theory that such a box is loopback-only. That theory broke on a hosted box
 * (2026-09-13): its edge was opened with no token in .env, and chat
 * completions, live sessions, transcription and speech were reachable from the
 * internet without a credential. An unconfigured token is now only "open" for
 * a caller that is plainly local: no public hostname and not relayed by a
 * proxy. Everyone else needs the box token or a voice link/session, and a box
 * with a public edge and no token simply refuses the operator path.
 */
export function decideAuth(input: {
  boxToken: string
  presented: string
  linkChat: string | null
  sessionChat: string | null
  publicHostname: string
  proxied: boolean
}): { ok: boolean; chatId: string | null } {
  if (input.boxToken && input.presented === input.boxToken) return { ok: true, chatId: null }
  if (input.linkChat) return { ok: true, chatId: input.linkChat }
  if (input.sessionChat) return { ok: true, chatId: input.sessionChat }
  const localOnly = !input.publicHostname && !input.proxied
  if (!input.boxToken && localOnly) return { ok: true, chatId: null }
  return { ok: false, chatId: null }
}

/**
 * Whether the browser reached us over TLS, which decides the cookie's Secure
 * flag. The edge terminates TLS and rewrites X-Forwarded-Proto, so a client
 * cannot forge it on a hosted box. Reached directly it can, and the only thing
 * a forged value buys is a *more* restrictive cookie or one a plain-http page
 * will not send back, so there is nothing here to steal.
 */
function overTls(req: IncomingMessage): boolean {
  const forwarded = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim().toLowerCase()
  if (forwarded) return forwarded === 'https'
  return Boolean((req.socket as { encrypted?: boolean }).encrypted)
}

/**
 * Trade a `/voice ui` link token for a session cookie. Unauthenticated by
 * design: this route IS the authentication. It reads the token from the body
 * rather than the query string, so the one credential the user was handed does
 * not get copied into another log on its way out of circulation.
 */
async function handleVoiceSession(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let token = ''
  try {
    const parsed = JSON.parse((await readBody(req)) || '{}') as { token?: unknown }
    token = typeof parsed.token === 'string' ? parsed.token : ''
  } catch {
    token = ''
  }
  const session = exchangeVoiceToken(token)
  if (!session) {
    res.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ error: 'invalid or expired link' }))
    return
  }
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Set-Cookie': voiceSessionCookie(session, overTls(req)),
  })
  res.end(JSON.stringify({ ok: true, expiresAt: session.expiresAt }))
}

/**
 * Live voice: the browser posts its WebRTC SDP offer, and this creates the
 * GPT-Live session with the box's OPENAI_API_KEY and returns the SDP answer.
 * Same credentials as the rest of the voice API (a /voice ui session, or the
 * operator bearer), because every session bills per second and runs agent turns.
 */
async function handleLiveSession(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!requireAuth(req, res)) return
  const auth = authContext(req)
  let payload: { sdp?: unknown; voice?: unknown }
  try {
    payload = JSON.parse(await readBodyCapped(req, 64_000))
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'invalid_json' }))
    return
  }
  if (typeof payload.sdp !== 'string' || !payload.sdp.trim()) {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'sdp_required' }))
    return
  }
  // Again: the chat may have lost access while the body was on its way.
  if (!requireAuth(req, res)) return
  // Its sign-in normally goes with its access. If taking that back failed, the level still says no.
  if (auth.chatId && isLimitedChat(auth.chatId)) {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  try {
    const result = await createLiveSession(payload.sdp, typeof payload.voice === 'string' ? payload.voice : undefined, auth.chatId, deliverToChat)
    res.writeHead(201, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(result))
  } catch (err) {
    const status = err instanceof LiveSessionError ? err.status : 500
    const code = err instanceof LiveSessionError ? err.code : 'internal_error'
    if (!(err instanceof LiveSessionError)) logger.error({ err }, 'live session failed')
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: code }))
  }
}

/**
 * The browser is leaving a call (page closed or hidden, network lost). Sent
 * with navigator.sendBeacon, so the body may arrive as text/plain. Closing the
 * session stops the per-second bill instead of waiting for the idle timeout.
 * Only the chat that opened the call can end it.
 */
async function handleLiveEnd(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!requireAuth(req, res)) return
  const chat = memoryChatId(authContext(req).chatId)
  let sessionId = ''
  try {
    const parsed = JSON.parse((await readBodyCapped(req, 4_000)) || '{}') as { sessionId?: unknown }
    sessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId : ''
  } catch {
    sessionId = ''
  }
  const ended = sessionId ? endLiveSession(sessionId, chat) : false
  res.writeHead(ended ? 204 : 404)
  res.end()
}

/**
 * Past live calls for the caller's chat: GET the list, GET one transcript,
 * DELETE one. Scoped by the voice session's chat, so one chat never sees
 * another's calls. The operator bearer maps to the primary chat.
 */
function handleLiveCalls(req: IncomingMessage, res: ServerResponse, url: URL): void {
  if (!requireAuth(req, res)) return
  const chat = memoryChatId(authContext(req).chatId)
  const id = url.pathname.startsWith('/api/live/calls/') ? decodeURIComponent(url.pathname.slice('/api/live/calls/'.length)) : ''
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  if (!id && req.method === 'GET') return json(200, { calls: listVoiceCalls(chat) })
  if (id && req.method === 'GET') {
    const call = getVoiceCall(chat, id)
    return call ? json(200, call) : json(404, { error: 'not_found' })
  }
  if (id && req.method === 'DELETE') return deleteVoiceCall(chat, id) ? json(200, { ok: true }) : json(404, { error: 'not_found' })
  json(405, { error: 'method_not_allowed' })
}

/**
 * Whether a request for a voice page may be served: a live link token, the
 * operator bearer in the query, or a signed-in voice session cookie.
 */
function voicePageAllowed(req: IncomingMessage, url: URL): boolean {
  const token = url.searchParams.get('token') ?? ''
  return (
    resolveVoiceToken(token) !== null ||
    (!!HTTP_BEARER_TOKEN && token === HTTP_BEARER_TOKEN) ||
    resolveVoiceSession(sessionIdFromCookies(req.headers.cookie)) !== null
  )
}

function requireAuth(req: IncomingMessage, res: ServerResponse): boolean {
  if (authContext(req).ok) return true
  res.writeHead(401, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: 'unauthorized' }))
  return false
}

function sseFrame(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`
}

function openaiChunk(id: string, model: string, delta: Partial<{ role: string; content: string }>, finish?: string) {
  return {
    id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finish ?? null }],
  }
}

function openaiComplete(id: string, model: string, content: string) {
  return {
    id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      { index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }
}

async function handleChatCompletions(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!requireAuth(req, res)) return
  const auth = authContext(req)

  let payload: {
    messages: Msg[]
    stream?: boolean
    model?: string
    user?: string
    conversation_id?: string
    metadata?: Record<string, unknown>
  }
  try {
    payload = JSON.parse(await readBody(req))
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'invalid_json' }))
    return
  }

  // Again: the chat may have lost access while the body was on its way (card #293).
  if (!requireAuth(req, res)) return

  const lastUser = [...(payload.messages ?? [])].reverse().find((m) => m.role === 'user')
  if (!lastUser) {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'no_user_message' }))
    return
  }

  // A caller holding a voice link gets its own namespace. Without this, a
  // client-supplied conversation_id is enough to land on another chat's Claude
  // session on a box serving more than one authorized chat.
  const clientKey =
    payload.conversation_id ??
    (payload.metadata as any)?.conversation_id ??
    payload.user ??
    'default'
  const convoKey = auth.chatId ? `voice:${auth.chatId}:${clientKey}` : clientKey === 'default' ? 'voice-default' : clientKey
  const existingSession = conversationSessions.get(convoKey)
  const completionId = `chatcmpl-${Date.now()}`
  const model = payload.model ?? 'umi'
  const stream = payload.stream !== false

  logger.info({ convoKey, existingSession, stream }, 'voice chat completion')

  // A caller that hangs up before the answer stops the run (card #232). After
  // a handoff to chat the response is already ended, so the run carries on.
  const hangUp = new AbortController()
  res.on('close', () => { if (!res.writableEnded) hangUp.abort() })
  // Lowering this chat's access (card #293) stops the run, and a run that finishes after it never saves its session.
  const untrack = trackVoiceRun(auth.chatId, hangUp)
  const mayKeepSession = () => !(auth.chatId && isLimitedChat(auth.chatId))

  // The voice service speaks the answer, real names and all: while the
  // privacy filter is on (card #187) the call gets a notice instead.
  // Loaded here, not at the top: it pulls in the store, which some tests of this server do not set up.
  const privacy = await import('./privacy/index.js')
  if (privacy.privacyOnFor(undefined)) {
    untrack()
    if (!stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(openaiComplete(completionId, model, privacy.PRIVATE_VOICE_NOTICE)))
    } else {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
      res.write(sseFrame(openaiChunk(completionId, model, { content: privacy.PRIVATE_VOICE_NOTICE })))
      res.end('data: [DONE]\n\n')
    }
    return
  }

  if (!stream) {
    const turn = await Promise.resolve(withActor(`voice:${convoKey}`, () => runAgent(lastUser.content, existingSession, undefined, undefined, undefined, 'chat', hangUp.signal, undefined, { accessChatId: auth.chatId ?? undefined }))).finally(untrack)
    const { text } = turn
    if (hangUp.signal.aborted) return
    const keep = sessionToStore(turn)
    if (keep && mayKeepSession()) conversationSessions.set(convoKey, keep)
    else if (keep === null) conversationSessions.delete(convoKey)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(openaiComplete(completionId, model, text ?? '')))
    return
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  })

  res.write(sseFrame(openaiChunk(completionId, model, { role: 'assistant' })))

  // Heartbeat SSE comments keep proxies from dropping the connection during slow backend thinks.
  const heartbeat = setInterval(() => {
    res.write(`: keep-alive ${Date.now()}\n\n`)
  }, 2000)

  let lastSent = ''
  let handedOffToChat = false

  // If no word has been produced inside the budget, acknowledge in voice and
  // let the real answer land in chat. Zero disables the handoff entirely.
  const timeoutHandle = VOICE_HANDOFF_MS === 0 ? undefined : setTimeout(() => {
    if (lastSent.length > 0 || handedOffToChat) return
    handedOffToChat = true
    res.write(sseFrame(openaiChunk(completionId, model, { content: handoffAck(detectPlatform()) })))
    res.write(sseFrame(openaiChunk(completionId, model, {}, 'stop')))
    res.write('data: [DONE]\n\n')
    clearInterval(heartbeat)
    res.end()
  }, VOICE_HANDOFF_MS)

  const onPartial = (raw: string): void => {
    if (handedOffToChat) return
    // Never speak a [[remember:]] marker (card #276). Deltas only append, so a
    // text that no longer extends what was sent waits for the final flush.
    const accumulated = hideRememberMarkers(raw)
    if (!accumulated.startsWith(lastSent)) return
    const delta = accumulated.slice(lastSent.length)
    if (!delta) return
    lastSent = accumulated
    res.write(sseFrame(openaiChunk(completionId, model, { content: delta })))
  }

  try {
    const turn = await Promise.resolve(withActor(`voice:${convoKey}`, () => runAgent(lastUser.content, existingSession, undefined, onPartial, undefined, 'chat', hangUp.signal, undefined, { accessChatId: auth.chatId ?? undefined }))).finally(untrack)
    const { text } = turn
    if (hangUp.signal.aborted) return
    const keep = sessionToStore(turn)
    if (keep && mayKeepSession()) conversationSessions.set(convoKey, keep)
    else if (keep === null) conversationSessions.delete(convoKey)

    if (handedOffToChat) {
      // Voice already closed, so the real answer goes to the chat surface.
      // To the chat that asked. A voice link carries its chat; only the
      // operator bearer has none, and that falls back to the primary chat.
      const target = auth.chatId ?? PRIMARY_CHAT_ID
      if (target && text) {
        await sendPlatformMessage(target, hideRememberMarkers(text)).catch((e: unknown) =>
          logger.warn({ err: e }, 'voice fallback failed'),
        )
      }
      return
    }

    if (timeoutHandle) clearTimeout(timeoutHandle)
    // Flush any tail that wasn't streamed via partials
    const shown = text ? hideRememberMarkers(text) : ''
    if (shown.startsWith(lastSent) && shown.length > lastSent.length) {
      res.write(sseFrame(openaiChunk(completionId, model, { content: shown.slice(lastSent.length) })))
    }
    res.write(sseFrame(openaiChunk(completionId, model, {}, 'stop')))
    res.write('data: [DONE]\n\n')
  } catch (err) {
    logger.error({ err }, 'voice agent failed')
    if (!handedOffToChat) {
      res.write(sseFrame(openaiChunk(completionId, model, { content: '\n\n(error)' }, 'stop')))
      res.write('data: [DONE]\n\n')
    }
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle)
    clearInterval(heartbeat)
    if (!handedOffToChat) res.end()
  }
}

// audioExtension moved to voice.ts so the web dictation route shares it (card #252).
export { audioExtension }

async function handleTranscribe(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!requireAuth(req, res)) return
  if (!OPENAI_API_KEY) {
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'openai_not_configured' }))
    return
  }

  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  // Again: the chat may have lost access while the body was on its way (card #293).
  if (!requireAuth(req, res)) return
  const body = Buffer.concat(chunks)

  if (body.length === 0) {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'empty_body' }))
    return
  }

  const tmpDir = resolve(PROJECT_ROOT, 'store')
  mkdirSync(tmpDir, { recursive: true })
  const ext = audioExtension(req.headers['content-type'])
  logger.info({ bytes: body.length, contentType: req.headers['content-type'], ext }, 'transcribe request')
  const tmpPath = resolve(tmpDir, `voice_${Date.now()}.${ext}`)
  try {
    writeFileSync(tmpPath, body)
    const text = await transcribeAudio(tmpPath)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ text }))
  } catch (err) {
    logger.error({ err }, 'transcribe failed')
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'transcription_failed' }))
  } finally {
    try { unlinkSync(tmpPath) } catch {}
  }
}

/**
 * Speak a reply for the voice page.
 *
 * The page used to do this itself with the browser's speechSynthesis, which
 * meant the assistant sounded like whatever the client's operating system had
 * lying around, and meant the page's speaker picker could not work: that output
 * never passes through an element with a sink to set. Synthesising here gives
 * one voice per box (TTS_VOICE), the same one Telegram already speaks with, and
 * hands the browser an ordinary audio file it can route wherever it likes.
 */
async function handleSpeak(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!requireAuth(req, res)) return

  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  // Again: the chat may have lost access while the body was on its way (card #293).
  if (!requireAuth(req, res)) return

  // Shape before capability: a malformed request is malformed on every box,
  // and answering that first is what makes these paths testable without a TTS
  // engine, an API key, or a bill.
  let text = ''
  try {
    text = (JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { text?: string }).text ?? ''
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'bad_json' }))
    return
  }

  if (!text.trim()) {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'empty_text' }))
    return
  }

  if (!voiceCapabilities().tts) {
    // Not an error the client can fix, so name it: the page says replies stay
    // in text rather than failing silently.
    res.writeHead(503, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'tts_not_configured' }))
    return
  }

  try {
    const { audio, contentType } = await synthesizeSpeechAudio(text)
    logger.info({ chars: text.length, bytes: audio.length, contentType }, 'speak request')
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': audio.length,
      // A spoken reply is one turn of a conversation, not a document.
      'Cache-Control': 'no-store',
    })
    res.end(audio)
  } catch (err) {
    logger.error({ err }, 'speak failed')
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'tts_failed' }))
  }
}

/**
 * What this box can speak in, and what it is speaking in now. The page needs
 * both to render a picker honestly: a box on macOS `say`, or one with no TTS
 * at all, gets an empty list and says so rather than offering names that would
 * do nothing.
 */
function handleVoices(req: IncomingMessage, res: ServerResponse): void {
  if (!requireAuth(req, res)) return

  const engine = ttsEngine()
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify({
    engine,
    voices: engine === 'openai' ? OPENAI_VOICES : [],
    current: engine === 'openai' ? effectiveVoice() : null,
  }))
}

/**
 * Changes the voice the assistant speaks in. Not just on this page: the choice
 * is the box's, so Telegram picks it up on its next spoken reply. One
 * assistant, one voice, which is the whole argument of #116.
 */
async function handleSetVoice(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!requireAuth(req, res)) return

  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  // Again: the chat may have lost access while the body was on its way (card #293).
  if (!requireAuth(req, res)) return

  let voice = ''
  try {
    voice = (JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { voice?: string }).voice ?? ''
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'bad_json' }))
    return
  }

  // Shape before capability, same order as /api/speak: a name that is not a
  // voice is wrong on every box, and answering it first keeps these paths
  // testable without an API key.
  if (!isOpenAIVoice(voice)) {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'unknown_voice', voices: OPENAI_VOICES }))
    return
  }

  if (ttsEngine() !== 'openai') {
    res.writeHead(503, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'voice_choice_unavailable' }))
    return
  }

  setEffectiveVoice(voice)
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ current: voice }))
}


function serveStatic(req: IncomingMessage, res: ServerResponse, urlPath: string): void {
  const rel = urlPath === '/' ? '/voice.html' : urlPath
  const filePath = resolve(PUBLIC_DIR, '.' + rel)
  if (!filePath.startsWith(PUBLIC_DIR) || !existsSync(filePath)) {
    res.writeHead(404)
    res.end('not found')
    return
  }
  res.writeHead(200, { 'Content-Type': mime(filePath) })
  res.end(readFileSync(filePath))
}

let httpServer: Server | undefined

export function stopHttpServer(): Promise<void> {
  return new Promise((resolve) => {
    if (!httpServer) return resolve()
    const server = httpServer
    httpServer = undefined
    server.close(() => resolve())
    // close() stops new connections and waits for existing ones, and an idle
    // keep-alive socket counts as existing. The edge keeps pooled connections
    // to us, so without this the next webhook is written onto a socket into a
    // dying process: accepted, then dropped, and the edge will not retry a POST
    // whose connection it already had. Dropping the idle sockets makes it dial
    // again, get refused, and retry, which is what turns a lost message into a
    // late one. In-flight requests are untouched.
    server.closeIdleConnections()
  })
}

function applyCors(req: IncomingMessage, res: ServerResponse): void {
  // Cockpit lives at the Vite dev server (:3001) or the static build origin.
  // Loopback-only server, so reflecting any localhost origin is safe.
  const origin = req.headers.origin
  if (origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Credentials', 'true')
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
}

function handleCockpitJson<T>(req: IncomingMessage, res: ServerResponse, payload: () => T): void {
  if (!requireAuth(req, res)) return
  try {
    const data = payload()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  } catch (err) {
    logger.error({ err }, 'cockpit endpoint failed')
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'internal_error' }))
  }
}

export function startHttpServer(port: number = HTTP_PORT): void {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`)

    // The web app (/app, /api/web/*) is dispatched first and has its own
    // auth, hardening and no CORS, so applyCors must never run for it.
    // Either the raw path or the normalised pathname counts, so a path such as
    // `/./app/index.html` still gets the web layer's headers.
    {
      if (webPathFor(req.url, url.pathname) !== null) {
        void handleWebRequest(req, res, url).catch((err) => {
          logger.error({ err }, 'web request failed')
          if (!res.headersSent) res.writeHead(500)
          res.end()
        })
        return
      }
    }

    applyCors(req, res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const registered = registeredRoutes.get(routeKey(req.method ?? 'GET', url.pathname))
    if (registered) {
      Promise.resolve(registered(req, res)).catch((err) => {
        logger.error({ err, path: url.pathname }, 'registered route failed')
        if (!res.headersSent) {
          res.writeHead(500)
          res.end()
        }
      })
      return
    }

    if (req.method === 'POST' && (url.pathname === '/v1/chat/completions' || url.pathname === '/chat/completions')) {
      void handleChatCompletions(req, res)
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/shortcut') {
      // Its own credential (a per-chat Shortcut key), not requireAuth: the box
      // token and voice links are not accepted here, and this key is accepted
      // nowhere else.
      void handleShortcut(req, res, {
        resolveToken: resolveShortcutToken,
        isChatAllowed,
        isChatBusy,
        runTurn: runShortcutTurn,
        deliverToChat,
        waitMs: SHORTCUT_WAIT_SECONDS * 1000,
      }).catch((err) => {
        logger.error({ err }, 'shortcut request failed')
        if (!res.headersSent) {
          res.writeHead(500)
          res.end()
        }
      })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/transcribe') {
      void handleTranscribe(req, res)
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/speak') {
      void handleSpeak(req, res)
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/voices') {
      handleVoices(req, res)
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/voice-session') {
      void handleVoiceSession(req, res)
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/voice') {
      void handleSetVoice(req, res)
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/live/session') {
      void handleLiveSession(req, res)
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/live/status') {
      if (!requireAuth(req, res)) return
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(liveStatus()))
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/live/end') {
      void handleLiveEnd(req, res)
      return
    }
    if (url.pathname === '/api/live/calls' || url.pathname.startsWith('/api/live/calls/')) {
      handleLiveCalls(req, res, url)
      return
    }
    if (req.method === 'GET' && (url.pathname === '/voice/live' || url.pathname === '/voice/live/')) {
      // Same gate as /voice. The live page signs in the same way, so a /voice ui
      // link works here too, and a browser already signed in on /voice walks in.
      if (!voicePageAllowed(req, url)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' })
        res.end('This voice link is not valid or has expired. Send /voice ui in your chat for a new one.')
        return
      }
      serveStatic(req, res, '/voice-live.html')
      return
    }
    if (req.method === 'GET' && (url.pathname === '/voice' || url.pathname === '/voice/')) {
      // The edge proxies this path without inspecting the token, so the check
      // lives here. Serving the shell to an unauthenticated caller would leak
      // nothing (it is inert without a token), but a 403 keeps the box quiet.
      // A session counts as well as a link. The link is spent on first load,
      // so without this a returning visitor (reopening the link from their
      // chat, or a bookmark) would be turned away while still signed in.
      if (!voicePageAllowed(req, url)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' })
        res.end('This voice link is not valid or has expired. Send /voice ui in your chat for a new one.')
        return
      }
      serveStatic(req, res, '/voice.html')
      return
    }
    // The cockpit shows and runs the owner's work. A voice link of a limited chat (card #293) is not the owner's.
    if (url.pathname.startsWith('/api/cockpit/')) {
      const caller = authContext(req)
      if (caller.chatId && isLimitedChat(caller.chatId)) {
        res.writeHead(403, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'limited_chat' }))
        return
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/cockpit/usage') {
      handleCockpitJson(req, res, () => getUsageSnapshot())
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/cockpit/activity') {
      handleCockpitJson(req, res, () => ({
        series: getActivitySeries(),
        recent: readRecentActivity(50),
      }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/cockpit/mcp') {
      handleCockpitJson(req, res, () => ({ servers: getDeclaredMcpServers() }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/cockpit/skills') {
      handleCockpitJson(req, res, () => ({ skills: publicRegistry() }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/cockpit/last-run') {
      handleCockpitJson(req, res, () => ({ lastRun: readLastRun(), active: getActiveRun() }))
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/cockpit/run') {
      if (!requireAuth(req, res)) return
      void handleRun(req, res)
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/cockpit/cancel') {
      if (!requireAuth(req, res)) return
      handleCancel(req, res)
      return
    }
    if (req.method === 'GET') {
      serveStatic(req, res, url.pathname)
      return
    }
    res.writeHead(405)
    res.end('method not allowed')
  })

  // Bind to 0.0.0.0 so the dashboard's Cockpit tab can reach Umi from other devices
  // on the LAN. Bearer-token auth (HTTP_BEARER_TOKEN) is the security boundary.
  server.listen(port, '0.0.0.0', () => {
    logger.info({ port: listeningPort() }, 'HTTP server listening (voice/custom-LLM/cockpit)')
    if (PUBLIC_HOSTNAME && !HTTP_BEARER_TOKEN) {
      logger.warn(
        { publicHostname: PUBLIC_HOSTNAME },
        'PUBLIC_HOSTNAME is set but HTTP_BEARER_TOKEN is not: operator API calls are refused. Voice links still work. Re-run enable-teams to generate a token.',
      )
    }
  })
  httpServer = server
}

/** The port the HTTP server is actually bound to (useful when started on port 0). */
export function listeningPort(): number | null {
  if (!httpServer) return null
  const addr = httpServer.address()
  if (!addr || typeof addr === 'string') return null
  return addr.port
}

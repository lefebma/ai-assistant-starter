/**
 * Sign-in links and browser sessions for the web app (/app).
 *
 * `/app` in an allowed chat mints a link that works once and expires in 15
 * minutes. The page trades the token (carried in the URL fragment, which is
 * never sent to a server or a Referer header) for an HttpOnly cookie. Only
 * SHA-256 hashes of the token and the session id are stored: both are 256
 * random bits, so a plain hash is enough and the database is not a list of
 * working credentials.
 */
import { createHash, randomBytes } from 'node:crypto'
import { getDb } from '../db.js'
import { PUBLIC_HOSTNAME, HTTP_PORT, REVIEW_LINK } from '../config.js'
import { reachableBase } from '../shortcut-setup.js'

export const WEB_COOKIE = 'havn_web'
export const LINK_TTL_MS = 15 * 60_000
export const SESSION_TTL_MS = 30 * 24 * 3600_000
const SLIDE_AFTER_MS = 3600_000

/** A browser holds its session in a cookie; the Havn iOS app sends it as a bearer token (ADO #217). */
export type WebSessionKind = 'browser' | 'app'

function asKind(v: unknown): WebSessionKind {
  return v === 'app' ? 'app' : 'browser'
}

export function hashSecret(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function newSecret(): string {
  return randomBytes(32).toString('base64url')
}

export function mintWebLink(chatId: string, now: number = Date.now()): { token: string; expiresAt: number } {
  const d = getDb()
  d.prepare('DELETE FROM web_link_tokens WHERE expires_at <= ? OR used_at IS NOT NULL').run(now)
  d.prepare('DELETE FROM web_link_tokens WHERE chat_id = ? AND used_at IS NULL').run(chatId)
  const token = newSecret()
  const expiresAt = now + LINK_TTL_MS
  d.prepare('INSERT INTO web_link_tokens (token_hash, chat_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
    hashSecret(token),
    chatId,
    now,
    expiresAt
  )
  return { token, expiresAt }
}

export function exchangeWebLink(
  token: string,
  label: string,
  now: number = Date.now(),
  kind: WebSessionKind = 'browser'
): { sessionId: string; chatId: string; expiresAt: number } | null {
  if (!token) return null
  const d = getDb()
  const h = hashSecret(token)
  const row = d.prepare('SELECT chat_id, expires_at, used_at FROM web_link_tokens WHERE token_hash = ?').get(h) as
    | { chat_id: string; expires_at: number; used_at: number | null }
    | undefined
  if (!row) {
    if (!REVIEW_LINK) return null
    // Takes the write lock first: the revoke command runs in another process,
    // and must not land between the link check and the new session.
    return d.transaction(() => exchangeReviewLink(h, label, now, kind)).immediate()
  }
  if (row.used_at !== null || row.expires_at <= now) return null
  // Claim atomically: a concurrent second exchange sees zero changes.
  const claimed = d
    .prepare('UPDATE web_link_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL')
    .run(now, h).changes
  if (claimed !== 1) return null
  const sessionId = newSecret()
  const expiresAt = now + SESSION_TTL_MS
  d.prepare(
    'INSERT INTO web_sessions (id_hash, chat_id, label, created_at, expires_at, last_seen_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(hashSecret(sessionId), row.chat_id, label.slice(0, 120), now, expiresAt, now, kind)
  return { sessionId, chatId: row.chat_id, expiresAt }
}

/** The App Review link (review-link.ts): works again and again, and its sessions end when it does. */
function exchangeReviewLink(
  tokenHash: string,
  label: string,
  now: number,
  kind: WebSessionKind
): { sessionId: string; chatId: string; expiresAt: number } | null {
  const d = getDb()
  const link = d.prepare('SELECT chat_id, expires_at FROM web_review_links WHERE token_hash = ? AND expires_at > ?').get(tokenHash, now) as
    | { chat_id: string; expires_at: number }
    | undefined
  if (!link) return null
  const sessionId = newSecret()
  const expiresAt = Math.min(now + SESSION_TTL_MS, link.expires_at)
  d.prepare(
    'INSERT INTO web_sessions (id_hash, chat_id, label, created_at, expires_at, last_seen_at, kind, review_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(hashSecret(sessionId), link.chat_id, `App Review: ${label}`.slice(0, 120), now, expiresAt, now, kind, link.expires_at)
  return { sessionId, chatId: link.chat_id, expiresAt }
}

/**
 * Look up a session and slide it. `slid` is true when this call pushed the
 * expiry forward (at most once an hour), so the caller can re-send the cookie
 * with a fresh Max-Age: the browser drops a cookie at its own Max-Age no matter
 * what the server thinks.
 */
export function resolveWebSession(
  sessionId: string,
  now: number = Date.now()
): { chatId: string; idHash: string; slid: boolean; expiresAt: number; kind: WebSessionKind } | null {
  if (!sessionId) return null
  const d = getDb()
  const idHash = hashSecret(sessionId)
  const row = d.prepare('SELECT chat_id, expires_at, last_seen_at, kind, review_until FROM web_sessions WHERE id_hash = ?').get(idHash) as
    | { chat_id: string; expires_at: number; last_seen_at: number; kind: string; review_until: number | null }
    | undefined
  if (!row) return null
  // Checked on its own: a version from before the column slides expires_at past it.
  const ended = row.review_until !== null && row.review_until <= now
  if (row.review_until !== null && !REVIEW_LINK && !ended) return null
  if (ended || row.expires_at <= now) {
    d.prepare('DELETE FROM web_sessions WHERE id_hash = ?').run(idHash)
    return null
  }
  if (now - row.last_seen_at > SLIDE_AFTER_MS) {
    const expiresAt = Math.min(now + SESSION_TTL_MS, row.review_until ?? Infinity)
    d.prepare('UPDATE web_sessions SET expires_at = ?, last_seen_at = ? WHERE id_hash = ?').run(expiresAt, now, idHash)
    return { chatId: row.chat_id, idHash, slid: true, expiresAt, kind: asKind(row.kind) }
  }
  return { chatId: row.chat_id, idHash, slid: false, expiresAt: row.expires_at, kind: asKind(row.kind) }
}

export function listWebSessions(
  chatId: string
): { idHash: string; label: string; createdAt: number; lastSeenAt: number; kind: WebSessionKind }[] {
  const rows = getDb()
    .prepare(
      'SELECT id_hash, label, created_at, last_seen_at, kind FROM web_sessions WHERE chat_id = ? ORDER BY last_seen_at DESC'
    )
    .all(chatId) as { id_hash: string; label: string; created_at: number; last_seen_at: number; kind: string }[]
  return rows.map((r) => ({
    idHash: r.id_hash,
    label: r.label,
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at,
    kind: asKind(r.kind),
  }))
}

/** Opened by the App Review link, not by the owner. */
function isReviewSession(chatId: string, idHash: string): boolean {
  return !!getDb().prepare('SELECT 1 FROM web_sessions WHERE chat_id = ? AND id_hash = ? AND review_until IS NOT NULL').get(chatId, idHash)
}

/** `by` is the session asking. A reviewer's can only sign out reviewers. */
export function revokeWebSession(chatId: string, idHash: string, by: string = idHash): boolean {
  if (isReviewSession(chatId, by) && !isReviewSession(chatId, idHash)) return false
  return getDb().prepare('DELETE FROM web_sessions WHERE chat_id = ? AND id_hash = ?').run(chatId, idHash).changes > 0
}

export function revokeOtherWebSessions(chatId: string, keepIdHash: string): number {
  const d = getDb()
  if (isReviewSession(chatId, keepIdHash))
    return d.prepare('DELETE FROM web_sessions WHERE chat_id = ? AND id_hash != ? AND review_until IS NOT NULL').run(chatId, keepIdHash).changes
  // The owner means everyone else, so a live App Review link goes too.
  d.prepare('DELETE FROM web_review_links WHERE chat_id = ?').run(chatId)
  return d.prepare('DELETE FROM web_sessions WHERE chat_id = ? AND id_hash != ?').run(chatId, keepIdHash).changes
}

const revokeListeners = new Set<(chatId: string) => void>()

/** Run something when every web session of a chat is revoked (a voice call its pages opened ends). */
export function onAllWebSessionsRevoked(fn: (chatId: string) => void): void {
  revokeListeners.add(fn)
}

export function revokeAllWebSessions(chatId: string): number {
  // An unused sign-in link would otherwise open a new session after this.
  getDb().prepare('DELETE FROM web_link_tokens WHERE chat_id = ?').run(chatId)
  getDb().prepare('DELETE FROM web_review_links WHERE chat_id = ?').run(chatId)
  const n = getDb().prepare('DELETE FROM web_sessions WHERE chat_id = ?').run(chatId).changes
  for (const fn of revokeListeners) {
    try {
      fn(chatId)
    } catch {
      // signing out must not fail because of a listener
    }
  }
  return n
}

export function webSessionCookie(sessionId: string, secure: boolean, maxAgeMs: number): string {
  return `${WEB_COOKIE}=${sessionId}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? '; Secure' : ''}`
}

export function clearWebCookie(secure: boolean): string {
  return webSessionCookie('', secure, 0)
}

export function webSessionFromCookies(header?: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (part.slice(0, eq).trim() !== WEB_COOKIE) continue
    try {
      return decodeURIComponent(part.slice(eq + 1).trim()) || null
    } catch {
      return null
    }
  }
  return null
}

/**
 * Where to send the owner. The public name when the box has one, else its LAN
 * address (reachable from a phone on the same Wi-Fi), else null.
 */
export function webAppUrl(
  token: string,
  publicHostname: string = PUBLIC_HOSTNAME,
  httpPort: number = HTTP_PORT,
  lanAddress?: string | null
): string | null {
  const target = lanAddress === undefined ? reachableBase(publicHostname, httpPort) : reachableBase(publicHostname, httpPort, lanAddress)
  return target ? `${target.base}/app#token=${token}` : null
}

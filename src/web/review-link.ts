/**
 * The App Review link (ADO #223). Apple's reviewer needs a sign-in
 * that keeps working through the review, and a normal link works once and dies
 * in 15 minutes. This one works until it expires or is cancelled.
 *
 * It is meant for a demo box with nothing personal on it, so it is held in:
 * - REVIEW_LINK=on must be set, or no review link or session is accepted. On a
 *   hosted box that setting lives in root's /etc/havn/havn.env, so nothing
 *   running as the assistant can turn it on. Read at start.
 * - Every session it opens ends when the link does (web_sessions.review_until).
 * - While it is on, the web chat runs only the commands below, so a reviewer
 *   cannot get themselves a sign-in, key or chat that outlives the link.
 *
 * Redeeming and session checks live in sessions.ts, with the normal links.
 */
import { getDb } from '../db.js'
import { REVIEW_LINK } from '../config.js'
import { revokeShortcutToken } from '../shortcut-tokens.js'
import { revokeVoiceLinks } from '../voice-links.js'
import { commandWord } from '../infra/command-text.js'
import { hashSecret, newSecret, revokeAllWebSessions } from './sessions.js'

export const REVIEW_DAYS_DEFAULT = 60
export const REVIEW_DAYS_MAX = 180
const DAY_MS = 24 * 3600_000

/**
 * One link per chat: making one cancels the last, and the sessions it opened.
 * It also ends the Shortcut key and any unused sign-in or voice link: the chat
 * they were handed out in is about to be readable by a reviewer.
 */
export function createReviewLink(chatId: string, days: number, now: number = Date.now()): { token: string; expiresAt: number } {
  const d = getDb()
  const token = newSecret()
  const expiresAt = now + days * DAY_MS
  d.transaction(() => {
    d.prepare('DELETE FROM web_review_links WHERE chat_id = ?').run(chatId)
    d.prepare('DELETE FROM web_sessions WHERE chat_id = ? AND review_until IS NOT NULL').run(chatId)
    d.prepare('DELETE FROM web_link_tokens WHERE chat_id = ?').run(chatId)
    revokeShortcutToken(chatId)
    revokeVoiceLinks(chatId)
    d.prepare('INSERT INTO web_review_links (token_hash, chat_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
      hashSecret(token),
      chatId,
      now,
      expiresAt
    )
  })()
  return { token, expiresAt }
}

/** When the chat's live review link expires, or null without one. */
export function reviewLinkExpiry(chatId: string, now: number = Date.now()): number | null {
  const row = getDb().prepare('SELECT expires_at FROM web_review_links WHERE chat_id = ? AND expires_at > ?').get(chatId, now) as
    | { expires_at: number }
    | undefined
  return row?.expires_at ?? null
}

/**
 * Cancels the link and every other way into the chat over the web, in case a
 * reviewer got one through the assistant itself: web sessions, the Shortcut
 * key, voice links and voice sessions.
 */
export function revokeReviewLink(chatId: string): number {
  revokeShortcutToken(chatId)
  revokeVoiceLinks(chatId)
  return revokeAllWebSessions(chatId)
}

/** What a reviewer may type. A list of what is allowed, so a command added later is refused. */
const REVIEW_COMMANDS = new Set(['/help', '/newchat', '/forget', '/model', '/effort', '/cancel', '/steer', '/tips'])

export const REVIEW_REFUSAL = 'That command is turned off on this demo assistant.'

export function reviewBlocksCommand(text: string): boolean {
  if (!REVIEW_LINK) return false
  const t = text.trim()
  return t.startsWith('/') && !REVIEW_COMMANDS.has(commandWord(t))
}

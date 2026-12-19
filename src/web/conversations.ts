/** Database access for web conversations and their messages. Every read is scoped to a chat. */
import { randomUUID } from 'node:crypto'
import { getDb } from '../db.js'

export interface ConversationRow {
  id: string
  projectId: string
  title: string
  model: string
  effort: string
  sessionId: string | null
  createdAt: number
  updatedAt: number
}

export interface StoredFile {
  path: string
  name: string
  kind: 'photo' | 'document'
  /** Long text the owner pasted, kept as a file (card #249). */
  pasted?: boolean
}

export interface MessageRow {
  id: number
  conversationId: string
  role: 'user' | 'assistant'
  content: string
  files: StoredFile[]
  buttons: string[]
  /** A button on this message was clicked; the card takes no second answer. */
  buttonsUsed: boolean
  /** Said on a voice call started from this chat (card #248). */
  voice: boolean
  createdAt: number
}

interface RawConv {
  id: string
  project_id: string
  title: string
  model: string
  effort: string
  session_id: string | null
  created_at: number
  updated_at: number
}

const toConv = (r: RawConv): ConversationRow => ({
  id: r.id,
  projectId: r.project_id,
  title: r.title,
  model: r.model,
  effort: r.effort,
  sessionId: r.session_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

/** When each conversation of the chat last got an assistant message (ms), for the unread dot. */
export function lastReplyTimes(chatId: string): Map<string, number> {
  const rows = getDb()
    .prepare(
      `SELECT m.conversation_id AS id, MAX(m.created_at) AS at FROM web_messages m
       JOIN web_conversations c ON c.id = m.conversation_id
       WHERE c.chat_id = ? AND m.role = 'assistant' GROUP BY m.conversation_id`
    )
    .all(chatId) as { id: string; at: number }[]
  return new Map(rows.map((r) => [r.id, r.at]))
}

export function createConversation(chatId: string, projectId: string, now: number = Date.now()): ConversationRow {
  const id = randomUUID()
  getDb()
    .prepare('INSERT INTO web_conversations (id, chat_id, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, chatId, projectId, now, now)
  return getConversation(chatId, id)!
}

/** Null for an unknown id and for another chat's id alike. */
export function getConversation(chatId: string, id: string): ConversationRow | null {
  const r = getDb().prepare('SELECT * FROM web_conversations WHERE id = ? AND chat_id = ?').get(id, chatId) as RawConv | undefined
  return r ? toConv(r) : null
}

export function listConversations(chatId: string, projectId?: string): ConversationRow[] {
  const rows = (
    projectId === undefined
      ? getDb().prepare('SELECT * FROM web_conversations WHERE chat_id = ? ORDER BY updated_at DESC, created_at DESC').all(chatId)
      : getDb()
          .prepare('SELECT * FROM web_conversations WHERE chat_id = ? AND project_id = ? ORDER BY updated_at DESC, created_at DESC')
          .all(chatId, projectId)
  ) as RawConv[]
  return rows.map(toConv)
}

export function updateConversation(
  chatId: string,
  id: string,
  patch: { title?: string; model?: string; effort?: string; sessionId?: string },
  now: number = Date.now(),
): boolean {
  const sets: string[] = []
  const vals: unknown[] = []
  if (patch.title !== undefined) (sets.push('title = ?'), vals.push(patch.title))
  if (patch.model !== undefined) (sets.push('model = ?'), vals.push(patch.model))
  if (patch.effort !== undefined) (sets.push('effort = ?'), vals.push(patch.effort))
  if (patch.sessionId !== undefined) (sets.push('session_id = ?'), vals.push(patch.sessionId))
  sets.push('updated_at = ?')
  vals.push(now)
  const r = getDb()
    .prepare(`UPDATE web_conversations SET ${sets.join(', ')} WHERE id = ? AND chat_id = ?`)
    .run(...vals, id, chatId)
  return r.changes > 0
}

export function deleteConversation(chatId: string, id: string): boolean {
  const db = getDb()
  return db.transaction(() => {
    if (!getConversation(chatId, id)) return false
    db.prepare('DELETE FROM web_messages WHERE conversation_id = ?').run(id)
    db.prepare('DELETE FROM web_conversations WHERE id = ? AND chat_id = ?').run(id, chatId)
    return true
  })()
}

/** Messages stored for a conversation that has just been deleted. */
export function purgeMessages(id: string): void {
  getDb().prepare('DELETE FROM web_messages WHERE conversation_id = ?').run(id)
}

export function addMessage(
  convId: string,
  role: 'user' | 'assistant',
  content: string,
  files: StoredFile[] = [],
  buttons: string[] = [],
  now: number = Date.now(),
  source: '' | 'voice' = '',
): number {
  const r = getDb()
    .prepare('INSERT INTO web_messages (conversation_id, role, content, files, buttons, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(convId, role, content, JSON.stringify(files), JSON.stringify(buttons), source, now)
  getDb().prepare('UPDATE web_conversations SET updated_at = ? WHERE id = ?').run(now, convId)
  return Number(r.lastInsertRowid)
}

function parseArr<T>(s: string): T[] {
  try {
    const v = JSON.parse(s)
    return Array.isArray(v) ? (v as T[]) : []
  } catch {
    return []
  }
}

interface RawMsg {
  id: number
  conversation_id: string
  role: 'user' | 'assistant'
  content: string
  files: string
  buttons: string
  buttons_used: number | null
  source: string | null
  created_at: number
}

const toMsg = (r: RawMsg): MessageRow => ({
  id: r.id,
  conversationId: r.conversation_id,
  role: r.role,
  content: r.content,
  files: parseArr<StoredFile>(r.files),
  buttons: parseArr<string>(r.buttons),
  buttonsUsed: r.buttons_used === 1,
  voice: r.source === 'voice',
  createdAt: r.created_at,
})

export function listMessages(convId: string): MessageRow[] {
  return (getDb().prepare('SELECT * FROM web_messages WHERE conversation_id = ? ORDER BY id').all(convId) as RawMsg[]).map(toMsg)
}

/** A message, only if its conversation belongs to this chat. */
export function getMessageForChat(chatId: string, messageId: number): MessageRow | null {
  const r = getDb()
    .prepare(
      'SELECT m.* FROM web_messages m JOIN web_conversations c ON c.id = m.conversation_id WHERE m.id = ? AND c.chat_id = ?',
    )
    .get(messageId, chatId) as RawMsg | undefined
  return r ? toMsg(r) : null
}

/** The text a button click sends, the same contract as Telegram's. */
export const BUTTON_CLICK_PREFIX = '[button_click]: '

/** The label of a `[button_click]: <label>` turn, or null for ordinary text. */
export function buttonClickLabel(text: string): string | null {
  if (!text.startsWith(BUTTON_CLICK_PREFIX)) return null
  const label = text.slice(BUTTON_CLICK_PREFIX.length).trim()
  return label || null
}

/**
 * Claim the buttons of the conversation's latest assistant message for one
 * click. True only when that message offers `label` and no button on it has
 * been clicked yet; the UPDATE is the claim, so two tabs cannot both win.
 */
export function claimButtonClick(convId: string, label: string): boolean {
  const d = getDb()
  const latest = d
    .prepare("SELECT id, buttons, buttons_used FROM web_messages WHERE conversation_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1")
    .get(convId) as { id: number; buttons: string; buttons_used: number | null } | undefined
  if (!latest || latest.buttons_used === 1) return false
  if (!parseArr<string>(latest.buttons).includes(label)) return false
  return d.prepare('UPDATE web_messages SET buttons_used = 1 WHERE id = ? AND COALESCE(buttons_used, 0) = 0').run(latest.id).changes === 1
}

/** Replace an assistant message's text (a command that edits what it sent). */
export function setMessageContent(convId: string, messageId: number, content: string): void {
  getDb().prepare("UPDATE web_messages SET content = ? WHERE id = ? AND conversation_id = ? AND role = 'assistant'").run(content, messageId, convId)
}

/** Turn a message's buttons off without a click (a command cleared them). */
export function markButtonsUsed(convId: string, messageId: number): void {
  getDb().prepare('UPDATE web_messages SET buttons_used = 1 WHERE id = ? AND conversation_id = ?').run(messageId, convId)
}

/** The newest assistant message in a conversation (the one whose card a click answers). */
export function latestAssistantMessageId(convId: string): number | undefined {
  const row = getDb()
    .prepare("SELECT id FROM web_messages WHERE conversation_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1")
    .get(convId) as { id: number } | undefined
  return row?.id
}

export interface SearchHit {
  conversationId: string
  projectId: string
  title: string
  /** Null when only the chat title matched. */
  messageId: number | null
  role: 'user' | 'assistant' | null
  snippet: string
  at: number
}

const SNIPPET_BEFORE = 50
const SNIPPET_AFTER = 90

function snippetAround(text: string, needle: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const at = flat.toLowerCase().indexOf(needle.toLowerCase())
  if (at < 0) return flat.slice(0, SNIPPET_BEFORE + SNIPPET_AFTER)
  const from = Math.max(0, at - SNIPPET_BEFORE)
  const to = Math.min(flat.length, at + needle.length + SNIPPET_AFTER)
  return (from > 0 ? '\u2026' : '') + flat.slice(from, to) + (to < flat.length ? '\u2026' : '')
}

/**
 * Search this chat's web conversations: titles first, then message text, newest
 * first. A literal, case-insensitive match (LIKE wildcards in the query are
 * escaped). Scoped to the chat, so another chat's words never come back.
 */
export function searchChat(chatId: string, query: string, limit = 40): SearchHit[] {
  const q = query.trim().slice(0, 100)
  if (!q) return []
  const like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%'
  const db = getDb()
  const titles = db
    .prepare("SELECT id, project_id, title, updated_at FROM web_conversations WHERE chat_id = ? AND title LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT ?")
    .all(chatId, like, limit) as { id: string; project_id: string; title: string; updated_at: number }[]
  const msgs = db
    .prepare(
      `SELECT m.id, m.role, m.content, m.created_at, c.id AS cid, c.project_id, c.title
         FROM web_messages m JOIN web_conversations c ON c.id = m.conversation_id
        WHERE c.chat_id = ? AND m.content LIKE ? ESCAPE '\\'
        ORDER BY m.id DESC LIMIT ?`,
    )
    .all(chatId, like, limit) as { id: number; role: 'user' | 'assistant'; content: string; created_at: number; cid: string; project_id: string; title: string }[]
  const hits: SearchHit[] = titles.map((t) => ({
    conversationId: t.id,
    projectId: t.project_id,
    title: t.title,
    messageId: null,
    role: null,
    snippet: t.title,
    at: t.updated_at,
  }))
  for (const m of msgs) {
    hits.push({
      conversationId: m.cid,
      projectId: m.project_id,
      title: m.title,
      messageId: m.id,
      role: m.role,
      snippet: snippetAround(m.content, q),
      at: m.created_at,
    })
  }
  return hits.slice(0, limit)
}

/** Start every web conversation of a chat on a fresh agent session. The messages stay. */
export function clearConversationSessions(chatId: string): void {
  getDb().prepare('UPDATE web_conversations SET session_id = NULL WHERE chat_id = ?').run(chatId)
}

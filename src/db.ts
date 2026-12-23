import Database from 'better-sqlite3'
import { resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import { STORE_DIR } from './config.js'
import { installTimezone } from './env.js'
import { initEmailAlertTables } from './email-alerts/store.js'
import { initProactiveTables } from './proactive/store.js'
import { initEffectJournalTables } from './assurance/effect-journal.js'
import { initRunStateTables } from './assurance/run-state.js'
import { initPrivacyTables } from './privacy/schema.js'
import { initEgressSiteTables } from './egress/schema.js'
import { initDecisionTables } from './memory/decision-schema.js'
import { initProjectTables } from './projects/schema.js'

let db: Database.Database

export function getDb(): Database.Database {
  if (!db || !db.open) {
    mkdirSync(STORE_DIR, { recursive: true })
    db = new Database(resolve(STORE_DIR, 'assistant.db'))
    db.pragma('journal_mode = WAL')
  }
  return db
}

/** True once something has opened the store. Lets a check skip a store nobody set up, instead of creating one. */
export function dbIsOpen(): boolean {
  return Boolean(db && db.open)
}

export function initDatabase(): void {
  const d = getDb()

  // Sessions table
  d.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      chat_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `)

  // Session rotation metadata (additive migration; older DBs lack these columns).
  const sessionCols = (d.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).map((c) => c.name)
  if (!sessionCols.includes('created_at')) {
    d.exec('ALTER TABLE sessions ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0')
    d.exec('UPDATE sessions SET created_at = updated_at WHERE created_at = 0')
  }
  if (!sessionCols.includes('message_count')) {
    d.exec('ALTER TABLE sessions ADD COLUMN message_count INTEGER NOT NULL DEFAULT 0')
  }

  // Full memory system
  d.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      topic_key TEXT,
      content TEXT NOT NULL,
      sector TEXT NOT NULL CHECK(sector IN ('semantic','episodic')),
      salience REAL NOT NULL DEFAULT 1.0,
      created_at INTEGER NOT NULL,
      accessed_at INTEGER NOT NULL
    )
  `)

  d.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      content,
      content_rowid='id'
    )
  `)

  // FTS sync triggers
  d.exec(`
    CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts(rowid, content) VALUES (NEW.id, NEW.content);
    END
  `)
  d.exec(`
    CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF content ON memories BEGIN
      UPDATE memories_fts SET content = NEW.content WHERE rowid = NEW.id;
    END
  `)
  d.exec(`
    CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
      DELETE FROM memories_fts WHERE rowid = OLD.id;
    END
  `)

  // Memory provenance (card #235): where each memory came from. Rows written
  // before the column existed read as 'legacy'.
  const memoryCols = (d.prepare('PRAGMA table_info(memories)').all() as { name: string }[]).map((c) => c.name)
  if (!memoryCols.includes('origin')) {
    d.exec("ALTER TABLE memories ADD COLUMN origin TEXT NOT NULL DEFAULT 'legacy'")
  }
  d.exec('CREATE INDEX IF NOT EXISTS idx_memories_chat ON memories(chat_id, accessed_at)')

  // Topics and retirement (card #276). A [[remember: topic | fact]] marker
  // tags the rows its turn saved; a newer owner fact on a topic retires the
  // older rows on it. Retired rows are kept and never recalled.
  if (!memoryCols.includes('retired_at')) d.exec('ALTER TABLE memories ADD COLUMN retired_at INTEGER')
  if (!memoryCols.includes('retired_reason')) d.exec('ALTER TABLE memories ADD COLUMN retired_reason TEXT')
  d.exec(`
    CREATE TABLE IF NOT EXISTS memory_topics (
      memory_id INTEGER NOT NULL,
      chat_id TEXT NOT NULL,
      topic TEXT NOT NULL,
      PRIMARY KEY (memory_id, topic)
    )
  `)
  d.exec('CREATE INDEX IF NOT EXISTS idx_memory_topics_topic ON memory_topics(chat_id, topic)')
  d.exec(`
    CREATE TRIGGER IF NOT EXISTS memories_topics_ad AFTER DELETE ON memories BEGIN
      DELETE FROM memory_topics WHERE memory_id = OLD.id;
    END
  `)

  // Scheduled tasks
  d.exec(`
    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      schedule TEXT NOT NULL,
      next_run INTEGER NOT NULL,
      last_run INTEGER,
      last_result TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused')),
      created_at INTEGER NOT NULL
    )
  `)

  d.exec(`
    CREATE INDEX IF NOT EXISTS idx_tasks_status_next
    ON scheduled_tasks(status, next_run)
  `)

  // Authorized chats (multi-chat support)
  d.exec(`
    CREATE TABLE IF NOT EXISTS authorized_chats (
      chat_id TEXT PRIMARY KEY,
      label TEXT,
      authorized_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      access_level TEXT NOT NULL DEFAULT 'limited'
    )
  `)
  // Access levels (card #293). A chat authorized before they existed keeps
  // the full access it had; the owner lowers it with /authorize level. Every
  // chat authorized from now on starts limited.
  const authCols = (d.prepare('PRAGMA table_info(authorized_chats)').all() as { name: string }[]).map((c) => c.name)
  if (!authCols.includes('access_level')) d.exec("ALTER TABLE authorized_chats ADD COLUMN access_level TEXT NOT NULL DEFAULT 'full'")

  // Processed Telegram updates (dedupe across restarts)
  d.exec(`
    CREATE TABLE IF NOT EXISTS processed_updates (
      update_id INTEGER PRIMARY KEY,
      processed_at INTEGER NOT NULL
    )
  `)

  // One-click-per-card guard for inline approval buttons. Keyed by the card's
  // message id so a second click on the same card is refused.
  d.exec(`
    CREATE TABLE IF NOT EXISTS consumed_buttons (
      chat_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      label TEXT NOT NULL,
      consumed_at INTEGER NOT NULL,
      PRIMARY KEY (chat_id, message_id)
    )
  `)

  // Voice UI links (per-chat, expiring; see src/voice-links.ts)
  d.exec(`
    CREATE TABLE IF NOT EXISTS voice_links (
      token TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )
  `)
  d.exec(`
    CREATE INDEX IF NOT EXISTS idx_voice_links_chat
    ON voice_links(chat_id)
  `)

  // Migration: when the link was first exchanged for a session. Null means
  // never used. Additive; boxes updating from 1.23.0 and earlier lack it.
  const voiceLinkCols = d.pragma('table_info(voice_links)') as { name: string }[]
  if (!voiceLinkCols.some((c) => c.name === 'used_at')) {
    d.exec('ALTER TABLE voice_links ADD COLUMN used_at INTEGER')
  }

  // Browser sessions the voice page trades its link token for (see
  // src/voice-sessions.ts). Separate from voice_links because the link is spent
  // on first load and the session outlives it.
  d.exec(`
    CREATE TABLE IF NOT EXISTS voice_sessions (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )
  `)
  d.exec(`
    CREATE INDEX IF NOT EXISTS idx_voice_sessions_chat
    ON voice_sessions(chat_id)
  `)

  // Web app (see src/web/sessions.ts). Only hashes of link tokens and session
  // ids are stored, so the database is not a list of working credentials.
  d.exec(`
    CREATE TABLE IF NOT EXISTS web_link_tokens (
      token_hash TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER
    )
  `)
  d.exec(`
    CREATE TABLE IF NOT EXISTS web_sessions (
      id_hash TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    )
  `)
  d.exec('CREATE INDEX IF NOT EXISTS idx_web_sessions_chat ON web_sessions(chat_id)')
  // Which kind of client holds the session (ADO #217): a browser's cookie or
  // the Havn iOS app's bearer token. Rows from before the column are browsers.
  const webSessionCols = (d.prepare('PRAGMA table_info(web_sessions)').all() as { name: string }[]).map((c) => c.name)
  if (!webSessionCols.includes('kind')) d.exec("ALTER TABLE web_sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'browser'")
  // Set on a session opened by the App Review link: when that link expires, so
  // the session can never outlive it. NULL on every other session.
  if (!webSessionCols.includes('review_until')) d.exec('ALTER TABLE web_sessions ADD COLUMN review_until INTEGER')
  d.exec(`
    CREATE TABLE IF NOT EXISTS web_review_links (
      token_hash TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )
  `)
  d.exec(`
    CREATE TABLE IF NOT EXISTS web_conversations (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      project_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      session_id TEXT,
      model TEXT NOT NULL DEFAULT '',
      effort TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `)
  d.exec('CREATE INDEX IF NOT EXISTS idx_web_conversations_chat ON web_conversations(chat_id, project_id, updated_at)')
  d.exec(`
    CREATE TABLE IF NOT EXISTS web_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user','assistant')),
      content TEXT NOT NULL,
      files TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL
    )
  `)
  d.exec('CREATE INDEX IF NOT EXISTS idx_web_messages_conv ON web_messages(conversation_id)')
  // Additive: quick-reply button labels parsed from an assistant message.
  const webMsgCols = d.pragma('table_info(web_messages)') as { name: string }[]
  if (!webMsgCols.some((c) => c.name === 'buttons')) {
    d.exec("ALTER TABLE web_messages ADD COLUMN buttons TEXT NOT NULL DEFAULT '[]'")
  }
  // Additive: set once a button on this assistant message has been clicked,
  // so a card takes exactly one answer even across tabs and reloads.
  if (!webMsgCols.some((c) => c.name === 'buttons_used')) {
    d.exec('ALTER TABLE web_messages ADD COLUMN buttons_used INTEGER DEFAULT 0')
  }
  // Additive: 'voice' for what was said on a voice call from the chat bar (card #248).
  if (!webMsgCols.some((c) => c.name === 'source')) {
    d.exec("ALTER TABLE web_messages ADD COLUMN source TEXT NOT NULL DEFAULT ''")
  }

  // Apple Shortcuts credentials (see src/shortcut-tokens.ts). One row per chat,
  // keyed by chat so minting a new one replaces the old. Only the hash is kept:
  // unlike a voice link this lives for months on a phone, so the database
  // must not be a list of working keys.
  d.exec(`
    CREATE TABLE IF NOT EXISTS shortcut_tokens (
      chat_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER
    )
  `)

  // Small key/value store for one-shot install state that must outlive a
  // restart (see src/onboarding/interview-offer.ts). A table rather than a
  // marker file so it travels with store/, which updates already preserve.
  d.exec(`
    CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `)

  // Migration: add columns for delivery mode, name, timezone
  const cols = d.pragma('table_info(scheduled_tasks)') as { name: string }[]
  const colNames = new Set(cols.map((c) => c.name))

  if (!colNames.has('name')) {
    d.exec('ALTER TABLE scheduled_tasks ADD COLUMN name TEXT')
  }
  if (!colNames.has('delivery_mode')) {
    d.exec("ALTER TABLE scheduled_tasks ADD COLUMN delivery_mode TEXT NOT NULL DEFAULT 'announce'")
  }
  if (!colNames.has('timezone')) {
    d.exec("ALTER TABLE scheduled_tasks ADD COLUMN timezone TEXT NOT NULL DEFAULT 'America/Toronto'")
  }
  if (!colNames.has('run_once')) {
    d.exec('ALTER TABLE scheduled_tasks ADD COLUMN run_once INTEGER NOT NULL DEFAULT 0')
  }
  // Role-scoped jobs (card #195). NULL means every tool, as before.
  if (!colNames.has('role')) {
    d.exec('ALTER TABLE scheduled_tasks ADD COLUMN role TEXT')
  }
  // The run in flight or waiting on a retry (card #234). Set when a run
  // starts, cleared when it ends; one still set at boot was cut off.
  if (!colNames.has('run_key')) {
    d.exec('ALTER TABLE scheduled_tasks ADD COLUMN run_key TEXT')
  }
  // The project a job belongs to (card #281). NULL is General.
  if (!colNames.has('project_id')) {
    d.exec('ALTER TABLE scheduled_tasks ADD COLUMN project_id TEXT')
  }

  initEmailAlertTables(d)
  initProactiveTables(d)
  initEffectJournalTables(d)
  initRunStateTables(d)
  initPrivacyTables(d)
  initEgressSiteTables(d)
  initDecisionTables(d)
  initProjectTables(d)
}

// --- App state (one-shot install flags) ---

export function getAppState(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM app_state WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value ?? null
}

export function setAppState(key: string, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(key, value)
}

// --- Sessions ---

export function getSession(chatId: string): string | null {
  const d = getDb()
  const row = d.prepare('SELECT session_id FROM sessions WHERE chat_id = ?').get(chatId) as
    | { session_id: string }
    | undefined
  return row?.session_id ?? null
}

/**
 * Which conversation an agent session id belongs to, for /guard resume (card
 * #318): a web chat (with its title) or a chat's main session (with its
 * /authorize label). Null for a session nothing points at any more, such as a
 * scheduled job's or one replaced by /newchat.
 */
export function findSessionOwner(sessionId: string): { kind: 'web'; chatId: string; title: string } | { kind: 'chat'; chatId: string; label: string | null } | null {
  const d = getDb()
  const web = d.prepare('SELECT chat_id, title FROM web_conversations WHERE session_id = ? LIMIT 1').get(sessionId) as { chat_id: string; title: string } | undefined
  if (web) return { kind: 'web', chatId: web.chat_id, title: web.title }
  const chat = d.prepare('SELECT s.chat_id, a.label FROM sessions s LEFT JOIN authorized_chats a ON a.chat_id = s.chat_id WHERE s.session_id = ? LIMIT 1').get(sessionId) as { chat_id: string; label: string | null } | undefined
  return chat ? { kind: 'chat', chatId: chat.chat_id, label: chat.label } : null
}

export function setSession(chatId: string, sessionId: string): void {
  const d = getDb()
  const ts = now()
  // A changed session id means a brand-new conversation (fresh start or
  // compaction fork), so the rotation clock and message counter reset.
  d.prepare(
    `INSERT INTO sessions (chat_id, session_id, updated_at, created_at, message_count)
     VALUES (?, ?, ?, ?, 0)
     ON CONFLICT(chat_id) DO UPDATE SET
       created_at = CASE WHEN sessions.session_id = excluded.session_id THEN sessions.created_at ELSE excluded.created_at END,
       message_count = CASE WHEN sessions.session_id = excluded.session_id THEN sessions.message_count ELSE 0 END,
       session_id = excluded.session_id,
       updated_at = excluded.updated_at`
  ).run(chatId, sessionId, ts, ts)
}

export type SessionMetaRow = { sessionId: string; createdAt: number; messageCount: number }

export function getSessionMeta(chatId: string): SessionMetaRow | null {
  const d = getDb()
  const row = d
    .prepare('SELECT session_id, created_at, message_count FROM sessions WHERE chat_id = ?')
    .get(chatId) as { session_id: string; created_at: number; message_count: number } | undefined
  if (!row) return null
  return { sessionId: row.session_id, createdAt: row.created_at, messageCount: row.message_count }
}

/** Count one user turn against the chat's current session (no-op if none). */
export function bumpSessionMessageCount(chatId: string): void {
  const d = getDb()
  d.prepare('UPDATE sessions SET message_count = message_count + 1 WHERE chat_id = ?').run(chatId)
}

export function clearSession(chatId: string): void {
  const d = getDb()
  d.prepare('DELETE FROM sessions WHERE chat_id = ?').run(chatId)
}

// --- Memories ---

export interface Memory {
  id: number
  chat_id: string
  topic_key: string | null
  content: string
  sector: 'semantic' | 'episodic'
  salience: number
  created_at: number
  accessed_at: number
  /** Where it came from (card #235). 'untrusted' and 'legacy' rows are recalled inside an untrusted wrapper or as before. */
  origin: MemoryOrigin
  /** Set when a newer owner fact on the same topic replaced it (card #276); such rows are never recalled. */
  retired_at?: number | null
  retired_reason?: string | null
}

/**
 * owner: the owner's own typed words. assistant: a reply from a turn that read
 * nothing from outside. untrusted: a reply from a turn whose tools read mail,
 * the web or another source, or a forwarded message. system: internal writes
 * (session handoff summaries). legacy: written before provenance existed.
 */
export type MemoryOrigin = 'owner' | 'assistant' | 'untrusted' | 'system' | 'legacy'

export function insertMemory(
  chatId: string,
  content: string,
  sector: 'semantic' | 'episodic',
  topicKey?: string,
  origin: Exclude<MemoryOrigin, 'legacy'> = 'system'
): number {
  const d = getDb()
  const ts = now()
  const info = d.prepare(
    `INSERT INTO memories (chat_id, topic_key, content, sector, salience, created_at, accessed_at, origin)
     VALUES (?, ?, ?, ?, 1.0, ?, ?, ?)`
  ).run(chatId, topicKey ?? null, content, sector, ts, ts, origin)
  return Number(info.lastInsertRowid)
}

/**
 * What recall may return (card #276): rows not retired, and no untrusted row
 * on a topic the owner has a live memory on. Untrusted text on that topic is
 * left out, not only wrapped. Rows without a topic behave as before.
 */
const RECALLABLE = `m.retired_at IS NULL AND NOT (
  m.origin = 'untrusted' AND EXISTS (
    SELECT 1 FROM memory_topics mt
    JOIN memory_topics ot ON ot.chat_id = mt.chat_id AND ot.topic = mt.topic
    JOIN memories o ON o.id = ot.memory_id
    WHERE mt.memory_id = m.id AND o.origin = 'owner' AND o.retired_at IS NULL
  )
)`

/** Tag memories with a topic (card #276). */
export function tagMemories(chatId: string, ids: number[], topic: string): void {
  const stmt = getDb().prepare('INSERT OR IGNORE INTO memory_topics (memory_id, chat_id, topic) VALUES (?, ?, ?)')
  for (const id of ids) stmt.run(id, chatId, topic)
}

/**
 * Retire this chat's live memories on a topic, except the ones just saved
 * (card #276). The rows are kept. Returns their ids.
 */
export function retireTopic(chatId: string, topic: string, keep: number[]): number[] {
  const d = getDb()
  const rows = d
    .prepare(
      `SELECT m.id FROM memories m JOIN memory_topics t ON t.memory_id = m.id
       WHERE t.chat_id = ? AND t.topic = ? AND m.chat_id = ? AND m.retired_at IS NULL`
    )
    .all(chatId, topic, chatId) as { id: number }[]
  const ids = rows.map((r) => r.id).filter((id) => !keep.includes(id))
  const stmt = d.prepare("UPDATE memories SET retired_at = ?, retired_reason = 'superseded' WHERE id = ?")
  const ts = now()
  for (const id of ids) stmt.run(ts, id)
  return ids
}

/** Words that carry no topic: dropped from a recall query (card #235). */
const STOPWORDS = new Set(('the and for are but not you all any can had her was one our out has have him his how its may new now old see two way who did get let put say she too use what when where which why with will would could should this that than then them they there these those from into onto your yours about after again also been before being both does doing done each just like make many more most much must only other over same some such very want were here is am an as at be by do go if in it me my no of on or so to up us we').split(' '))

/** An FTS5 query from a natural question: topic words as prefix terms, any of them. */
export function memoryQuery(query: string): string {
  const words = query.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)
  const terms = [...new Set(words.filter((w) => w.length >= 3 && !STOPWORDS.has(w)))]
  return terms.map((w) => `"${w}"*`).join(' OR ')
}

/**
 * Memories of this chat matching a natural question, best first (card #235:
 * scoped to the chat, and any topic word matches instead of every word).
 */
export function searchMemories(query: string, limit: number, chatId: string): Memory[] {
  const ftsQuery = memoryQuery(query)
  if (!ftsQuery) return []
  try {
    return getDb()
      .prepare(
        `SELECT m.* FROM memories m
         JOIN memories_fts f ON f.rowid = m.id
         WHERE memories_fts MATCH ? AND m.chat_id = ? AND ${RECALLABLE}
         ORDER BY bm25(memories_fts)
         LIMIT ?`
      )
      .all(ftsQuery, chatId, limit) as Memory[]
  } catch {
    return []
  }
}

export function getRecentMemories(chatId: string, limit = 5): Memory[] {
  const d = getDb()
  return d
    .prepare(
      `SELECT m.* FROM memories m
       WHERE m.chat_id = ? AND ${RECALLABLE}
       ORDER BY m.accessed_at DESC
       LIMIT ?`
    )
    .all(chatId, limit) as Memory[]
}

export function touchMemory(id: number): void {
  const d = getDb()
  d.prepare(
    `UPDATE memories SET accessed_at = ?, salience = MIN(salience + 0.1, 5.0) WHERE id = ?`
  ).run(now(), id)
}

export function decayMemories(): void {
  const d = getDb()
  const oneDayAgo = now() - 86400
  d.prepare(`UPDATE memories SET salience = salience * 0.98 WHERE created_at < ?`).run(oneDayAgo)
  d.prepare(`DELETE FROM memories WHERE salience < 0.1`).run()
}

export function getMemoriesForChat(chatId: string, limit = 20): Memory[] {
  const d = getDb()
  return d
    .prepare(
      `SELECT * FROM memories WHERE chat_id = ? AND retired_at IS NULL ORDER BY salience DESC, accessed_at DESC LIMIT ?`
    )
    .all(chatId, limit) as Memory[]
}

export function clearMemories(chatId: string): void {
  const d = getDb()
  d.prepare('DELETE FROM memories WHERE chat_id = ?').run(chatId)
}

// --- Scheduled Tasks ---

export interface ScheduledTask {
  id: string
  chat_id: string
  name: string | null
  prompt: string
  schedule: string
  next_run: number
  last_run: number | null
  last_result: string | null
  status: 'active' | 'paused'
  delivery_mode: 'announce' | 'silent'
  timezone: string
  run_once: number
  project_id: string | null
  /** Role the unattended run is limited to (card #195); null for every tool. */
  role?: string | null
  /** Run key of the run in flight or waiting on a retry (card #234); null when idle. */
  run_key?: string | null
  created_at: number
}

export function createTask(
  id: string,
  chatId: string,
  prompt: string,
  schedule: string,
  nextRun: number,
  name?: string,
  deliveryMode: 'announce' | 'silent' = 'announce',
  // Evaluated per call, so it follows TIMEZONE in .env rather than pinning
  // every customer's scheduled tasks to the author's own city.
  timezone = installTimezone(),
  runOnce = false,
  role: string | null = null,
  projectId: string | null = null
): void {
  const d = getDb()
  d.prepare(
    `INSERT INTO scheduled_tasks (id, chat_id, name, prompt, schedule, next_run, delivery_mode, timezone, run_once, role, project_id, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
  ).run(id, chatId, name ?? null, prompt, schedule, nextRun, deliveryMode, timezone, runOnce ? 1 : 0, role, projectId, now())
}

/** Set or clear (null) the role a task runs with. False when there is no such task. */
export function setTaskRole(id: string, role: string | null): boolean {
  return getDb().prepare('UPDATE scheduled_tasks SET role = ? WHERE id = ?').run(role, id).changes > 0
}

export function getDueTasks(): ScheduledTask[] {
  const d = getDb()
  return d
    .prepare(`SELECT * FROM scheduled_tasks WHERE status = 'active' AND next_run <= ?`)
    .all(now()) as ScheduledTask[]
}

/**
 * Record a run's outcome. `runKey` stays on the row only while the run still
 * owes something (a deferred retry); every final outcome clears it.
 */
export function updateTaskAfterRun(id: string, result: string, nextRun: number, runKey: string | null = null): void {
  const d = getDb()
  d.prepare(
    `UPDATE scheduled_tasks SET last_run = ?, last_result = ?, next_run = ?, run_key = ? WHERE id = ?`
  ).run(now(), result, nextRun, runKey, id)
}

/** A run is starting: mark the row so a crash before it ends is found at boot (card #234). */
export function markTaskRunning(id: string, runKey: string, nextRun: number, label = 'RUNNING...'): void {
  updateTaskAfterRun(id, label, nextRun, runKey)
}

/** The run ended without a result to record. Leaves a newer run's key alone. */
export function clearTaskRun(id: string, runKey: string): void {
  getDb().prepare('UPDATE scheduled_tasks SET run_key = NULL WHERE id = ? AND run_key = ?').run(id, runKey)
}

/** Rows a previous process left mid-run: a run key still set, or a RUNNING... from before the column existed. */
export function getInterruptedTasks(): ScheduledTask[] {
  return getDb()
    .prepare("SELECT * FROM scheduled_tasks WHERE run_key IS NOT NULL OR last_result = 'RUNNING...'")
    .all() as ScheduledTask[]
}

/** Shutdown stopped this run: say so on the row, keep the run key for the sweep. */
export function markTaskInterrupted(id: string): void {
  getDb().prepare("UPDATE scheduled_tasks SET last_result = 'INTERRUPTED: stopped by a restart' WHERE id = ? AND run_key IS NOT NULL").run(id)
}

/** Move only the next run time, leaving last_run and last_result as they were. */
export function setTaskNextRun(id: string, nextRun: number): void {
  getDb().prepare(`UPDATE scheduled_tasks SET next_run = ? WHERE id = ?`).run(nextRun, id)
}

/** One task as it is now, or undefined once it is deleted. */
export function getTask(id: string): ScheduledTask | undefined {
  return getDb().prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id) as ScheduledTask | undefined
}

export function getAllTasks(): ScheduledTask[] {
  const d = getDb()
  return d.prepare('SELECT * FROM scheduled_tasks ORDER BY created_at DESC').all() as ScheduledTask[]
}

export function deleteTask(id: string): boolean {
  const d = getDb()
  const result = d.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id)
  return result.changes > 0
}

export function pauseTask(id: string): boolean {
  const d = getDb()
  const result = d
    .prepare("UPDATE scheduled_tasks SET status = 'paused' WHERE id = ?")
    .run(id)
  return result.changes > 0
}

export function resumeTask(id: string, nextRun: number): boolean {
  const d = getDb()
  const result = d
    .prepare("UPDATE scheduled_tasks SET status = 'active', next_run = ? WHERE id = ?")
    .run(nextRun, id)
  return result.changes > 0
}

export function updateTaskPrompt(id: string, prompt: string): boolean {
  const d = getDb()
  const result = d
    .prepare('UPDATE scheduled_tasks SET prompt = ? WHERE id = ?')
    .run(prompt, id)
  return result.changes > 0
}

// --- Authorized Chats ---

export interface AuthorizedChat {
  chat_id: string
  label: string | null
  authorized_by: string
  created_at: number
  /** 'full' or 'limited' (card #293). Anything else reads as limited. */
  access_level: string
}

/** Authorizing a chat, or authorizing it again, always starts it limited. */
export function addAuthorizedChat(chatId: string, label: string | null, authorizedBy: string): void {
  const d = getDb()
  d.prepare(
    `INSERT OR REPLACE INTO authorized_chats (chat_id, label, authorized_by, created_at, access_level)
     VALUES (?, ?, ?, ?, 'limited')`
  ).run(chatId, label, authorizedBy, now())
}

/** Set an authorized chat's access level. False when the chat is not authorized. */
export function setAuthorizedChatLevel(chatId: string, level: 'full' | 'limited'): boolean {
  const result = getDb().prepare('UPDATE authorized_chats SET access_level = ? WHERE chat_id = ?').run(level, chatId)
  return result.changes > 0
}

/** The stored level of an authorized chat, or null when it is not one. */
export function getAuthorizedChatLevel(chatId: string): string | null {
  const row = getDb().prepare('SELECT access_level FROM authorized_chats WHERE chat_id = ?').get(chatId) as { access_level: string } | undefined
  return row ? row.access_level : null
}

export function removeAuthorizedChat(chatId: string): boolean {
  const d = getDb()
  const result = d.prepare('DELETE FROM authorized_chats WHERE chat_id = ?').run(chatId)
  return result.changes > 0
}

export function getAuthorizedChats(): AuthorizedChat[] {
  const d = getDb()
  return d.prepare('SELECT * FROM authorized_chats ORDER BY created_at DESC').all() as AuthorizedChat[]
}

export function isAuthorizedChat(chatId: string): boolean {
  const d = getDb()
  const row = d.prepare('SELECT 1 FROM authorized_chats WHERE chat_id = ?').get(chatId)
  return !!row
}

function now(): number {
  return Math.floor(Date.now() / 1000)
}

// --- Processed updates (Telegram dedupe) ---

export function hasProcessedUpdate(updateId: number): boolean {
  const d = getDb()
  const row = d.prepare('SELECT 1 FROM processed_updates WHERE update_id = ?').get(updateId)
  return !!row
}

export function markUpdateProcessed(updateId: number): void {
  const d = getDb()
  d.prepare('INSERT OR IGNORE INTO processed_updates (update_id, processed_at) VALUES (?, ?)').run(
    updateId,
    now()
  )
  // Opportunistic cleanup: drop entries older than 7 days
  d.prepare('DELETE FROM processed_updates WHERE processed_at < ?').run(now() - 7 * 86400)
}

// --- Inline button clicks (one action per card) ---

/**
 * Claim a card's single allowed click, atomically.
 *
 * Approval buttons gate things that cannot be taken back: sending an email,
 * posting a newsletter. Clearing the keyboard after a click is what used to
 * prevent a second one, and that is a visual change the client may not apply.
 * Teams desktop in particular renders a card as first sent and ignores the
 * edit that removes the buttons, so they stay clickable; a fast double-tap can
 * also beat the edit on any platform. INSERT OR IGNORE decides the winner in
 * one statement, so two clicks racing cannot both proceed.
 *
 * Returns the label already recorded when the claim is refused, so the caller
 * can say what the card was answered with rather than going silent.
 */
export function claimButtonClick(
  chatId: string,
  messageId: string,
  label: string
): { claimed: boolean; existingLabel?: string } {
  const d = getDb()
  const info = d
    .prepare(
      'INSERT OR IGNORE INTO consumed_buttons (chat_id, message_id, label, consumed_at) VALUES (?, ?, ?, ?)'
    )
    .run(chatId, messageId, label, now())
  // Claims are never pruned: a card stays tappable for as long as the chat
  // keeps it, so a claim that expired would let an old Send go out again
  // (spike #217, S6b). One small row per answered card.
  if (info.changes === 1) return { claimed: true }
  const row = d
    .prepare('SELECT label FROM consumed_buttons WHERE chat_id = ? AND message_id = ?')
    .get(chatId, messageId) as { label: string } | undefined
  return { claimed: false, existingLabel: row?.label }
}

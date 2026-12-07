/**
 * Settings > Export (card #287): everything the web app owner can see of their
 * own account, as one zip. Read only. Nothing is masked (it is the owner's own
 * data on their own machine), no model is called, and nothing that is a
 * credential or another chat's data goes in.
 *
 * Included: web conversations and their messages (JSON and one markdown file
 * each), memories, goals (PROFILE.md Priorities) and pinned decisions.
 * Left out: secrets, tokens, .env, the vault, sessions, audit logs, usage,
 * attachment files (their names stay), Drive, other chats (Telegram, Teams),
 * and the privacy name list.
 */
import { getDb } from '../db.js'
import { chatOfScope } from '../projects/store.js'
import { privacyOnFor } from '../privacy/index.js'
import { getCurrentVersion } from '../updater.js'
import { listConversations, listMessages } from './conversations.js'
import { readGoals } from './goals.js'
import { buildZipBuffer, type ZipFile } from './zip.js'

export const EXPORT_FORMAT = 'havn-export'
export const EXPORT_FORMAT_VERSION = 1

export class ExportTooLarge extends Error {
  constructor() {
    super('export_too_large')
  }
}

const SCOPE_SEP = '::project::'

export const README = `# Havn export

This zip holds your own data from your assistant's web app, as it was on the
date in manifest.json. Exporting changes nothing and deletes nothing.

format: ${EXPORT_FORMAT}
format_version: ${EXPORT_FORMAT_VERSION}

## Files

- manifest.json: format, format_version, when it was made, counts, what was left out.
- conversations.json: every web chat. { format_version, conversations: [ { id, title, project_id, created_at, updated_at, messages: [ { role, content, created_at, source, attachments } ] } ] }.
  role is "user" or "assistant". source is "voice" for words said on a voice call from the chat, "" otherwise. created_at is ISO 8601 in UTC. attachments lists names and kinds only, the files are not included.
- conversations/<date>-<title>-<id>.md: the same chats, one readable markdown file each.
- memories.json: what the assistant remembers. { memories: [ { content, type, salience, origin, topics, scope, created_at, retired, retired_at, retired_reason } ] }.
  type is "semantic" or "episodic". origin says where it came from (owner, assistant, untrusted, system, legacy). A retired memory was replaced by a newer one and is no longer recalled.
- goals.json: the bullets under Priorities in PROFILE.md. { goals: [ { text, done } ] }.
- decisions.json: decisions you pinned. { decisions: [ { topic, text, created_at, scope } ] }.

## Not included

Passwords, API keys, tokens, sign-in sessions, the vault, logs, usage figures, attached or uploaded files, Google Drive files, other chats (Telegram, Teams) and the privacy name list.

## Reading it again

conversations.json keeps to one small shape so another tool, or a later version of this app, can read it back in. A reader should ignore fields it does not know.
`

export interface ExportOptions {
  /** Refuse once the content passes this many bytes. */
  maxBytes: number
  now?: Date
}

export interface ExportResult {
  zip: Buffer
  counts: { conversations: number; messages: number; memories: number; goals: number; decisions: number }
}

const iso = (ms: number): string => new Date(ms).toISOString()
const isoSec = (s: number): string => new Date(s * 1000).toISOString()

const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (c) => '\\' + c)

function slug(s: string): string {
  const t = s.normalize('NFKD').replace(/[^\x00-\x7f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return t.slice(0, 40).replace(/-+$/, '') || 'chat'
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

const scopeProject = (scope: string, chatId: string): string => (scope === chatId ? '' : scope.slice(chatId.length + SCOPE_SEP.length))

const tick = () => new Promise<void>((r) => setImmediate(r))

export async function buildExport(chatId: string, opts: ExportOptions): Promise<ExportResult> {
  const now = opts.now ?? new Date()
  const files: ZipFile[] = []
  let bytes = 0
  const add = (name: string, data: string): void => {
    bytes += Buffer.byteLength(data)
    if (bytes > opts.maxBytes) throw new ExportTooLarge()
    files.push({ name, data })
  }

  // Conversations, oldest first.
  const convs = listConversations(chatId).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
  let messageCount = 0
  const convJson: unknown[] = []
  const used = new Set<string>()
  for (const c of convs) {
    const msgs = listMessages(c.id)
    messageCount += msgs.length
    const title = oneLine(c.title) || 'Untitled chat'
    convJson.push({
      id: c.id,
      title: c.title,
      project_id: c.projectId,
      created_at: iso(c.createdAt),
      updated_at: iso(c.updatedAt),
      messages: msgs.map((m) => ({
        role: m.role,
        content: m.content,
        created_at: iso(m.createdAt),
        source: m.voice ? 'voice' : '',
        attachments: m.files.map((f) => ({ name: f.name, kind: f.kind })),
      })),
    })
    let base = `${iso(c.createdAt).slice(0, 10)}-${slug(c.title)}-${c.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}`
    while (used.has(base)) base += '-x'
    used.add(base)
    const md = [`# ${title}`, '', `Started ${iso(c.createdAt)}. Last message ${iso(c.updatedAt)}.`, '']
    for (const m of msgs) {
      md.push(`**${m.role === 'user' ? 'You' : 'Assistant'}** (${iso(m.createdAt)})${m.voice ? ' (Voice call)' : ''}`, '', m.content, '')
      if (m.files.length) md.push('Attachments: ' + m.files.map((f) => oneLine(f.name)).join(', '), '')
    }
    add(`conversations/${base}.md`, md.join('\n'))
    await tick()
  }
  add('conversations.json', JSON.stringify({ format_version: EXPORT_FORMAT_VERSION, conversations: convJson }, null, 2))

  // Memories: the chat's own and its projects'.
  const d = getDb()
  const memRows = d
    .prepare("SELECT id, chat_id, content, sector, salience, origin, created_at, retired_at, retired_reason FROM memories WHERE chat_id = ? OR chat_id LIKE ? ESCAPE '\\' ORDER BY created_at, id")
    .all(chatId, likeEscape(chatId + SCOPE_SEP) + '%') as Array<{
    id: number
    chat_id: string
    content: string
    sector: string
    salience: number
    origin: string | null
    created_at: number
    retired_at: number | null
    retired_reason: string | null
  }>
  const topicRows = d.prepare('SELECT memory_id, topic FROM memory_topics WHERE chat_id = ? OR chat_id LIKE ? ESCAPE \'\\\'').all(chatId, likeEscape(chatId + SCOPE_SEP) + '%') as Array<{ memory_id: number; topic: string }>
  const topics = new Map<number, string[]>()
  for (const t of topicRows) topics.set(t.memory_id, [...(topics.get(t.memory_id) ?? []), t.topic])
  const memories = memRows
    .filter((m) => chatOfScope(m.chat_id) === chatId)
    .map((m) => ({
      content: m.content,
      type: m.sector,
      salience: m.salience,
      origin: m.origin ?? 'legacy',
      topics: topics.get(m.id) ?? [],
      scope: scopeProject(m.chat_id, chatId),
      created_at: isoSec(m.created_at),
      retired: m.retired_at !== null,
      retired_at: m.retired_at !== null ? isoSec(m.retired_at) : null,
      retired_reason: m.retired_reason,
    }))
  add('memories.json', JSON.stringify({ format_version: EXPORT_FORMAT_VERSION, memories }, null, 2))

  const goals = readGoals().goals.map((g) => ({ text: g.text, done: g.done }))
  add('goals.json', JSON.stringify({ format_version: EXPORT_FORMAT_VERSION, goals }, null, 2))

  const decRows = d
    .prepare("SELECT chat_id, topic, text, created_at FROM decisions WHERE (chat_id = ? OR chat_id LIKE ? ESCAPE '\\') AND retired_at IS NULL ORDER BY created_at, id")
    .all(chatId, likeEscape(chatId + SCOPE_SEP) + '%') as Array<{ chat_id: string; topic: string | null; text: string; created_at: number }>
  const decisions = decRows
    .filter((r) => chatOfScope(r.chat_id) === chatId)
    .map((r) => ({ topic: r.topic, text: r.text, created_at: isoSec(r.created_at), scope: scopeProject(r.chat_id, chatId) }))
  add('decisions.json', JSON.stringify({ format_version: EXPORT_FORMAT_VERSION, decisions }, null, 2))

  const counts = { conversations: convs.length, messages: messageCount, memories: memories.length, goals: goals.length, decisions: decisions.length }
  const privacyOn = privacyOnFor(chatId)
  let version = ''
  try {
    version = getCurrentVersion()
  } catch {
    // an export does not need a version
  }
  add(
    'manifest.json',
    JSON.stringify(
      {
        format: EXPORT_FORMAT,
        format_version: EXPORT_FORMAT_VERSION,
        exported_at: now.toISOString(),
        app_version: version,
        counts,
        privacy_filter: {
          on: privacyOn,
          note: privacyOn
            ? 'The privacy filter was on. This export is your own data and is not masked: names and contact details appear as you wrote them.'
            : 'The privacy filter was off. Nothing was masked.',
        },
        excluded: [
          'secrets, API keys, tokens and the vault',
          'sign-in sessions and logs',
          'usage figures',
          'attached and uploaded files (names only)',
          'Google Drive files',
          'other chats (Telegram, Teams)',
          'the privacy name list',
        ],
      },
      null,
      2,
    ),
  )
  add('README.md', README)

  const zip = buildZipBuffer(files, now)
  if (zip.length > opts.maxBytes) throw new ExportTooLarge()
  return { zip, counts }
}

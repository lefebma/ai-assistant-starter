/**
 * The App Review link: a sign-in link that works more than once until it
 * expires or is cancelled, for the reviewer of the Havn iPhone app. Ignored
 * unless REVIEW_LINK=on, which on a hosted box only root can set.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const flag = vi.hoisted(() => ({ on: true }))
vi.mock('../src/config.js', async (orig) => {
  const real = await orig<typeof import('../src/config.js')>()
  return {
    ...real,
    PRIMARY_CHAT_ID: '4242',
    get REVIEW_LINK() {
      return flag.on
    },
  }
})

const DAY = 24 * 3600_000
let s: typeof import('../src/web/sessions.js')
let r: typeof import('../src/web/review-link.js')
let cli: typeof import('../src/review-link-cli.js')
let db: typeof import('../src/db.js')

beforeAll(async () => {
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'web-review-'))
  db = await import('../src/db.js')
  db.initDatabase()
  s = await import('../src/web/sessions.js')
  r = await import('../src/web/review-link.js')
  cli = await import('../src/review-link-cli.js')
})

beforeEach(() => {
  flag.on = true
  s.revokeAllWebSessions('4242')
  s.revokeAllWebSessions('other')
})

describe('review link', () => {
  it('signs in more than once', () => {
    const { token } = r.createReviewLink('4242', 30, 0)
    const a = s.exchangeWebLink(token, 'iPhone', 1000, 'app')
    const b = s.exchangeWebLink(token, 'iPad', 2000, 'app')
    expect(a?.chatId).toBe('4242')
    expect(b?.chatId).toBe('4242')
    expect(a!.sessionId).not.toBe(b!.sessionId)
  })
  it('has the 43-character shape the iPhone app accepts', () => {
    expect(r.createReviewLink('4242', 30, 0).token).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })
  it('is refused once it expires', () => {
    const { token, expiresAt } = r.createReviewLink('4242', 30, 0)
    expect(expiresAt).toBe(30 * DAY)
    expect(s.exchangeWebLink(token, '', 30 * DAY)).toBeNull()
  })
  it('never lets a session outlive the link, however often it is used', () => {
    const { token } = r.createReviewLink('4242', 40, 0)
    const made = s.exchangeWebLink(token, '', 39 * DAY)!
    expect(made.expiresAt).toBe(40 * DAY)
    expect(s.resolveWebSession(made.sessionId, 39 * DAY + 2 * 3600_000)?.expiresAt).toBe(40 * DAY)
    expect(s.resolveWebSession(made.sessionId, 40 * DAY)).toBeNull()
  })
  it('a normal sign-in link neither uses it up nor replaces it', () => {
    const { token } = r.createReviewLink('4242', 30, 0)
    s.exchangeWebLink(s.mintWebLink('4242', 10).token, '', 11)
    s.mintWebLink('4242', 12)
    expect(s.exchangeWebLink(token, '', 13)).not.toBeNull()
  })
  it('a new one cancels the old link and its sessions', () => {
    const old = r.createReviewLink('4242', 30, 0)
    const session = s.exchangeWebLink(old.token, '', 1)!.sessionId
    const fresh = r.createReviewLink('4242', 30, 2)
    expect(s.exchangeWebLink(old.token, '', 3)).toBeNull()
    expect(s.resolveWebSession(session, 3)).toBeNull()
    expect(s.exchangeWebLink(fresh.token, '', 3)).not.toBeNull()
  })
  it('signing every browser out cancels it too', () => {
    const { token } = r.createReviewLink('4242', 30, 0)
    s.revokeAllWebSessions('4242')
    expect(s.exchangeWebLink(token, '', 1)).toBeNull()
  })
  it('turning the setting off refuses the link and its open sessions, not the owner', () => {
    const { token } = r.createReviewLink('4242', 30, 0)
    const review = s.exchangeWebLink(token, '', 1)!.sessionId
    const owner = s.exchangeWebLink(s.mintWebLink('4242', 1).token, '', 2)!.sessionId
    flag.on = false
    expect(s.exchangeWebLink(token, '', 3)).toBeNull()
    expect(s.resolveWebSession(review, 3)).toBeNull()
    expect(s.resolveWebSession(owner, 3)?.chatId).toBe('4242')
  })
  it('ends a session at the link date even if an older version pushed its expiry past it', () => {
    const { token } = r.createReviewLink('4242', 2, 0)
    const { sessionId } = s.exchangeWebLink(token, '', 1)!
    db.getDb().prepare('UPDATE web_sessions SET expires_at = ? WHERE review_until IS NOT NULL').run(31 * DAY)
    expect(s.resolveWebSession(sessionId, 2 * DAY)).toBeNull()
    expect(s.listWebSessions('4242')).toEqual([])
  })
  it('signing out other devices from an owner session cancels the link as well', () => {
    const { token } = r.createReviewLink('4242', 30, 0)
    const owner = s.exchangeWebLink(s.mintWebLink('4242', 1).token, '', 2)!.sessionId
    s.revokeOtherWebSessions('4242', s.resolveWebSession(owner, 3)!.idHash)
    expect(s.exchangeWebLink(token, '', 4)).toBeNull()
  })
  it('a review session can sign out itself and other reviewers, never the owner or the link', () => {
    const { token } = r.createReviewLink('4242', 30, 0)
    const id = (x: string) => s.resolveWebSession(x, 5)?.idHash
    const owner = s.exchangeWebLink(s.mintWebLink('4242', 1).token, '', 2)!.sessionId
    const a = s.exchangeWebLink(token, '', 2)!.sessionId
    const b = s.exchangeWebLink(token, '', 2)!.sessionId
    expect(s.revokeWebSession('4242', id(owner)!, id(a)!)).toBe(false)
    expect(s.revokeOtherWebSessions('4242', id(a)!)).toBe(1)
    expect(id(b)).toBeUndefined()
    expect(id(owner)).toBeDefined()
    expect(s.exchangeWebLink(token, '', 6)).not.toBeNull()
    expect(s.revokeWebSession('4242', id(a)!, id(a)!)).toBe(true)
  })
  it('making a link ends keys and links handed out before, since old chats may still show them', async () => {
    const keys = await import('../src/shortcut-tokens.js')
    const voice = await import('../src/voice-links.js')
    keys.mintShortcutToken('4242')
    voice.mintVoiceLink('4242')
    const old = s.mintWebLink('4242').token
    r.createReviewLink('4242', 30)
    for (const t of ['shortcut_tokens', 'voice_links', 'web_link_tokens'])
      expect((db.getDb().prepare(`SELECT COUNT(*) n FROM ${t} WHERE chat_id = '4242'`).get() as { n: number }).n, t).toBe(0)
    expect(s.exchangeWebLink(old, '')).toBeNull()
  })
  it('a link cannot be cancelled by another process between the check and the sign-in', () => {
    const { token } = r.createReviewLink('4242', 30)
    const d = db.getDb()
    const other = new Database(d.name, { timeout: 0 })
    const prepare = d.prepare.bind(d)
    let refused = false
    const spy = vi.spyOn(d, 'prepare').mockImplementation(((sql: string) => {
      if (sql.startsWith('INSERT INTO web_sessions')) {
        try {
          other.prepare("DELETE FROM web_review_links WHERE chat_id = '4242'").run()
        } catch (e) {
          refused = (e as { code?: string }).code === 'SQLITE_BUSY'
        }
      }
      return prepare(sql)
    }) as typeof d.prepare)
    try {
      expect(s.exchangeWebLink(token, '')).not.toBeNull()
      expect(refused).toBe(true)
    } finally {
      spy.mockRestore()
      other.close()
    }
  })
  it('stores no raw token', () => {
    const { token } = r.createReviewLink('4242', 30, 0)
    expect(JSON.stringify(db.getDb().prepare('SELECT * FROM web_review_links').all())).not.toContain(token)
  })
  it('shows as App Review in the signed-in devices list', () => {
    const { token } = r.createReviewLink('4242', 30, 0)
    s.exchangeWebLink(token, 'Havn app (iPhone)', 1, 'app')
    expect(s.listWebSessions('4242').map((x) => x.label)).toEqual(['App Review: Havn app (iPhone)'])
  })
})

describe('review-link command', () => {
  const T = Date.UTC(2026, 11, 23)
  it('creates a link for the primary chat, 60 days unless told otherwise', () => {
    const out = cli.run(['create', 'dryrun.gethavn.ai'], T)
    const token = out.match(/https:\/\/dryrun\.gethavn\.ai\/app#token=([A-Za-z0-9_-]{43})\n/)![1]!
    expect(s.exchangeWebLink(token, '', T + 59 * DAY)?.chatId).toBe('4242')
    expect(s.exchangeWebLink(token, '', T + 60 * DAY)).toBeNull()
    expect(cli.run(['create', 'dryrun.gethavn.ai', '--days', '5'], T)).toContain('2026-12-28')
  })
  it('refuses to create one while the setting is off', () => {
    flag.on = false
    expect(() => cli.run(['create', 'dryrun.gethavn.ai'], T)).toThrow(/REVIEW_LINK=on/)
  })
  it.each([['0'], ['181'], ['1.5'], ['x'], ['']])('refuses --days %s', (d) => {
    expect(() => cli.run(['create', 'dryrun.gethavn.ai', '--days', d], T)).toThrow(/1 to 180/)
  })
  it('refuses a bad hostname or an unknown command', () => {
    expect(() => cli.run(['create', 'https://x/y'], T)).toThrow(/Usage/)
    expect(() => cli.run(['create'], T)).toThrow(/Usage/)
    expect(() => cli.run([], T)).toThrow(/Usage/)
  })
  it('status says whether a link is live, never the token', () => {
    expect(cli.run(['status'], T)).toMatch(/No review link/)
    const token = cli.run(['create', 'dryrun.gethavn.ai'], T).match(/token=(\S+)/)![1]!
    const st = cli.run(['status'], T)
    expect(st).toContain('2027-02-21')
    expect(st).not.toContain(token)
  })
  it('revoke also ends Shortcut keys, voice links and voice sessions', async () => {
    const keys = await import('../src/shortcut-tokens.js')
    const links = await import('../src/voice-links.js')
    const voice = await import('../src/voice-sessions.js')
    keys.mintShortcutToken('4242')
    links.mintVoiceLink('4242')
    voice.createVoiceSession('4242', Date.now() + DAY)
    cli.run(['revoke'], T)
    for (const t of ['shortcut_tokens', 'voice_links', 'voice_sessions'])
      expect((db.getDb().prepare(`SELECT COUNT(*) n FROM ${t} WHERE chat_id = '4242'`).get() as { n: number }).n, t).toBe(0)
  })
  it('revoke ends the link and signs out everyone, so nothing a reviewer opened survives', () => {
    const token = cli.run(['create', 'dryrun.gethavn.ai'], T).match(/token=(\S+)/)![1]!
    const review = s.exchangeWebLink(token, '', T)!.sessionId
    const other = s.exchangeWebLink(s.mintWebLink('4242', T).token, '', T)!.sessionId
    expect(cli.run(['revoke'], T)).toMatch(/2 signed out/)
    expect(s.exchangeWebLink(token, '', T)).toBeNull()
    expect(s.resolveWebSession(review, T)).toBeNull()
    expect(s.resolveWebSession(other, T)).toBeNull()
  })
})

describe('web chat commands while review access is on', () => {
  it.each(['/app', '/app signout', '/shortcut', '/voice ui', '/authorize add 1', '/secret set X', '/connect gmail', '/update apply', '/APP', '/made-up'])(
    'refuses %s', (c) => expect(r.reviewBlocksCommand(c)).toBe(true))
  it.each(['/newchat', '/model sonnet', '/effort high', '/help', '/cancel', '/steer shorter', 'hello /app', 'what is /app?'])(
    'allows %s', (c) => expect(r.reviewBlocksCommand(c)).toBe(false))
  it('blocks nothing when the setting is off', () => {
    flag.on = false
    expect(r.reviewBlocksCommand('/app')).toBe(false)
  })
})

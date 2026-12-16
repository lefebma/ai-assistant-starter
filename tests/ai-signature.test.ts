/** Card #314: AI assistant signature. Core rules, then every send path (IMAP, Graph, CLI). */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { simpleParser } from 'mailparser'

import { vi } from 'vitest'
vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'ai-sig-store-'))
  process.env['OWNER_NAME'] = 'Jane'
})

import { initDatabase, setAppState } from '../src/db.js'
import {
  aiSignatureApplies, aiSignatureLine, appendAiSignature, getAiSignature, hasAiSignature, setAiSignature, withAiSignature,
} from '../src/ai-signature.js'
import { draftMail as imapDraft, replyDraft as imapReply, compose, makeId } from '../src/imap/mail.js'
import { draftMail as msDraft, replyDraft as msReply } from '../src/ms/mail.js'
import { run } from '../src/ai-signature-cli.js'
import { fakeMailbox } from './imap-fakes.js'

const LINE = "Sent by Jane's AI assistant."
const OWNER = 'jane@me.com'

beforeAll(() => initDatabase())
beforeEach(() => {
  setAppState('aisig.enabled', '')
  setAppState('aisig.accounts', '')
})

function msFake() {
  const calls: { path: string; body: any }[] = []
  return { calls, client: { get: async () => ({}), post: async (path: string, body: unknown) => { calls.push({ path, body }); return { id: 'D1' } }, patch: async () => ({}) } as never }
}

describe('core', () => {
  it('reads the owner name from the profile', () => expect(aiSignatureLine()).toBe(LINE))
  it('is OFF by default and leaves the body unchanged', () => {
    expect(getAiSignature()).toEqual({ enabled: false, accounts: {} })
    expect(withAiSignature('Hi\n\nJane', { account: OWNER, recipients: ['a@b.com'] })).toBe('Hi\n\nJane')
  })
  it('persists in the store (a fresh read sees it)', () => {
    setAiSignature({ enabled: true, account: { id: 'Jane@Me.com', value: false } })
    expect(getAiSignature()).toEqual({ enabled: true, accounts: { 'jane@me.com': false } })
  })
  it('puts the line AFTER the signature block, plain text', () => {
    setAiSignature({ enabled: true })
    expect(withAiSignature('Hi Sam\n\nJane Doe\nOwner\n', { account: OWNER, recipients: ['sam@x.com'] })).toBe(`Hi Sam\n\nJane Doe\nOwner\n\n${LINE}\n`)
  })
  it('HTML variant', () => {
    expect(appendAiSignature('<p>Hi</p>', { html: true })).toBe("<p>Hi</p><p>Sent by Jane&#39;s AI assistant.</p>")
    expect(appendAiSignature('<body><p>Hi</p></body>', { html: true })).toBe("<body><p>Hi</p><p>Sent by Jane&#39;s AI assistant.</p></body>")
  })
  it('exactly once, in every spelling; a quoted earlier line does not hide it', () => {
    for (const b of [`Hi\n${LINE}\n`, "<p>Sent by Jane&#39;s AI assistant.</p>", 'Sent by Jane’s AI assistant.']) {
      expect(hasAiSignature(b)).toBe(true)
      expect(appendAiSignature(b)).toBe(b)
    }
    const fwd = `FYI\n\n> ${LINE}\n\nmore`
    expect(appendAiSignature(fwd)).toBe(`${fwd}\n\n${LINE}\n`)
  })
  it('a body that already ends with the line keeps one copy, whatever HTML or spacing follows it', () => {
    setAiSignature({ enabled: true })
    const L = 'Sent by Jane&#39;s AI assistant.'
    for (const body of [
      `<p>Hi</p><p>${L}<br></p>`,
      `<p>Hi</p><p>${L}</p><br>`,
      `<p>Hi</p><p>${L}</p><div><br></div>`,
      `<p>Hi</p><p>${L}&nbsp;</p>`,
      `<p class=MsoNormal>${L}<o:p></o:p></p></div></body></html>`,
      `<table><tr><td>${L}</td></tr></table>`,
      `<font>${L}</font><!-- end -->`,
      `Hi\r\n\r\n${LINE}\r\n`,
    ]) expect(withAiSignature(body, { account: OWNER, recipients: ['a@b.com'], html: body.startsWith('<') })).toBe(body)
  })
  it('a reply whose quoted tail ends with the line still gets its own', () => {
    setAiSignature({ enabled: true })
    const reply = `Thanks, done.\n\n> Hi\n> ${LINE}`
    expect(hasAiSignature(reply)).toBe(false)
    expect(hasAiSignature(`Thanks\n\n> > ${LINE}\n`)).toBe(false)
    expect(withAiSignature(reply, { account: OWNER, recipients: ['a@b.com'] })).toBe(`${reply}\n\n${LINE}\n`)
  })
  it('an HTML-escaped owner name is found, so the line is not doubled', () => {
    for (const owner of ["D'Arcy", 'Smith & Jones', "O'Neil O'Brien"]) {
      const once = appendAiSignature('<p>Hi</p>', { html: true, owner })
      expect(once).not.toContain("'")
      expect(hasAiSignature(once, owner)).toBe(true)
      expect(appendAiSignature(once, { html: true, owner })).toBe(once)
    }
    expect(hasAiSignature('<p>Sent by Jane&#8217;s AI assistant.</p>')).toBe(true)
    expect(hasAiSignature('<p>Sent by Jane&#x2019;s AI assistant.</p>')).toBe(true)
  })
  it('a signed message quoted in a blockquote does not count for the new text', () => {
    const q = '<p>New text</p><blockquote><p>Sent by Jane&#39;s AI assistant.</p></blockquote>'
    expect(hasAiSignature(q)).toBe(false)
    expect(hasAiSignature(q + '</div></body></html>')).toBe(false)
  })
  it('stays fast on a long hostile body', () => {
    const evil = '<p> </p><!---->'.repeat(20000) + 'x' + ' '.repeat(50000) + '<!--'.repeat(5000) + '\n> '.repeat(20000)
    const t = Date.now()
    expect(hasAiSignature(evil)).toBe(false)
    expect(hasAiSignature(evil + '\n' + LINE + '</p></div>'.repeat(50))).toBe(true)
    expect(Date.now() - t).toBeLessThan(200)
  })
  it('per-account override wins both ways; prototype keys are not overrides', () => {
    setAiSignature({ enabled: true, account: { id: 'work@x.com', value: false } })
    expect(aiSignatureApplies('work@x.com', ['a@b.com'])).toBe(false)
    expect(aiSignatureApplies('other@x.com', ['a@b.com'])).toBe(true)
    setAiSignature({ enabled: false, account: { id: 'work@x.com', value: true } })
    expect(aiSignatureApplies('work@x.com', ['a@b.com'])).toBe(true)
    expect(aiSignatureApplies('constructor', ['a@b.com'])).toBe(false)
  })
  it('never to the owner alone; signs when anyone else is on it', () => {
    setAiSignature({ enabled: true })
    expect(aiSignatureApplies(OWNER, [OWNER])).toBe(false)
    expect(aiSignatureApplies(OWNER, [`Jane <${OWNER}>`])).toBe(false)
    expect(aiSignatureApplies(OWNER, [OWNER, 'sam@x.com'])).toBe(true)
  })
})

describe('IMAP drafts (and so sends: a send is the stored draft)', () => {
  it('off: unchanged', async () => {
    const box = fakeMailbox()
    await imapDraft(box, { from: OWNER, to: ['bob@x.com'], subject: 'Hi', body: 'Hello Bob' })
    expect((await simpleParser(box.folders.get('Draft')![0]!.raw)).text?.trim()).toBe('Hello Bob')
  })
  it('on: the draft shows the line once', async () => {
    setAiSignature({ enabled: true })
    const box = fakeMailbox()
    await imapDraft(box, { from: OWNER, to: ['bob@x.com'], subject: 'Hi', body: 'Hello Bob' })
    expect((await simpleParser(box.folders.get('Draft')![0]!.raw)).text?.trim()).toBe(`Hello Bob\n\n${LINE}`)
  })
  it('on: a draft to the owner alone is unchanged', async () => {
    setAiSignature({ enabled: true })
    const box = fakeMailbox()
    await imapDraft(box, { from: OWNER, to: [OWNER], subject: 'Note', body: 'Self' })
    expect((await simpleParser(box.folders.get('Draft')![0]!.raw)).text?.trim()).toBe('Self')
  })
  it('on: HTML draft gets a paragraph', async () => {
    setAiSignature({ enabled: true })
    const box = fakeMailbox()
    await imapDraft(box, { from: OWNER, to: ['bob@x.com'], subject: 'Hi', body: '<p>Hello</p>', html: true })
    expect((await simpleParser(box.folders.get('Draft')![0]!.raw)).html).toContain('<p>Sent by Jane&#39;s AI assistant.</p>')
  })
  it('on: a reply has the line under the new text, above the quote, once (even if the original was signed)', async () => {
    setAiSignature({ enabled: true })
    const box = fakeMailbox()
    const uid = box.put('INBOX', await compose({ from: 'Sam <sam@x.com>', to: [OWNER], subject: 'Q', body: `Numbers.\n\n${LINE}` }), {})
    const d = await imapReply(box, OWNER, `INBOX:${uid}`, 'Thanks.')
    const text = (await simpleParser(box.folders.get('Draft')!.find((s) => makeId('Draft', s.uid) === d.id)!.raw)).text!
    expect(text.indexOf('Thanks.')).toBeLessThan(text.indexOf(LINE))
    expect(text.indexOf(LINE)).toBeLessThan(text.indexOf('On '))
    expect(text.split(LINE).length - 1).toBe(2) // ours above the quote, the original's inside the quote
  })
})

describe('Outlook (Graph) drafts and replies', () => {
  it('off: unchanged; on: the line once; per-account off wins', async () => {
    let f = msFake()
    await msDraft(f.client, { to: ['a@b.com'], subject: 'S', body: 'B' }, OWNER)
    expect((f.calls[0]!.body as any).body.content).toBe('B')
    setAiSignature({ enabled: true })
    f = msFake()
    await msDraft(f.client, { to: ['a@b.com'], subject: 'S', body: 'B' }, OWNER)
    expect((f.calls[0]!.body as any).body.content).toBe(`B\n\n${LINE}\n`)
    await msDraft(f.client, { to: ['a@b.com'], subject: 'S', body: `B\n${LINE}` }, OWNER)
    expect((f.calls[1]!.body as any).body.content.split(LINE).length - 1).toBe(1)
    await msDraft(f.client, { to: ['a@b.com'], subject: 'S', body: '<p>B</p>', html: true }, OWNER)
    expect((f.calls[2]!.body as any).body.content).toContain("<p>Sent by Jane&#39;s AI assistant.</p>")
    await msDraft(f.client, { to: [OWNER], subject: 'S', body: 'Self' }, OWNER)
    expect((f.calls[3]!.body as any).body.content).toBe('Self')
    setAiSignature({ account: { id: OWNER, value: false } })
    await msDraft(f.client, { to: ['a@b.com'], subject: 'S', body: 'B' }, OWNER)
    expect((f.calls[4]!.body as any).body.content).toBe('B')
  })
  it('on: the reply comment carries the line once', async () => {
    setAiSignature({ enabled: true })
    const f = msFake()
    await msReply(f.client, 'AAA', 'Thanks', false, OWNER)
    expect((f.calls[0]!.body as any).comment).toBe(`Thanks\n\n${LINE}\n`)
  })
})

describe('CLI (gog, Slack skill)', () => {
  it('apply follows the switch, the override and the owner rule', () => {
    expect(run(['apply', '--account', OWNER, '--to', 'a@b.com'], () => 'Hi')).toBe('Hi')
    run(['set', 'on'])
    expect(run(['apply', '--account', OWNER, '--to', 'a@b.com'], () => 'Hi')).toBe(`Hi\n\n${LINE}\n`)
    expect(run(['apply', '--account', OWNER, '--to', OWNER], () => 'Hi')).toBe('Hi')
    run(['account', OWNER, 'off'])
    expect(run(['apply', '--account', OWNER, '--to', 'a@b.com'], () => 'Hi')).toBe('Hi')
    expect(JSON.parse(run(['status']))).toEqual({ enabled: true, accounts: { [OWNER]: false } })
  })
})

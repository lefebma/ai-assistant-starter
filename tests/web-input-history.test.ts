/**
 * Card #309: arrow-up recall of the owner's own messages, and the copy button
 * on past messages. The recall rules live in public/app/history.js; the static
 * checks make sure the page wires them and the button is reachable by touch
 * and keyboard.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error plain ES module shipped to the browser, no type declarations
import { historyFrom, createRecall, copyLabel, MAX_HISTORY } from '../public/app/history.js'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app')
const css = readFileSync(join(APP, 'app.css'), 'utf-8')
const js = readFileSync(join(APP, 'app.js'), 'utf-8')

const user = (content: string, extra: Record<string, unknown> = {}) => ({ role: 'user', content, ...extra })
const reply = (content: string) => ({ role: 'assistant', content })

describe('historyFrom', () => {
  it('keeps only the owner\'s own typed messages, oldest first', () => {
    const h = historyFrom([user('one'), reply('r1'), user('two'), reply('r2')], [])
    expect(h).toEqual(['one', 'two'])
  })

  it('includes slash commands and queued messages, in order', () => {
    const h = historyFrom([user('/model opus'), reply('ok')], [{ text: 'waiting one', state: 'queued' }, { text: 'waiting two', state: 'sending' }])
    expect(h).toEqual(['/model opus', 'waiting one', 'waiting two'])
  })

  it('leaves out button clicks, voice transcripts, empty messages and /secret', () => {
    const h = historyFrom(
      [user('[button_click]: Send'), user('said aloud', { voice: true }), user(''), user('/secret set KEY abc'), user('real')],
      [{ text: '[button_click]: Discard' }, { text: '/secret set K v' }]
    )
    expect(h).toEqual(['real'])
  })

  it('skips an immediate repeat and keeps only the newest MAX_HISTORY', () => {
    expect(historyFrom([user('a'), user('a'), user('b')], [])).toEqual(['a', 'b'])
    const many = Array.from({ length: MAX_HISTORY + 20 }, (_, i) => user('m' + i))
    const h = historyFrom(many, [])
    expect(h).toHaveLength(MAX_HISTORY)
    expect(h[h.length - 1]).toBe('m' + (MAX_HISTORY + 19))
  })
})

describe('createRecall', () => {
  const hist = ['first', 'second', 'third']

  it('Up in an empty box recalls the newest, again steps back, Down steps forward and restores the draft', () => {
    const r = createRecall()
    expect(r.up('', 0, 0, hist)).toBe('third')
    expect(r.up('third', 5, 5, hist)).toBe('second')
    expect(r.up('second', 6, 6, hist)).toBe('first')
    expect(r.up('first', 0, 0, hist)).toBe('first') // at the oldest: stays
    expect(r.down('first', 5, 5, hist)).toBe('second')
    expect(r.down('second', 6, 6, hist)).toBe('third')
    expect(r.down('third', 5, 5, hist)).toBe('') // past the newest: back to what was typed
    expect(r.down('', 0, 0, hist)).toBeNull() // no longer recalling
  })

  it('restores a half-typed draft when Down walks off the newest', () => {
    const r = createRecall()
    expect(r.up('half typed', 0, 0, hist)).toBe('third') // cursor on the first line
    expect(r.down('third', 5, 5, hist)).toBe('half typed')
  })

  it('does not start while the cursor is below the first line, so Up still moves inside multi-line text', () => {
    const r = createRecall()
    expect(r.up('line one\nline two', 12, 12, hist)).toBeNull()
    expect(r.up('line one\nline two', 3, 3, hist)).toBe('third')
  })

  it('does not start over a selection, or with no history', () => {
    const r = createRecall()
    expect(r.up('abc', 0, 3, hist)).toBeNull()
    expect(r.up('', 0, 0, [])).toBeNull()
  })

  it('Down does nothing unless a recall is in progress, and waits for the last line of recalled text', () => {
    const r = createRecall()
    expect(r.down('typing', 6, 6, hist)).toBeNull()
    r.up('', 0, 0, ['a\nb', 'c'])
    r.up('c', 1, 1, ['a\nb', 'c'])
    expect(r.down('a\nb', 0, 0, ['a\nb', 'c'])).toBeNull() // cursor on the first of two lines
    expect(r.down('a\nb', 3, 3, ['a\nb', 'c'])).toBe('c')
  })

  it('editing a recalled message ends the recall, so Up starts again from the newest', () => {
    const r = createRecall()
    r.up('', 0, 0, hist)
    r.edited('third!')
    expect(r.down('third!', 6, 6, hist)).toBeNull()
    expect(r.up('third!', 0, 0, hist)).toBe('third')
    r.reset()
    expect(r.down('third', 5, 5, hist)).toBeNull()
  })
})

describe('copyLabel', () => {
  it('names the action and the confirmed state', () => {
    expect(copyLabel(false)).toBe('Copy')
    expect(copyLabel(true)).toBe('Copied')
  })
})

describe('page wiring (card #309)', () => {
  it('imports the recall rules and handles Up and Down in the message box', () => {
    expect(js).toMatch(/from '\.\/history\.js'/)
    expect(js).toMatch(/recall\.up\(/)
    expect(js).toMatch(/recall\.down\(/)
  })

  it('puts a real button on past messages and copies the full text', () => {
    expect(js).toMatch(/class: 'msg-copy'/)
    expect(js).toMatch(/copyText\(/)
  })

  it('shows the copy button on hover, on keyboard focus, and always on touch screens', () => {
    expect(css).toMatch(/\.msg:hover \.msg-copy/)
    expect(css).toMatch(/\.msg-copy:focus-visible/)
    expect(css).toMatch(/@media \(hover: none\)[^}]*\{[^}]*\.msg-copy/s)
  })
})

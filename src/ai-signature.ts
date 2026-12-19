/**
 * AI assistant signature (card #314). When on, every message the assistant sends to a third party
 * ends with "Sent by <owner name>'s AI assistant." AFTER the signature block. Default OFF. A
 * per-account override (keyed by the mailbox address, or "slack") beats the switch either way.
 * Messages addressed only to the owner never get it. Exactly once: a body that already carries the
 * line is left alone. The switch lives in app_state, so it survives restarts.
 *
 * Drafts carry the line too (a draft is what gets sent, and the owner sees exactly that).
 */
import { dbIsOpen, getAppState, setAppState } from './db.js'
import { identity } from './identity.js'

const K_ENABLED = 'aisig.enabled'
const K_ACCOUNTS = 'aisig.accounts'

export interface AiSignatureState {
  enabled: boolean
  /** account key (lowercase address, or "slack") -> forced on or off. Missing follows the switch. */
  accounts: Record<string, boolean>
}

export function aiSignatureLine(owner: string = identity().owner): string {
  return `Sent by ${owner}'s AI assistant.`
}

export function getAiSignature(): AiSignatureState {
  if (!dbIsOpen()) return { enabled: false, accounts: {} }
  let accounts: Record<string, boolean> = {}
  try {
    const raw = JSON.parse(getAppState(K_ACCOUNTS) ?? '{}') as Record<string, unknown>
    for (const [k, v] of Object.entries(raw)) if (typeof v === 'boolean') accounts[k] = v
  } catch {
    accounts = {}
  }
  return { enabled: getAppState(K_ENABLED) === '1', accounts }
}

/** `account: { id, value }` with value null clears that account's override. */
export function setAiSignature(change: { enabled?: boolean; account?: { id: string; value: boolean | null } }): AiSignatureState {
  if (change.enabled !== undefined) setAppState(K_ENABLED, change.enabled ? '1' : '0')
  if (change.account) {
    const id = change.account.id.trim().toLowerCase()
    if (!id) throw new Error('account id required')
    const cur = getAiSignature().accounts
    if (change.account.value === null) delete cur[id]
    else cur[id] = change.account.value
    setAppState(K_ACCOUNTS, JSON.stringify(cur))
  }
  return getAiSignature()
}

const bare = (s: string): string => (/<([^<>]+)>/.exec(s)?.[1] ?? s).trim().toLowerCase()

/** True when there is at least one recipient and every one is one of the owner's own addresses. */
export function isOwnerOnly(recipients: string[], ownerAddresses: string[]): boolean {
  const list = recipients.map(bare).filter(Boolean)
  if (!list.length) return false
  const own = new Set(ownerAddresses.map(bare))
  return list.every((r) => own.has(r))
}

/** Should this send carry the line? `account` is the sending account key when there is one. */
export function aiSignatureApplies(account: string | undefined, recipients: string[], ownerAddresses: string[] = []): boolean {
  const s = getAiSignature()
  const key = account?.toLowerCase()
  const on = key !== undefined && Object.hasOwn(s.accounts, key) ? s.accounts[key]! : s.enabled
  return on && !isOwnerOnly(recipients, [...ownerAddresses, ...(account ? [account] : [])])
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const APOS = "(?:'|\\u2019|&#0*39;|&#x0*27;|&apos;|&rsquo;|&#0*8217;|&#x0*2019;)"

// What may follow the line and still leave it last: whitespace, &nbsp;, line breaks, closing or empty
// tags (Outlook's <o:p></o:p>, table and font closers) and HTML comments. Stripped one item at a time
// from the end of a bounded tail, with no regex over the whole body (mail text is untrusted).
const TAIL = 4096
const STRIP_TAG = /^(?:<\/(?!blockquote\b)[a-z][\w:-]*\s*>|<br\s*\/?>|<o:p>|<(?:p|div|span)(?:\s[^<>]*)?>)$/i
function stripTrailer(body: string): string {
  let s = body.length > TAIL ? body.slice(-TAIL) : body
  for (let n = 0; n < 1000; n++) {
    s = s.trimEnd()
    if (s.endsWith('&nbsp;')) { s = s.slice(0, -6); continue }
    if (s.endsWith('&#160;')) { s = s.slice(0, -6); continue }
    if (s.endsWith('-->')) {
      const k = s.lastIndexOf('<!--')
      if (k === -1) break
      s = s.slice(0, k)
      continue
    }
    if (!s.endsWith('>')) break
    const k = s.lastIndexOf('<')
    if (k === -1 || !STRIP_TAG.test(s.slice(k))) break
    s = s.slice(0, k)
  }
  return s
}

// The owner's name as written in plain text or HTML-escaped (an HTML body carries D&#39;Arcy, Smith &amp; Co).
const ownerPattern = (owner: string): string =>
  escapeRe(owner).replace(/&/g, '(?:&|&amp;)').replace(/</g, '(?:<|&lt;)').replace(/>/g, '(?:>|&gt;)').replace(/'/g, APOS)

export function hasAiSignature(body: string, owner: string = identity().owner): boolean {
  // The line must end the body and start a line or follow a tag, so a quoted earlier message
  // ("> Sent by ...") cannot stand in for the line on the new text.
  const present = new RegExp(`(?:^|\\n|[^\\s>]>)[ \\t]*(?:&nbsp;)*Sent by ${ownerPattern(owner)}${APOS}s AI assistant\\.$`, 'i')
  return present.test(stripTrailer(body))
}

/** Add the line after everything else in the body, once. `html` for an HTML body. */
export function appendAiSignature(body: string, opts: { html?: boolean; owner?: string } = {}): string {
  const owner = opts.owner ?? identity().owner
  if (hasAiSignature(body, owner)) return body
  const line = aiSignatureLine(owner)
  if (opts.html) {
    const esc = line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&#39;')
    const p = `<p>${esc}</p>`
    const i = body.search(/<\/body\s*>/i)
    return i === -1 ? body + p : body.slice(0, i) + p + body.slice(i)
  }
  return body.replace(/\s+$/, '') + '\n\n' + line + '\n'
}

/** The one call send paths use: returns the body to send (or draft). */
export function withAiSignature(
  body: string,
  ctx: { account?: string; recipients: string[]; html?: boolean; ownerAddresses?: string[] },
): string {
  return aiSignatureApplies(ctx.account, ctx.recipients, ctx.ownerAddresses) ? appendAiSignature(body, { html: ctx.html }) : body
}

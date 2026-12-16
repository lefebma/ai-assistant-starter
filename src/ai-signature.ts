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
const APOS = "(?:'|\\u2019|&#0*39;|&#x0*27;|&apos;|&rsquo;)"

export function hasAiSignature(body: string, owner: string = identity().owner): boolean {
  // Present only as the tail of the body (closing tags and whitespace after it are fine), so a quoted
  // earlier message that carries the line cannot hide the need for one on the new text.
  return new RegExp(`Sent by ${escapeRe(owner)}${APOS}s AI assistant\\.\\s*(?:</(?:p|div|span|body|html)>\\s*)*$`, 'i').test(body)
}

/** Add the line after everything else in the body, once. `html` for an HTML body. */
export function appendAiSignature(body: string, opts: { html?: boolean; owner?: string } = {}): string {
  const owner = opts.owner ?? identity().owner
  if (hasAiSignature(body, owner)) return body
  const line = aiSignatureLine(owner)
  if (opts.html) {
    const esc = line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace("'", '&#39;')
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

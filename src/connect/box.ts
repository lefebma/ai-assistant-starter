/**
 * Box side of the sign-in relay: the /connect command and hand-off acceptance.
 *
 * The box issues a random nonce per /connect, remembers it for 10 minutes and
 * puts it in the link. The relay carries it through the provider sign-in and
 * returns it with the tokens. A hand-off is accepted only if (a) its body is
 * signed with this box's hand-off key, (b) the nonce is one this box issued and
 * has not yet spent, and (c) it names the provider that nonce was issued for.
 * The nonce is spent the moment it is looked up, so a replay always fails.
 * The box holds no OAuth client secret. Tokens go to the vault and never into
 * a reply, a log line or the model.
 *
 * Outlook tokens go into the Microsoft token store (src/ms/store.ts), one
 * entry per mailbox, the same place a device-code sign-in puts them. So the
 * Outlook tools, ms-auth status and the web Connections page all see the new
 * mailbox, and the box refreshes it with the public client id alone. Gmail
 * tokens go to CONNECT_GMAIL, one entry per account (card #271), which the
 * relay renews and GmailTokenKeeper (gmail-token.ts) hands to gog. Drive
 * tokens (card #284) go to CONNECT_DRIVE, kept by DriveTokenKeeper, and never
 * leave the vault except for one files-panel call.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { dropGmailEntry, readGmailEntries, saveGmailEntry } from './gmail-token.js'
import { dropDriveEntry, readDriveEntries, saveDriveEntry } from './drive-token.js'
import { logger } from '../logger.js'
import { registerRotatingSecret } from '../log-redact.js'
import { accountSecretName as imapAccountName, passwordSecretName as imapPasswordName } from '../imap/store.js'

export interface ConnectTokenVault {
  get(name: string): string | undefined
  set(name: string, value: string): void
  delete(name: string): boolean
}

/** The Microsoft token store, as src/ms/store.ts exposes it. expiresAt is epoch seconds. */
export interface MsTokenStore {
  save(account: string, tokens: { accessToken: string; refreshToken: string; expiresAt: number }): void
  load(account: string): { accessToken: string; refreshToken: string } | null
  clear(account: string): boolean
  /** Account labels as stored (slugged), not the original addresses. */
  list(): string[]
}

/** Revokes a refresh token at the provider. Throws if the provider did not confirm. */
export type Revoker = (tokens: { accessToken: string; refreshToken: string }) => Promise<void>

/**
 * Microsoft has no call that ends one app's grant for a personal account, and
 * revokeSignInSessions needs a permission Havn does not ask for (and signs the
 * person out of everything). So removing Outlook deletes here and says where
 * to withdraw the access itself.
 */
export const OUTLOOK_WITHDRAW =
  'Microsoft does not let me cancel the sign-in itself, so also remove Havn in your Microsoft account: ' +
  'personal accounts at https://account.live.com/consent/Manage, work accounts at https://myapps.microsoft.com (Havn, then Revoke permissions).'

export interface ConnectOpts {
  relayUrl: string
  boxId: string
  handoffKey: string
  vault: ConnectTokenVault
  msTokens: MsTokenStore
  /** Gmail is revoked through the relay. Outlook has none (see OUTLOOK_WITHDRAW). */
  revokers: Partial<Record<string, Revoker>>
  now?: () => number
  ttlMs?: number
  /** Called after a provider is connected or removed. */
  onChange?: (provider: string) => void | Promise<void>
  /** Called with the account after a sign-in is stored. A failure here does not undo the sign-in. */
  onConnected?: (provider: string, account: string) => void | Promise<void>
  /** Called with the account after it is gone from this box. */
  onDisconnected?: (provider: string, account: string) => void | Promise<void>
}

export interface HandoffResult {
  status: 200 | 400 | 401 | 403
  chatId?: string
  message?: string
}

interface Pending {
  provider: string
  chatId: string
  expiresAt: number
}

const PROVIDERS = ['gmail', 'outlook', 'drive'] as const
const APP_PASSWORD = ['yahoo', 'icloud']

const USAGE = [
  'Connect your mail and calendar:',
  '/connect gmail - sign in with Google (again for each Gmail account)',
  '/connect outlook - sign in with Microsoft',
  '/connect drive - see your Google Drive in the files panel (read only)',
  '/connect yahoo - uses an app password via /secret',
  '/connect list - what is connected',
  '/connect remove gmail <account> - revoke at the provider and delete here',
  '/connect remove outlook <account> - delete one Outlook mailbox here',
  '/connect remove drive <account> - forget Drive on this box',
].join('\n')

export class ConnectFlow {
  private readonly pending = new Map<string, Pending>()
  private readonly now: () => number
  private readonly ttl: number

  constructor(private readonly o: ConnectOpts) {
    this.now = o.now ?? Date.now
    this.ttl = o.ttlMs ?? 10 * 60_000
    if (o.handoffKey.length < 32) throw new Error('hand-off key must be at least 32 characters')
  }

  /** Sync half: everything except remove. */
  handleCommand(chatId: string, text: string): { reply: string } {
    const [, sub, arg] = text.trim().split(/\s+/)
    if (sub === 'remove') return { reply: 'Use handleCommandAsync for remove.' }
    if (sub === 'list') {
      const on: string[] = []
      for (const e of readGmailEntries(this.o.vault).values()) on.push(`gmail: ${e.account}${e.revoked ? ' (needs /connect gmail again)' : ''}`)
      for (const e of readDriveEntries(this.o.vault).values()) on.push(`drive: ${e.account}${e.revoked ? ' (needs /connect drive again)' : ''}`)
      for (const a of this.o.msTokens.list()) on.push(`outlook: ${a}`)
      return { reply: on.length ? on.join('\n') : 'Nothing connected yet.' }
    }
    if (sub && APP_PASSWORD.includes(sub)) {
      return { reply: `${sub[0].toUpperCase()}${sub.slice(1)} uses an app password, not a sign-in. Run /secret set ${sub.toUpperCase()}_APP_PASSWORD and paste it when I ask.` }
    }
    if (!sub || !(PROVIDERS as readonly string[]).includes(sub)) return { reply: USAGE }
    void arg
    const link = this.startLink(chatId, sub as (typeof PROVIDERS)[number])
    return { reply: `Open this link on any device, sign in and allow access. It works once and expires in 10 minutes.\n${link}` }
  }

  /** A one-time relay URL for this chat and provider. Replaces any earlier link the chat had for it. */
  startLink(chatId: string, provider: (typeof PROVIDERS)[number]): string {
    this.sweep()
    for (const [n, p] of this.pending) if (p.chatId === chatId && p.provider === provider) this.pending.delete(n)
    const nonce = randomBytes(24).toString('base64url')
    this.pending.set(nonce, { provider, chatId, expiresAt: this.now() + this.ttl })
    const link = new URL('/start', this.o.relayUrl)
    link.searchParams.set('provider', provider)
    link.searchParams.set('box', this.o.boxId)
    link.searchParams.set('nonce', nonce)
    return link.toString()
  }

  async handleCommandAsync(chatId: string, text: string): Promise<{ reply: string }> {
    const parts = text.trim().split(/\s+/)
    if (parts[1] !== 'remove') return this.handleCommand(chatId, text)
    const provider = parts[2]
    const localOnly = parts.includes('--local-only')
    const rest = parts.slice(3).filter((x) => x !== '--local-only')
    if (provider === 'gmail') {
      const entries = readGmailEntries(this.o.vault)
      const accounts = [...entries.values()].map((e) => e.account)
      const asked = rest[0]
      const e = asked ? entries.get(asked.trim().toLowerCase()) : entries.size === 1 ? [...entries.values()][0] : undefined
      if (!e) {
        if (asked && accounts.length) return { reply: `Nothing connected for gmail ${asked}. Connected: ${accounts.join(', ')}` }
        return { reply: accounts.length ? `Which account? /connect remove gmail <${accounts.join('|')}>` : 'Nothing connected for gmail.' }
      }
      const out = await this.remove('gmail', `gmail ${e.account}`, e, localOnly, () => dropGmailEntry(this.o.vault, e.account, e.refreshToken))
      // Gmail and Drive share one Google grant: a revocation that went through
      // ended Drive for this address too, so forget it in the same step.
      let reply = out.reply
      if (out.revoked && dropDriveEntry(this.o.vault, e.account)) {
        reply += ' This also disconnected Google Drive for that account.'
        await this.o.onChange?.('drive')
      }
      if (!readGmailEntries(this.o.vault).has(e.account.toLowerCase())) {
        await this.o.onChange?.('gmail')
        await this.after(() => this.o.onDisconnected?.('gmail', e.account))
      }
      return { reply }
    }
    if (provider === 'drive') {
      const entries = readDriveEntries(this.o.vault)
      const accounts = [...entries.values()].map((e) => e.account)
      const asked = rest[0]
      const e = asked ? entries.get(asked.trim().toLowerCase()) : entries.size === 1 ? [...entries.values()][0] : undefined
      if (!e) {
        if (asked && accounts.length) return { reply: `Nothing connected for drive ${asked}. Connected: ${accounts.join(', ')}` }
        return { reply: accounts.length ? `Which account? /connect remove drive <${accounts.join('|')}>` : 'Nothing connected for drive.' }
      }
      // Local only, always: Google ends the whole grant on a revoke, which
      // would take this account's Gmail with it.
      dropDriveEntry(this.o.vault, e.account)
      await this.o.onChange?.('drive')
      return { reply: `Removed Google Drive for ${e.account} from this box. To withdraw the permission at Google, remove Havn under myaccount.google.com/connections; that also disconnects its Gmail.` }
    }
    if (provider === 'outlook') {
      const accounts = this.o.msTokens.list()
      const asked = rest[0]
      const account = asked ?? (accounts.length === 1 ? accounts[0] : undefined)
      if (!account) {
        return { reply: accounts.length ? `Which mailbox? /connect remove outlook <${accounts.join('|')}>` : 'Nothing connected for outlook.' }
      }
      const t = this.o.msTokens.load(account)
      if (!t) return { reply: `Nothing connected for outlook ${account}.` }
      this.o.msTokens.clear(account)
      await this.o.onChange?.('outlook')
      await this.after(() => this.o.onDisconnected?.('outlook', account))
      return { reply: `Removed outlook ${account} from this box. ${OUTLOOK_WITHDRAW}` }
    }
    return { reply: 'Usage: /connect remove gmail <account>, /connect remove outlook <account>, or /connect remove drive <account>' }
  }

  private async remove(
    provider: string, label: string, t: { refreshToken?: string; accessToken?: string }, localOnly: boolean, drop: () => boolean,
  ): Promise<{ reply: string; revoked?: boolean }> {
    const refresh = t.refreshToken ?? ''
    if (localOnly || !refresh) {
      drop()
      return { reply: `Removed ${label} from this box. The token was not revoked at the provider; remove access in your account security settings.` }
    }
    const revoker = this.o.revokers[provider]
    if (!revoker) {
      drop()
      return { reply: `Removed ${label} from this box. The token was not revoked at the provider; remove access in your account security settings.` }
    }
    try {
      await revoker({ accessToken: t.accessToken ?? '', refreshToken: refresh })
    } catch {
      return { reply: `Could not revoke ${label} at the provider, so I kept it here. Try again, or run /connect remove ${label} --local-only to delete it locally only.` }
    }
    if (!drop()) return { reply: `Revoked the earlier ${label} sign-in at the provider. A newer sign-in for it arrived meanwhile and stays connected.`, revoked: true }
    return { reply: `Removed ${label}: revoked at the provider and deleted from this box.`, revoked: true }
  }

  async acceptHandoff(rawBody: string, signature: string): Promise<HandoffResult> {
    const want = createHmac('sha256', this.o.handoffKey).update(rawBody).digest()
    const got = /^[0-9a-f]{64}$/.test(signature) ? Buffer.from(signature, 'hex') : Buffer.alloc(0)
    if (got.length !== want.length || !timingSafeEqual(got, want)) return { status: 401 }
    let b: Record<string, unknown>
    try {
      b = JSON.parse(rawBody)
    } catch {
      return { status: 400 }
    }
    const { nonce, provider, account, accessToken, refreshToken, expiresAt, ts } = b
    if (typeof nonce !== 'string' || typeof provider !== 'string' || typeof account !== 'string' || typeof accessToken !== 'string' ||
        typeof refreshToken !== 'string' || typeof expiresAt !== 'number' || typeof ts !== 'number') return { status: 400 }
    // Spend the nonce first: whatever happens next, it cannot be used again.
    const p = this.pending.get(nonce)
    this.pending.delete(nonce)
    const now = this.now()
    if (!p || p.expiresAt < now || p.provider !== provider || Math.abs(now - ts) > this.ttl) return { status: 403 }
    registerRotatingSecret(`${provider}:${account}:access`, accessToken)
    registerRotatingSecret(`${provider}:${account}:refresh`, refreshToken)
    if (provider === 'drive') {
      saveDriveEntry(this.o.vault, { account, accessToken, refreshToken, expiresAt })
    } else if (provider === 'outlook') {
      // The relay stamps milliseconds; the Microsoft store keeps seconds.
      this.o.msTokens.save(account, { accessToken, refreshToken, expiresAt: Math.floor(expiresAt / 1000) })
    } else {
      saveGmailEntry(this.o.vault, { account, accessToken, refreshToken, expiresAt })
    }
    // One address, one connection: a Google sign-in replaces a mail-only
    // app-password connection to the same Gmail (card #204).
    const replaced = provider === 'gmail' && this.o.vault.delete(imapAccountName(account))
    if (replaced) {
      try {
        this.o.vault.delete(imapPasswordName(account))
      } catch {
        // An address too long for a password name never had one stored.
      }
    }
    await this.o.onChange?.(provider)
    const ready = await this.after(() => this.o.onConnected?.(provider, account))
    const message = provider === 'drive'
      ? `Connected ${account}. Google Drive is now in the files panel, read only.`
      : (ready
          ? `Connected ${account}, mail and calendar working.`
          : `Connected ${account}, but I could not finish setting it up, so I cannot use its mail and calendar yet. Please tell whoever set up this assistant.`) +
        (replaced ? ` This replaces its app-password connection; you can delete that app password at myaccount.google.com/apppasswords.` : '')
    return { status: 200, chatId: p.chatId, message }
  }

  /** Runs a follow-up step that must not undo what came before it. False if it failed. */
  private async after(step: () => void | Promise<void>): Promise<boolean> {
    try {
      await step()
      return true
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : 'error' }, 'connect: the step after a sign-in or removal failed')
      return false
    }
  }

  private sweep(): void {
    const now = this.now()
    for (const [n, p] of this.pending) if (p.expiresAt < now) this.pending.delete(n)
  }
}

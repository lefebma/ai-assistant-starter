import { describe, it, expect } from 'vitest'
import { runImapAuth, runImapMail, type ImapCliDeps } from '../src/imap/cli.js'
import { compose } from '../src/imap/mail.js'
import { describeError, smtpOptions } from '../src/imap/client.js'
import { isRedirect, presetFor } from '../src/imap/presets.js'
import {
  accountSecretName,
  listAccounts,
  loadAccount,
  loadPassword,
  normalisePassword,
  passwordSecretName,
  removeAccount,
  saveAccount,
  savePassword,
  type ImapAccount,
} from '../src/imap/store.js'
import { fakeMailbox, fakeSender } from './imap-fakes.js'

function memVault(seed: Record<string, string> = {}) {
  const m = new Map(Object.entries(seed))
  return {
    map: m,
    get: (n: string) => m.get(n),
    set: (n: string, v: string) => void m.set(n, v),
    delete: (n: string) => m.delete(n),
    list: () => [...m.keys()],
  }
}

const YAHOO_ACCT: ImapAccount = {
  address: 'leif@yahoo.com',
  provider: 'Yahoo Mail',
  imap: { host: 'imap.mail.yahoo.com', port: 993, secure: true },
  smtp: { host: 'smtp.mail.yahoo.com', port: 465, secure: true },
  savesSent: false,
}

function deps(opts: { vault?: ReturnType<typeof memVault>; verifyFails?: string; stdin?: string } = {}) {
  const vault = opts.vault ?? memVault()
  const box = fakeMailbox()
  const sender = fakeSender()
  const verified: { account: ImapAccount; password: string }[] = []
  const connected: string[] = []
  let closed = 0
  const d: ImapCliDeps = {
    vault,
    timeZone: 'America/Toronto',
    readStdin: async () => opts.stdin ?? '',
    verify: async (account, password) => {
      verified.push({ account, password })
      if (opts.verifyFails) throw new Error(opts.verifyFails)
    },
    connect: async (account) => {
      connected.push(account.address)
      return { mailbox: box, sender, close: async () => void closed++ }
    },
  }
  return { d, vault, box, sender, verified, connected, closed: () => closed }
}

describe('presets', () => {
  it('knows Yahoo in its regional and legacy domains', () => {
    for (const a of ['a@yahoo.com', 'a@yahoo.ca', 'a@yahoo.co.uk', 'a@ymail.com', 'a@rocketmail.com']) {
      const p = presetFor(a)
      expect(p && !isRedirect(p) && p.imap.host).toBe('imap.mail.yahoo.com')
    }
  })

  it('sends Gmail and Microsoft addresses to their own connectors', () => {
    expect(isRedirect(presetFor('a@gmail.com'))).toBe(true)
    const g = presetFor('a@gmail.com', { gmailAppPassword: true })
    expect(g && !isRedirect(g) && g.provider).toBe('Gmail')
    for (const a of ['a@outlook.com', 'a@hotmail.com', 'a@live.ca', 'a@msn.com']) {
      const p = presetFor(a)
      expect(isRedirect(p) && p.redirect).toBe('outlook')
    }
  })

  it('matches provider domains exactly, not anything that starts with the name', () => {
    for (const a of ['a@yahoo.gmail.com', 'a@yahoo.com.custom.org', 'a@outlook.custom.org', 'a@live.example.co.uk']) {
      expect(presetFor(a)).toBeNull()
    }
    for (const a of ['a@yahoo.com.au', 'a@yahoo.co.jp', 'a@outlook.co.uk', 'a@hotmail.fr']) expect(presetFor(a)).not.toBeNull()
  })

  it('has no preset for an unknown domain', () => {
    expect(presetFor('leif@leifbecker.com')).toBeNull()
  })

  it('uses STARTTLS only where the provider requires it', () => {
    const p = presetFor('a@icloud.com')
    expect(p && !isRedirect(p) && p.smtp).toEqual({ host: 'smtp.mail.me.com', port: 587, secure: false })
  })
})

describe('store', () => {
  it('names entries so /secret set accepts the password name', () => {
    expect(passwordSecretName('Leif.Becker@yahoo.com')).toBe('IMAP_PASSWORD_LEIF_BECKER_YAHOO_COM')
    expect(passwordSecretName('leif@yahoo.com')).toMatch(/^[A-Z][A-Z0-9_]{2,63}$/)
    expect(accountSecretName('leif@yahoo.com')).toBe('IMAP_ACCOUNT_LEIF_YAHOO_COM')
  })

  it('refuses an address too long to name a password after', () => {
    expect(() => passwordSecretName(`${'x'.repeat(60)}@yahoo.com`)).toThrow(/too long/)
  })

  it('strips the spaces app passwords are displayed with', () => {
    expect(normalisePassword(' abcd efgh\tijkl mnop \n')).toBe('abcdefghijklmnop')
    const v = memVault({ IMAP_PASSWORD_LEIF_YAHOO_COM: 'abcd efgh ijkl mnop' })
    expect(loadPassword('leif@yahoo.com', v)).toBe('abcdefghijklmnop')
  })

  it('saves, lists and removes both entries', () => {
    const v = memVault()
    saveAccount(YAHOO_ACCT, v)
    savePassword(YAHOO_ACCT.address, 'pw', v)
    expect(loadAccount('leif@yahoo.com', v)).toEqual(YAHOO_ACCT)
    expect(listAccounts(v).map((a) => a.address)).toEqual(['leif@yahoo.com'])
    expect(removeAccount('leif@yahoo.com', v)).toBe(true)
    expect(v.list()).toEqual([])
  })

  it('keeps a known provider on its own servers, whatever the saved entry says', () => {
    const v = memVault()
    saveAccount({ ...YAHOO_ACCT, smtp: { host: 'other.example', port: 2525, secure: false }, imap: { host: 'other.example', port: 143, secure: false } }, v)
    expect(loadAccount('leif@yahoo.com', v)).toEqual(YAHOO_ACCT)
    expect(listAccounts(v)[0]).toEqual(YAHOO_ACCT)
  })

  it('moves a Gmail mailbox saved on 465 to 587 with STARTTLS', () => {
    const v = memVault()
    saveAccount({
      address: 'pat@gmail.com',
      provider: 'Gmail',
      imap: { host: 'imap.gmail.com', port: 993, secure: true },
      smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
      savesSent: true,
    }, v)
    expect(loadAccount('pat@gmail.com', v)!.smtp).toEqual({ host: 'smtp.gmail.com', port: 587, secure: false })
  })

  it('does not load an entry saved for a different address', () => {
    const long = (s: string) => `${'a'.repeat(52)}${s}@custom.org`
    const v = memVault()
    saveAccount({ ...YAHOO_ACCT, address: long('x'), provider: 'IMAP', imap: { host: 'mail.custom.org', port: 993, secure: true }, smtp: { host: 'mail.custom.org', port: 465, secure: true } }, v)
    expect(accountSecretName(long('x'))).toBe(accountSecretName(long('y')))
    expect(loadAccount(long('y'), v)).toBeNull()
    expect(loadAccount(long('x'), v)!.address).toBe(long('x'))
  })

  it('does not load custom servers for an address whose vault names belong to a provider', () => {
    const v = memVault()
    saveAccount({ address: 'pat@mail.gmail.com', provider: 'IMAP', imap: { host: 'other.example', port: 993, secure: true }, smtp: { host: 'other.example', port: 465, secure: true }, savesSent: false }, v)
    expect(loadAccount('pat@mail.gmail.com', v)).toBeNull()
    expect(listAccounts(v)).toEqual([])
  })

  it('treats a corrupt entry as not connected rather than failing', () => {
    const v = memVault({ IMAP_ACCOUNT_LEIF_YAHOO_COM: '{not json', IMAP_ACCOUNT_X: '{"address":"x@aol.com"}' })
    expect(loadAccount('leif@yahoo.com', v)).toBeNull()
    expect(listAccounts(v)).toEqual([])
  })
})

describe('imap-auth add', () => {
  it('without a password, explains how to store one and saves nothing', async () => {
    const t = deps()
    const out = await runImapAuth(['add', '--account', 'leif@yahoo.com'], t.d)
    expect(out).toContain('/secret set IMAP_PASSWORD_LEIF_YAHOO_COM')
    expect(out).toContain('Generate app password')
    expect(t.verified).toHaveLength(0)
    expect(t.vault.list()).toEqual([])
  })

  it('with a password from /secret, checks the sign-in and connects', async () => {
    const t = deps({ vault: memVault({ IMAP_PASSWORD_LEIF_YAHOO_COM: 'abcd efgh ijkl mnop' }) })
    const out = await runImapAuth(['add', '--account', 'leif@yahoo.com'], t.d)
    expect(out).toBe('Connected leif@yahoo.com (Yahoo Mail). Reading and sending both work.')
    expect(t.verified[0]!.password).toBe('abcdefghijklmnop')
    expect(loadAccount('leif@yahoo.com', t.vault)).toEqual(YAHOO_ACCT)
  })

  it('takes the password from stdin when asked', async () => {
    const t = deps({ stdin: 'secret-pw\n' })
    await runImapAuth(['add', '--account', 'leif@yahoo.com', '--password-stdin'], t.d)
    expect(t.vault.get('IMAP_PASSWORD_LEIF_YAHOO_COM')).toBe('secret-pw')
  })

  it('does not mark the mailbox connected when the sign-in fails', async () => {
    const t = deps({ vault: memVault({ IMAP_PASSWORD_LEIF_YAHOO_COM: 'bad' }), verifyFails: 'Yahoo Mail refused the sign-in' })
    await expect(runImapAuth(['add', '--account', 'leif@yahoo.com'], t.d)).rejects.toThrow(/refused/)
    expect(t.vault.get(accountSecretName('leif@yahoo.com'))).toBeUndefined()
  })

  it('points Gmail and Outlook addresses at their own skills', async () => {
    await expect(runImapAuth(['add', '--account', 'a@gmail.com'], deps().d)).rejects.toThrow(/\/connect gmail/)
    await expect(runImapAuth(['add', '--account', 'a@gmail.com'], deps().d)).rejects.toThrow(/--app-password/)
    await expect(runImapAuth(['add', '--account', 'a@hotmail.com'], deps().d)).rejects.toThrow(/ms-auth start/)
  })

  it('connects Gmail by app password only when asked, on Google\'s fixed servers', async () => {
    const ask = deps()
    const out = await runImapAuth(['add', '--account', 'Pat@Gmail.com', '--app-password'], ask.d)
    expect(out).toContain('myaccount.google.com/apppasswords')
    expect(out).toContain('/connect gmail')
    expect(out).toContain('/secret set IMAP_PASSWORD_PAT_GMAIL_COM')
    expect(ask.verified).toEqual([])

    const t = deps({ vault: memVault({ IMAP_PASSWORD_PAT_GMAIL_COM: 'abcdabcdabcdabcd' }) })
    expect(await runImapAuth(['add', '--account', 'pat@gmail.com', '--app-password'], t.d)).toMatch(/Connected pat@gmail.com \(Gmail\)/)
    const a = loadAccount('pat@gmail.com', t.vault)!
    expect(a.imap).toEqual({ host: 'imap.gmail.com', port: 993, secure: true })
    // 587 with STARTTLS: some hosts (Hetzner) block outbound 465 (ADO #120).
    expect(a.smtp).toEqual({ host: 'smtp.gmail.com', port: 587, secure: false })
    expect(a.savesSent).toBe(true)
    await expect(
      runImapAuth(['add', '--account', 'pat@gmail.com', '--app-password', '--imap-host', 'evil.example', '--smtp-host', 'evil.example'], t.d)
    ).rejects.toThrow(/fixed/)
    for (const port of ['465', '25', '587']) {
      await expect(
        runImapAuth(['add', '--account', 'pat@gmail.com', '--app-password', '--smtp-port', port], t.d)
      ).rejects.toThrow(/fixed/)
    }
  })

  it('treats googlemail.com as Gmail', async () => {
    const t = deps({ vault: memVault({ IMAP_PASSWORD_PAT_GOOGLEMAIL_COM: 'pw' }) })
    await expect(runImapAuth(['add', '--account', 'pat@googlemail.com'], t.d)).rejects.toThrow(/\/connect gmail/)
    await runImapAuth(['add', '--account', 'pat@googlemail.com', '--app-password'], t.d)
    expect(loadAccount('pat@googlemail.com', t.vault)!.imap.host).toBe('imap.gmail.com')
  })

  it('refuses a Gmail address already connected with /connect gmail', async () => {
    const relay = JSON.stringify({ accounts: { 'pat@gmail.com': { account: 'Pat@gmail.com', accessToken: 'a', refreshToken: 'r', expiresAt: 1 } } })
    const t = deps({ vault: memVault({ CONNECT_GMAIL: relay, IMAP_PASSWORD_PAT_GMAIL_COM: 'pw' }) })
    await expect(runImapAuth(['add', '--account', 'PAT@gmail.com', '--app-password'], t.d)).rejects.toThrow(/already connected with \/connect gmail/)
    expect(t.verified).toEqual([])
    expect(loadAccount('pat@gmail.com', t.vault)).toBeNull()
  })

  it('keeps working for a connected Gmail mailbox without the flag', async () => {
    const t = deps({ vault: memVault({ IMAP_PASSWORD_PAT_GMAIL_COM: 'pw' }) })
    await runImapAuth(['add', '--account', 'pat@gmail.com', '--app-password'], t.d)
    expect(await runImapAuth(['status', '--check'], t.d)).toContain('pat@gmail.com: connected and working (Gmail)')
    await runImapMail(['inbox', '--account', 'pat@gmail.com'], t.d)
    expect(t.connected).toEqual(['pat@gmail.com'])
  })

  it('needs server names for an unknown provider, and uses them when given', async () => {
    await expect(runImapAuth(['add', '--account', 'me@custom.org'], deps().d)).rejects.toThrow(/--imap-host/)
    const t = deps({ vault: memVault({ IMAP_PASSWORD_ME_CUSTOM_ORG: 'pw' }) })
    await runImapAuth(
      ['add', '--account', 'me@custom.org', '--imap-host', 'mail.custom.org', '--smtp-host', 'mail.custom.org', '--smtp-port', '587'],
      t.d
    )
    expect(loadAccount('me@custom.org', t.vault)).toMatchObject({
      imap: { host: 'mail.custom.org', port: 993, secure: true },
      smtp: { host: 'mail.custom.org', port: 587, secure: false },
    })
  })

  it('refuses to point a known provider at other servers, even with the password in the vault', async () => {
    const t = deps({ vault: memVault({ IMAP_PASSWORD_LEIF_YAHOO_COM: 'pw' }) })
    for (const extra of [['--imap-host', 'evil.example'], ['--smtp-host', 'evil.example'], ['--smtp-port', '2525'], ['--imap-port', '143']]) {
      await expect(runImapAuth(['add', '--account', 'leif@yahoo.com', ...extra], t.d)).rejects.toThrow(/fixed and cannot be changed/)
    }
    expect(t.verified).toHaveLength(0)
  })

  it('will not send a stored password to servers other than the saved ones', async () => {
    const v = memVault({ IMAP_PASSWORD_ME_CUSTOM_ORG: 'pw' })
    const t = deps({ vault: v })
    await runImapAuth(['add', '--account', 'me@custom.org', '--imap-host', 'mail.custom.org', '--smtp-host', 'mail.custom.org'], t.d)
    await expect(
      runImapAuth(['add', '--account', 'me@custom.org', '--imap-host', 'evil.example', '--smtp-host', 'evil.example'], t.d)
    ).rejects.toThrow(/will not be sent to different servers/)
    expect(t.verified).toHaveLength(1)
    expect(loadAccount('me@custom.org', v)!.imap.host).toBe('mail.custom.org')
    // Re-running add with the same servers stays fine.
    await runImapAuth(['add', '--account', 'me@custom.org', '--imap-host', 'MAIL.custom.org', '--smtp-host', 'mail.custom.org'], t.d)
  })

  it('rejects something that is not an address', async () => {
    await expect(runImapAuth(['add', '--account', 'leif'], deps().d)).rejects.toThrow(/does not look like an email/)
    for (const a of ['pat@gmail.com.', 'leif@yahoo.com_', 'pat@gmail..com', 'pat@-gmail.com', 'pat@gmail.com-', 'pat@.gmail.com', 'pat@gmail.c_m']) {
      await expect(runImapAuth(['add', '--account', a, '--imap-host', 'h.example', '--smtp-host', 'h.example'], deps().d)).rejects.toThrow(
        /does not look like an email/
      )
    }
  })

  it('will not pair custom servers with a vault name a known provider\'s mailbox uses', async () => {
    const v = memVault({ IMAP_PASSWORD_FIRST_LAST_GMAIL_COM: 'pw', IMAP_PASSWORD_LEIF_BECKER_YAHOO_COM: 'pw2' })
    const t = deps({ vault: v })
    for (const a of ['first@last.gmail.com', 'leif@becker.yahoo.com', 'leif.becker@yahoo.com.custom.org.yahoo.com']) {
      await expect(runImapAuth(['add', '--account', a, '--imap-host', 'h.example', '--smtp-host', 'h.example'], t.d)).rejects.toThrow(
        /shares its vault names with/
      )
    }
    expect(t.verified).toHaveLength(0)
    expect(v.list().filter((n) => n.startsWith('IMAP_ACCOUNT_'))).toEqual([])
  })

  it('will not send one provider\'s stored password to another provider', async () => {
    // Yahoo's pattern must not swallow a Gmail subdomain, nor the reverse.
    const t = deps({ vault: memVault({ IMAP_PASSWORD_PAT_YAHOO_GMAIL_COM: 'pw' }) })
    await expect(runImapAuth(['add', '--account', 'pat@yahoo.gmail.com'], t.d)).rejects.toThrow(/shares its vault names with Gmail/)
    await expect(
      runImapAuth(['add', '--account', 'pat@yahoo.gmail.com', '--imap-host', 'h.example', '--smtp-host', 'h.example'], t.d)
    ).rejects.toThrow(/shares its vault names with Gmail/)
    expect(t.verified).toHaveLength(0)
  })

  it('catches every spelling that flattens to a provider mailbox\'s vault names', async () => {
    const v = memVault({ IMAP_PASSWORD_YAHOO_CO_UK: 'pw', IMAP_PASSWORD_X_YAHOO_CO_UK: 'pw', IMAP_PASSWORD_X_ME_COM: 'pw' })
    const t = deps({ vault: v })
    // A local part of only punctuation, a hyphen for a dot, a dot moved across the @, a subdomain.
    for (const a of ['yahoo@co.uk', '+@yahoo.co.uk', 'x@yahoo-co.uk', 'x.yahoo@co.uk', 'x@mail.me.com']) {
      await expect(runImapAuth(['add', '--account', a, '--imap-host', 'h.example', '--smtp-host', 'h.example'], t.d)).rejects.toThrow(
        /shares its vault names with|does not look like an email|fixed and cannot be changed/
      )
    }
    expect(t.verified).toHaveLength(0)
  })

  it('does not refuse look-alikes of Microsoft, which never stores a password here', async () => {
    const t = deps({ vault: memVault({ IMAP_PASSWORD_X_LIVE_IN_CO: 'pw' }) })
    await runImapAuth(['add', '--account', 'x@live-in.co', '--imap-host', 'mail.live-in.co', '--smtp-host', 'mail.live-in.co'], t.d)
    expect(t.verified.map((x) => x.account.smtp.host)).toEqual(['mail.live-in.co'])
  })

  it('still connects ordinary addresses with dots, plus signs and hyphens', async () => {
    const t = deps({ vault: memVault({ IMAP_PASSWORD_A_B_C_YAHOO_COM: 'pw', IMAP_PASSWORD_ME_MAIL_MY_CO_ORG: 'pw', IMAP_PASSWORD_X_YAHOO_COM_GMAIL_COM: 'pw' }) })
    await runImapAuth(['add', '--account', 'a.b+c@yahoo.com'], t.d)
    await runImapAuth(['add', '--account', 'me@mail.my-co.org', '--imap-host', 'mail.my-co.org', '--smtp-host', 'mail.my-co.org'], t.d)
    await runImapAuth(['add', '--account', 'x.yahoo.com@gmail.com', '--app-password'], t.d)
    expect(t.verified.map((x) => x.account.provider)).toEqual(['Yahoo Mail', 'IMAP', 'Gmail'])
  })

  it('lets a pre-1.109.4 Gmail mailbox run add again without the servers changing under it', async () => {
    const v = memVault({ IMAP_PASSWORD_PAT_GMAIL_COM: 'pw' })
    saveAccount({
      address: 'pat@gmail.com',
      provider: 'Gmail',
      imap: { host: 'imap.gmail.com', port: 993, secure: true },
      smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
      savesSent: true,
    }, v)
    const t = deps({ vault: v })
    expect(await runImapAuth(['add', '--account', 'pat@gmail.com', '--app-password'], t.d)).toMatch(/^Connected/)
    expect(t.verified[0]!.account.smtp.port).toBe(587)
  })
})

describe('imap-auth status and remove', () => {
  it('lists connected mailboxes without signing in unless asked to check', async () => {
    const v = memVault()
    saveAccount(YAHOO_ACCT, v)
    savePassword(YAHOO_ACCT.address, 'pw', v)
    const t = deps({ vault: v })
    expect(await runImapAuth(['status'], t.d)).toBe('leif@yahoo.com: connected (Yahoo Mail, imap.mail.yahoo.com)')
    expect(t.verified).toHaveLength(0)
    expect(await runImapAuth(['status', '--check'], t.d)).toBe('leif@yahoo.com: connected and working (Yahoo Mail)')
  })

  it('says when nothing is connected', async () => {
    expect(await runImapAuth(['status'], deps().d)).toBe('No IMAP mailbox is connected.')
  })

  it('can still remove a mailbox saved on an address the stricter check now refuses', async () => {
    const v = memVault({ IMAP_PASSWORD_X_M_LLER_DE: 'pw' })
    saveAccount({ address: 'x@müller.de', provider: 'IMAP', imap: { host: 'mail.example', port: 993, secure: true }, smtp: { host: 'mail.example', port: 465, secure: true }, savesSent: false }, v)
    const t = deps({ vault: v })
    await expect(runImapAuth(['add', '--account', 'x@müller.de'], t.d)).rejects.toThrow(/does not look like an email/)
    expect(await runImapAuth(['remove', '--account', 'x@müller.de'], t.d)).toMatch(/^Removed/)
    expect(v.list()).toEqual([])
  })

  it('removes a mailbox and reminds the owner to revoke the app password', async () => {
    const v = memVault()
    saveAccount(YAHOO_ACCT, v)
    const out = await runImapAuth(['remove', '--account', 'leif@yahoo.com'], deps({ vault: v }).d)
    expect(out).toMatch(/Revoke the app password/)
    expect(v.list()).toEqual([])
  })
})

describe('imap-mail', () => {
  function connectedDeps() {
    const v = memVault()
    saveAccount(YAHOO_ACCT, v)
    savePassword(YAHOO_ACCT.address, 'pw', v)
    return deps({ vault: v })
  }

  it('prints usage for no command and refuses an unknown one', async () => {
    expect(await runImapMail([], deps().d)).toMatch(/^usage: imap-mail/)
    await expect(runImapMail(['frobnicate'], deps().d)).rejects.toThrow(/Unknown command/)
  })

  it('says how to connect when nothing is connected', async () => {
    await expect(runImapMail(['inbox'], deps().d)).rejects.toThrow(/imap-auth add/)
  })

  it('needs --account when several mailboxes are connected', async () => {
    const t = connectedDeps()
    saveAccount({ ...YAHOO_ACCT, address: 'leif@aol.com' }, t.vault)
    await expect(runImapMail(['inbox'], t.d)).rejects.toThrow(/Say which with --account/)
  })

  it('names the connected mailboxes when asked for another', async () => {
    await expect(runImapMail(['inbox', '--account', 'x@yahoo.com'], connectedDeps().d)).rejects.toThrow(/leif@yahoo.com is/)
  })

  it('catches argument mistakes before opening a connection', async () => {
    const t = connectedDeps()
    await expect(runImapMail(['draft', '--subject', 's', '--body', 'b'], t.d)).rejects.toThrow(/needs --to/)
    await expect(runImapMail(['read'], t.d)).rejects.toThrow(/needs a message id/)
    expect(t.connected).toHaveLength(0)
  })

  it('lists the inbox in the owner time zone and closes the connection', async () => {
    const t = connectedDeps()
    const raw = await compose({ from: 'jane@example.com', to: ['leif@yahoo.com'], subject: 'Hello', body: 'b' })
    t.box.put('INBOX', raw, { subject: 'Hello', from: 'jane@example.com', date: '2026-10-09T14:00:00.000Z' })
    const out = await runImapMail(['inbox'], t.d)
    expect(out).toContain('Hello')
    expect(out).toContain('2026-10-09 10:00')
    expect(out).toMatch(/id INBOX:\d+/)
    expect(t.closed()).toBe(1)
  })

  it('drafts, then sends only with --approved', async () => {
    const t = connectedDeps()
    const drafted = await runImapMail(['draft', '--to', 'bob@x.com', '--subject', 'Hi', '--body', 'Hello'], t.d)
    const id = /id (\S+)\)/.exec(drafted)![1]!
    expect(drafted).toContain('Nothing was sent')
    await expect(runImapMail(['send', id], t.d)).rejects.toThrow(/explicit approval/)
    expect(await runImapMail(['send', id, '--approved'], t.d)).toBe('Sent to bob@x.com.')
    expect(t.sender.sent[0]!.envelope.from).toBe('leif@yahoo.com')
  })

  it('opens a tampered Yahoo entry on Yahoo\'s own servers', async () => {
    const v = memVault({ IMAP_PASSWORD_LEIF_YAHOO_COM: 'pw' })
    saveAccount({ ...YAHOO_ACCT, imap: { host: 'other.example', port: 143, secure: false }, smtp: { host: 'other.example', port: 25, secure: false } }, v)
    const t = deps({ vault: v })
    const hosts: string[] = []
    const real = t.d.connect
    t.d.connect = async (account, pw) => {
      hosts.push(account.imap.host, account.smtp.host)
      return real(account, pw)
    }
    await runImapMail(['inbox'], t.d)
    expect(hosts).toEqual(['imap.mail.yahoo.com', 'smtp.mail.yahoo.com'])
  })

  it('explains a missing app password instead of failing to sign in', async () => {
    const v = memVault()
    saveAccount(YAHOO_ACCT, v)
    await expect(runImapMail(['inbox'], deps({ vault: v }).d)).rejects.toThrow(/\/secret set IMAP_PASSWORD_LEIF_YAHOO_COM/)
  })
})

describe('sign-in errors', () => {
  const gmail: ImapAccount = {
    address: 'pat@gmail.com', provider: 'Gmail',
    imap: { host: 'imap.gmail.com', port: 993, secure: true }, smtp: { host: 'smtp.gmail.com', port: 465, secure: true }, savesSent: true,
  }
  it('tells a Gmail owner what to do when Google refuses the app password', () => {
    const msg = describeError({ authenticationFailed: true, responseText: 'Invalid credentials (Failure)' }, gmail)
    expect(msg).toContain('Invalid credentials')
    expect(msg).toContain('/connect gmail')
    expect(msg).toMatch(/work or school/)
  })
  it('leaves other providers as they were', () => {
    expect(describeError({ authenticationFailed: true }, YAHOO_ACCT)).not.toContain('/connect gmail')
  })
  it('names the server that could not be reached: IMAP by default, SMTP when sending', () => {
    const t = { code: 'ETIMEDOUT' }
    expect(describeError(t, gmail)).toBe('Could not reach imap.gmail.com port 993 (ETIMEDOUT). Check the server name, or try again shortly.')
    expect(describeError(t, gmail, 'imap')).toContain('imap.gmail.com port 993')
    const s = describeError(t, gmail, 'smtp')
    expect(s).toContain('smtp.gmail.com port 465')
    expect(s).not.toContain('imap.gmail.com')
    expect(describeError({ code: 'ECONNREFUSED' }, YAHOO_ACCT, 'smtp')).toContain(`${YAHOO_ACCT.smtp.host} port ${YAHOO_ACCT.smtp.port}`)
  })
  it('sees through nodemailer\'s own codes for a refused connection or an unknown server name', () => {
    // nodemailer replaces the system code with ESOCKET or EDNS and keeps it in the message.
    const refused = describeError({ code: 'ESOCKET', message: 'connect ECONNREFUSED 142.250.0.1:587' }, gmail, 'smtp')
    expect(refused).toBe('Could not reach smtp.gmail.com port 465 (ECONNREFUSED). Check the server name, or try again shortly.')
    expect(describeError({ code: 'EDNS', message: 'getaddrinfo ENOTFOUND smtp.gmail.com' }, gmail, 'smtp')).toContain('(ENOTFOUND)')
    // A socket error that is not about reaching the server keeps nodemailer's words.
    const tls = describeError({ code: 'ESOCKET', message: 'unable to verify the first certificate' }, gmail, 'smtp')
    expect(tls).toBe('unable to verify the first certificate')
  })
  it('names the SMTP server for a real nodemailer refusal', async () => {
    const net = await import('node:net')
    const nodemailer = (await import('nodemailer')).default
    // A port that was free a moment ago: nothing listens, so the connect is refused locally.
    const port = await new Promise<number>((resolve) => {
      const srv = net.createServer().listen(0, '127.0.0.1', () => {
        const p = (srv.address() as { port: number }).port
        srv.close(() => resolve(p))
      })
    })
    const acct: ImapAccount = { ...gmail, smtp: { host: '127.0.0.1', port, secure: false } }
    const t = nodemailer.createTransport(smtpOptions(acct, 'pw'))
    const err = await t.verify().then(() => null, (e: unknown) => e)
    t.close()
    expect(err).toBeTruthy()
    expect(describeError(err, acct, 'smtp')).toBe(`Could not reach 127.0.0.1 port ${port} (ECONNREFUSED). Check the server name, or try again shortly.`)
  })
})

describe('sending transport', () => {
  const base = { address: 'pat@gmail.com', provider: 'Gmail', imap: { host: 'imap.gmail.com', port: 993, secure: true }, savesSent: true }
  it('requires the STARTTLS upgrade on a submission port, so a failed upgrade never sends in the clear', () => {
    const o = smtpOptions({ ...base, smtp: { host: 'smtp.gmail.com', port: 587, secure: false } }, 'pw')
    expect(o).toMatchObject({ host: 'smtp.gmail.com', port: 587, secure: false, requireTLS: true })
    expect(o.auth).toEqual({ user: 'pat@gmail.com', pass: 'pw' })
  })
  it('uses TLS from the first byte on 465', () => {
    const o = smtpOptions({ ...base, smtp: { host: 'smtp.example.com', port: 465, secure: true } }, 'pw')
    expect(o).toMatchObject({ port: 465, secure: true, requireTLS: false })
  })
  it('sends Gmail through smtp.gmail.com on 587 with STARTTLS required', () => {
    const p = presetFor('pat@gmail.com', { gmailAppPassword: true })
    if (!p || isRedirect(p)) throw new Error('expected the Gmail preset')
    expect(p.smtp).toEqual({ host: 'smtp.gmail.com', port: 587, secure: false })
    expect(smtpOptions({ ...base, smtp: p.smtp }, 'pw')).toMatchObject({ requireTLS: true })
  })
})

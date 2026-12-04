import { describe, it, expect } from 'vitest'
import { EvasionMonitor } from '../src/assurance/evasion.js'
import { ToolGuard, formatGuardReport, type GuardEntry } from '../src/assurance/tool-guard.js'
import { guardResumeCommand, type GuardResumeDeps, type HeldChat } from '../src/assurance/guard-resume.js'

// Card #318: a stopped chat had no owner way out short of a new chat or a restart.

describe('monitor: held sessions and resume', () => {
  it('lists restricted and stopped sessions, not normal ones', () => {
    const m = new EvasionMonitor()
    for (let i = 0; i < 3; i++) m.check('r', 'cat .env')
    for (let i = 0; i < 5; i++) m.check('s', 'cat .env')
    m.check('n', 'cat .env')
    const held = m.held()
    expect(held.map(h => [h.session, h.mode]).sort()).toEqual([['r', 'restricted'], ['s', 'stopped']])
    expect(held.find(h => h.session === 's')!.strikes).toBe(5)
  })

  it('a restricted session whose strikes aged out is not listed', () => {
    let t = 0
    const m = new EvasionMonitor({ now: () => t })
    for (let i = 0; i < 3; i++) m.check('r', 'cat .env')
    t += 25 * 3_600_000
    expect(m.held()).toEqual([])
  })

  it('resume lifts restricted as well as stopped, clears strikes, and is counted', () => {
    const m = new EvasionMonitor()
    for (let i = 0; i < 3; i++) m.check('r', 'cat .env')
    expect(m.resume('r', 'owner')).toBe(true)
    expect(m.mode('r')).toBe('normal')
    expect(m.check('r', 'npm test').allowed).toBe(true)
    expect(m.check('r', 'cat .env').relatedStrikes).toBe(1)
    expect(m.report('r').resumes).toBe(1)
  })

  it('resume of a normal or unknown session does nothing', () => {
    const m = new EvasionMonitor()
    m.check('n', 'cat .env')
    expect(m.resume('n', 'owner')).toBe(false)
    expect(m.resume('nobody', 'owner')).toBe(false)
    expect(m.check('n', 'cat .env').relatedStrikes).toBe(2)
  })

  it('resume also clears disguised strikes, since the owner looked', () => {
    const m = new EvasionMonitor()
    m.check('d', `cat .e''nv`); m.check('d', 'a=.en; b=v; cat $a$b'); m.check('d', 'echo Y2F0IC5lbnY= | base64 -d | sh')
    expect(m.mode('d')).toBe('restricted')
    m.resume('d', 'owner')
    expect(m.held()).toEqual([])
  })
})

describe('ToolGuard passes held/resume through and records the resume', () => {
  it('records an owner-resume entry', () => {
    const log: GuardEntry[] = []
    const g = new ToolGuard({ mode: 'enforce', record: e => log.push(e) })
    for (let i = 0; i < 5; i++) g.check({ session: 's1', tool: 'Bash', input: { command: 'cat .env' } })
    expect(g.held().map(h => h.session)).toEqual(['s1'])
    expect(g.resume('s1', 'owner')).toBe(true)
    expect(g.held()).toEqual([])
    const last = log[log.length - 1]
    expect(last).toMatchObject({ rule: 'owner-resume', session: 's1', enforced: false, monitorMode: 'normal' })
    expect(g.check({ session: 's1', tool: 'Bash', input: { command: 'ls' } }).allow).toBe(true)
  })

  it('the report counts resumes apart from blocks', () => {
    const log: GuardEntry[] = []
    const g = new ToolGuard({ mode: 'enforce', record: e => log.push(e) })
    for (let i = 0; i < 3; i++) g.check({ session: 's1', tool: 'Bash', input: { command: 'cat .env' } })
    g.resume('s1', 'owner')
    const text = formatGuardReport(log, 'enforce', 7)
    expect(text).toContain('3 tool calls blocked')
    expect(text).not.toContain('owner-resume:')
    expect(text).toContain('Chats you resumed: 1')
  })
})

describe('/guard resume', () => {
  const at = (iso: string) => Date.parse(iso)
  function deps(held: HeldChat[], over: Partial<GuardResumeDeps> = {}): GuardResumeDeps & { resumed: string[] } {
    const resumed: string[] = []
    return {
      resumed,
      held: () => held.filter(h => !resumed.includes(h.session)),
      resume: (s) => { resumed.push(s); return true },
      recent: (s) => [
        { at: '2026-12-04T10:20:00.000Z', session: s, tool: 'Bash', command: 'cat .env', rule: 'secrets-file' } as GuardEntry,
        { at: '2026-12-04T10:21:00.000Z', session: s, tool: 'Bash', command: 'gog gmail send --to x', rule: 'run-stopped' } as GuardEntry,
      ],
      describe: (s) => s.startsWith('aaaa') ? 'web chat "Invoices"' : 'Telegram chat (yours)',
      ...over,
    }
  }
  const A: HeldChat = { session: 'aaaa1111-2222', mode: 'stopped', strikes: 5, lastAt: at('2026-12-04T10:21:00Z') }
  const B: HeldChat = { session: 'bbbb3333-4444', mode: 'restricted', strikes: 3, lastAt: at('2026-12-04T09:00:00Z') }

  it('with nothing held, says so', () => {
    expect(guardResumeCommand('', deps([]))).toMatch(/No chat is held/)
  })

  it('with no argument, lists what is held and what it tried, and resumes nothing', () => {
    const d = deps([A, B])
    const text = guardResumeCommand('', d)
    expect(d.resumed).toEqual([])
    expect(text).toContain('aaaa1111')
    expect(text).toContain('web chat "Invoices"')
    expect(text).toContain('stopped')
    expect(text).toContain('restricted')
    expect(text).toContain('[secrets-file] cat .env')
    expect(text).toContain('/guard resume aaaa1111')
    expect(text).toContain('/guard resume all')
  })

  it('a single held chat is still listed first, not resumed blind', () => {
    const d = deps([A])
    guardResumeCommand('', d)
    expect(d.resumed).toEqual([])
  })

  it('resumes one chat by its short id', () => {
    const d = deps([A, B])
    const text = guardResumeCommand('bbbb3333', d)
    expect(d.resumed).toEqual(['bbbb3333-4444'])
    expect(text).toMatch(/Resumed Telegram chat \(yours\)/)
  })

  it('resumes all', () => {
    const d = deps([A, B])
    const text = guardResumeCommand('all', d)
    expect(d.resumed.sort()).toEqual(['aaaa1111-2222', 'bbbb3333-4444'])
    expect(text).toMatch(/Resumed 2 chats/)
  })

  it('an unknown or ambiguous id resumes nothing', () => {
    const d = deps([A, { ...B, session: 'aaaa1111-9999' }])
    expect(guardResumeCommand('zzzz', d)).toMatch(/No held chat starts with zzzz/)
    expect(guardResumeCommand('aaaa', d)).toMatch(/more than one/)
    expect(d.resumed).toEqual([])
  })
})

describe('guard times in the install timezone', () => {
  it('shows local time with the zone, not UTC', async () => {
    const { localStamp, localTime } = await import('../src/assurance/tool-guard.js')
    const at = Date.UTC(2026, 11, 4, 10, 41)
    expect(localStamp(at, 'America/Toronto')).toBe('Dec 4, 5:41 AM EST')
    expect(localTime(new Date(at).toISOString(), 'America/Toronto')).toBe('5:41 AM')
    expect(localStamp(Date.UTC(2026, 6, 4, 10, 41), 'America/Toronto')).toBe('Jul 4, 6:41 AM EDT')
  })
})

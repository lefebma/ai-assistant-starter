/**
 * Holiday mode (ADO #227): the gates, /holiday parsing and the end-date timer.
 * Real db in its own store dir.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'havn-holiday-'))

type State = typeof import('../src/holiday/state.js')
type Cmd = typeof import('../src/holiday/command.js')
type Svc = typeof import('../src/holiday/service.js')
let st: State
let cmd: Cmd
let svc: Svc
let db: typeof import('../src/db.js')

const TZ = 'America/Toronto'
// Wed Dec 23 2026, 15:00 Toronto
const NOW = Date.UTC(2026, 11, 23, 20, 0)
const TASKS = [
  { id: 'abc12345-bills', name: 'Bill reminder' },
  { id: 'def67890-brief', name: 'Morning Briefing' },
]
const ctx = (over: Partial<import('../src/holiday/command.js').HolidayCtx> = {}) => ({ primary: true, nowMs: NOW, tz: TZ, tasks: TASKS, ...over })

beforeAll(async () => {
  db = await import('../src/db.js')
  db.initDatabase()
  st = await import('../src/holiday/state.js')
  cmd = await import('../src/holiday/command.js')
  svc = await import('../src/holiday/service.js')
})

beforeEach(() => {
  db.getDb().exec("DELETE FROM app_state WHERE key = 'holiday.state'")
})

describe('gates', () => {
  it('off: nothing is muted', () => {
    for (const k of st.HOLIDAY_KINDS) expect(st.holidayMutes(k, NOW)).toBe(false)
    expect(st.taskMuted('abc12345-bills', NOW)).toBe(false)
  })

  it('on: every kind and every task is muted unless kept', () => {
    st.startHoliday(NOW, null)
    for (const k of st.HOLIDAY_KINDS) expect(st.holidayMutes(k, NOW)).toBe(true)
    expect(st.taskMuted('abc12345-bills', NOW)).toBe(true)
  })

  it('keeping email also keeps VIP alerts; keeping vip keeps only those', () => {
    st.startHoliday(NOW, null)
    st.saveHoliday({ ...st.getHoliday(), keep: ['vip'] })
    expect(st.holidayMutes('vip', NOW)).toBe(false)
    expect(st.holidayMutes('email', NOW)).toBe(true)
    st.saveHoliday({ ...st.getHoliday(), keep: ['email'] })
    expect(st.holidayMutes('vip', NOW)).toBe(false)
    expect(st.holidayMutes('email', NOW)).toBe(false)
  })

  it('a kept task runs; keeping all tasks runs every task', () => {
    st.startHoliday(NOW, null)
    st.saveHoliday({ ...st.getHoliday(), keepTasks: ['abc12345-bills'] })
    expect(st.taskMuted('abc12345-bills', NOW)).toBe(false)
    expect(st.taskMuted('def67890-brief', NOW)).toBe(true)
    st.saveHoliday({ ...st.getHoliday(), keep: ['tasks'] })
    expect(st.taskMuted('def67890-brief', NOW)).toBe(false)
  })

  it('past its end time the gates open even before the timer closes it', () => {
    st.startHoliday(NOW - 10_000, NOW - 1)
    expect(st.holidayMutes('email', NOW)).toBe(false)
    expect(st.taskMuted('abc12345-bills', NOW)).toBe(false)
  })

  it('skipped counts only add up while on, and reset at the next start', () => {
    st.noteSkipped('tasks')
    expect(st.getHoliday().skipped).toEqual({})
    st.startHoliday(NOW, null)
    st.noteSkipped('tasks', 2)
    st.noteSkipped('email')
    expect(st.getHoliday().skipped).toEqual({ tasks: 2, email: 1 })
    st.endHoliday()
    st.startHoliday(NOW, null)
    expect(st.getHoliday().skipped).toEqual({})
  })

  it('a task created after the holiday started is not muted; ending records when', () => {
    st.startHoliday(NOW, null)
    const startS = Math.floor(NOW / 1000)
    expect(st.taskMuted('x', NOW, startS - 60)).toBe(true)
    expect(st.taskMuted('x', NOW, startS)).toBe(true) // the same second counts as before
    expect(st.taskMuted('x', NOW, startS + 1)).toBe(false)
    expect(st.taskMuted('x', NOW)).toBe(true)
    expect(st.getHoliday().endedAt).toBe(0)
    const before = Date.now()
    st.endHoliday()
    expect(st.getHoliday().endedAt).toBeGreaterThanOrEqual(before)
    const ended = st.getHoliday().endedAt
    st.endHoliday() // already off: the time it really ended is kept
    expect(st.getHoliday().endedAt).toBe(ended)
  })

  it('endedAt is the end date when that passed first, and a holiday that kept briefings leaves it alone', () => {
    st.startHoliday(NOW - 86_400_000, NOW - 3_600_000)
    st.endHoliday() // the welcome back went out an hour late: the gates opened at the end date
    expect(st.getHoliday().endedAt).toBe(NOW - 3_600_000)
    st.saveHoliday({ ...st.getHoliday(), keep: ['briefings'] })
    st.startHoliday(NOW, null)
    st.endHoliday()
    expect(st.getHoliday().endedAt).toBe(NOW - 3_600_000)
  })

  it('briefings silenced for part of a holiday still move endedAt, even if kept by the end', () => {
    st.saveHoliday({ ...st.getHoliday(), keep: [], endedAt: 0 })
    st.startHoliday(NOW - 86_400_000, null)
    st.saveHoliday({ ...st.getHoliday(), keep: ['briefings'] }) // ticked near the end
    const before = Date.now()
    st.endHoliday()
    expect(st.getHoliday().endedAt).toBeGreaterThanOrEqual(before)
    expect(st.getHoliday().briefingsMuted).toBe(false) // reset for the next holiday
  })

  it('a holiday stored by v1.112.0 (no briefingsMuted) that silences briefings counts as silenced', async () => {
    const db = await import('../src/db.js')
    db.setAppState('holiday.state', JSON.stringify({ on: true, startedAt: NOW - 86_400_000, until: null, keep: [], keepTasks: [], skipped: {}, endedAt: 0 }))
    expect(st.getHoliday().briefingsMuted).toBe(true)
    st.saveHoliday({ ...st.getHoliday(), keep: ['briefings'] }) // kept just before the end
    const before = Date.now()
    st.endHoliday()
    expect(st.getHoliday().endedAt).toBeGreaterThanOrEqual(before)
    db.setAppState('holiday.state', JSON.stringify({ on: true, startedAt: NOW, until: null, keep: ['briefings'], keepTasks: [], skipped: {} }))
    expect(st.getHoliday().briefingsMuted).toBe(false)
  })

  it('briefingCutoff: an end date that passed counts before the welcome back goes out', () => {
    st.saveHoliday({ ...st.getHoliday(), keep: [], endedAt: 0 })
    st.startHoliday(NOW - 86_400_000, NOW - 3_600_000)
    expect(st.briefingCutoff(NOW - 7_200_000)).toBe(0) // still on
    expect(st.briefingCutoff(NOW)).toBe(NOW - 3_600_000) // past its end, welcome back not out yet
    st.endHoliday()
    expect(st.briefingCutoff(NOW)).toBe(NOW - 3_600_000)
  })

  it('a corrupt row reads as off', () => {
    db.setAppState('holiday.state', '{not json')
    expect(st.getHoliday().on).toBe(false)
    db.setAppState('holiday.state', JSON.stringify({ on: true, keep: ['nope', 'vip'], keepTasks: [1, 'x'], skipped: { tasks: -3, email: 2.7 } }))
    expect(st.getHoliday()).toMatchObject({ on: true, keep: ['vip'], keepTasks: ['x'], skipped: { email: 2 } })
  })
})

describe('parseUntil', () => {
  const local = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' }).format(new Date(ms))

  it('ISO dates, month names either way round, tomorrow and n days, all at 08:00 local', () => {
    expect(local(cmd.parseUntil('2027-01-05', NOW, TZ)!)).toBe('2027-01-05, 08:00')
    expect(local(cmd.parseUntil('Jan 5', NOW, TZ)!)).toBe('2027-01-05, 08:00')
    expect(local(cmd.parseUntil('5 January', NOW, TZ)!)).toBe('2027-01-05, 08:00')
    expect(local(cmd.parseUntil('dec 28th', NOW, TZ)!)).toBe('2026-12-28, 08:00')
    expect(local(cmd.parseUntil('tomorrow', NOW, TZ)!)).toBe('2026-12-24, 08:00')
    expect(local(cmd.parseUntil('7 days', NOW, TZ)!)).toBe('2026-12-30, 08:00')
  })

  it('a month name already past this year means next year', () => {
    expect(local(cmd.parseUntil('Mar 1', NOW, TZ)!)).toBe('2027-03-01, 08:00')
    // Dec 23 08:00 has passed at 15:00 the same day
    expect(local(cmd.parseUntil('Dec 23', NOW, TZ)!)).toBe('2027-12-23, 08:00')
  })

  it('08:00 is local across a daylight saving change', () => {
    expect(new Date(cmd.parseUntil('2027-03-15', NOW, TZ)!).toISOString()).toBe('2027-03-15T12:00:00.000Z')
    expect(new Date(cmd.parseUntil('2027-01-15', NOW, TZ)!).toISOString()).toBe('2027-01-15T13:00:00.000Z')
  })

  it('refuses nonsense, impossible dates and the past', () => {
    for (const bad of ['', 'soon', 'Feb 30', '2027-13-01', '2026-12-01', '0 days', 'Smarch 3']) {
      expect(cmd.parseUntil(bad, NOW, TZ)).toBeNull()
    }
  })
})

describe('/holiday', () => {
  it('status when off says how to turn it on', () => {
    expect(cmd.holidayCommand('', ctx())).toMatch(/Holiday mode is off\.\nTurn it on with \/holiday on/)
  })

  it('on until a date shows the end and what is silenced', () => {
    const out = cmd.holidayCommand('on until Jan 5', ctx())
    expect(out).toMatch(/^Holiday mode is on until Tue, Jan 5/)
    expect(out).toContain('Silenced: scheduled tasks; email alerts')
    expect(out).toContain('Replies when you message me are never silenced')
    expect(st.getHoliday()).toMatchObject({ on: true, until: cmd.parseUntil('Jan 5', NOW, TZ) })
  })

  it('a date it cannot read changes nothing', () => {
    expect(cmd.holidayCommand('on until whenever', ctx())).toMatch(/I did not understand "until whenever"/)
    expect(st.getHoliday().on).toBe(false)
  })

  it('keep and unkeep, by kind alias, by task name and by id prefix', () => {
    expect(cmd.holidayCommand('keep urgent', ctx())).toBe('Kept on during holiday mode: email alerts from VIP senders.')
    expect(cmd.holidayCommand('keep bill reminder', ctx())).toBe('The task "Bill reminder" keeps running during holiday mode.')
    expect(cmd.holidayCommand('keep def67890', ctx())).toBe('The task "Morning Briefing" keeps running during holiday mode.')
    expect(st.getHoliday()).toMatchObject({ keep: ['vip'], keepTasks: ['abc12345-bills', 'def67890-brief'] })
    expect(cmd.holidayCommand('unkeep morning', ctx())).toBe('The task "Morning Briefing" is silenced during holiday mode again.')
    expect(cmd.holidayCommand('keep nothing-like-this', ctx())).toMatch(/I could not find "nothing-like-this"/)
    expect(cmd.holidayCommand('keep', ctx())).toMatch(/^What to keep:/)
  })

  it('keep choices are remembered for the next holiday', () => {
    cmd.holidayCommand('keep vip', ctx())
    cmd.holidayCommand('on', ctx())
    cmd.holidayCommand('off', ctx())
    cmd.holidayCommand('on', ctx())
    expect(st.holidayMutes('vip', NOW)).toBe(false)
  })

  it('off reports what was skipped and opens every gate', () => {
    cmd.holidayCommand('on', ctx())
    st.noteSkipped('tasks', 3)
    st.noteSkipped('email', 41)
    st.noteSkipped('vip', 1)
    const out = cmd.holidayCommand('off', ctx())
    expect(out).toMatch(/^Holiday mode is off\. Welcome back\./)
    expect(out).toContain('While you were away I skipped 3 scheduled task runs, held back 1 VIP email alert, did not check 41 new emails for alerts.')
    expect(st.holidayMutes('email')).toBe(false)
    expect(cmd.holidayCommand('off', ctx())).toBe('Holiday mode is already off.')
  })

  it('another chat can see the status but not change it', () => {
    expect(cmd.holidayCommand('on', ctx({ primary: false }))).toBe('Holiday mode can only be changed from your own chat with me.')
    expect(cmd.holidayCommand('', ctx({ primary: false }))).toMatch(/Holiday mode is off/)
    expect(st.getHoliday().on).toBe(false)
  })
})

describe('end-date timer', () => {
  it('does nothing before the end time or with no end date', async () => {
    const send = vi.fn(async () => {})
    st.startHoliday(NOW, null)
    expect(await svc.holidayTick({ send, now: () => NOW })).toBe(false)
    st.startHoliday(NOW, NOW + 60_000)
    expect(await svc.holidayTick({ send, now: () => NOW })).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('at the end time it sends the welcome back, then turns off', async () => {
    const send = vi.fn(async (_t: string) => {})
    st.startHoliday(NOW, NOW + 60_000)
    st.noteSkipped('tasks', 2)
    expect(await svc.holidayTick({ send, now: () => NOW + 60_000 })).toBe(true)
    expect(send.mock.calls[0]![0]).toMatch(/^Welcome back\. Holiday mode has ended\.\nWhile you were away I skipped 2 scheduled task runs\./)
    expect(st.getHoliday().on).toBe(false)
  })

  it('a holiday extended while the summary was going out stays on; overlapping ticks send once', async () => {
    st.startHoliday(NOW, NOW + 60_000)
    let release!: () => void
    const slow = vi.fn(() => new Promise<void>((r) => (release = r)))
    const first = svc.holidayTick({ send: slow, now: () => NOW + 61_000 })
    expect(await svc.holidayTick({ send: slow, now: () => NOW + 61_000 })).toBe(false)
    st.startHoliday(NOW, NOW + 86_400_000) // the owner extends it meanwhile
    release()
    await first
    expect(slow).toHaveBeenCalledTimes(1)
    expect(st.getHoliday()).toMatchObject({ on: true, until: NOW + 86_400_000 })
  })

  it('if the message cannot be sent it stays on and tries again', async () => {
    st.startHoliday(NOW, NOW + 60_000)
    const failing = vi.fn(async () => {
      throw new Error('offline')
    })
    expect(await svc.holidayTick({ send: failing, now: () => NOW + 61_000 })).toBe(false)
    expect(st.getHoliday().on).toBe(true)
    const ok = vi.fn(async () => {})
    expect(await svc.holidayTick({ send: ok, now: () => NOW + 120_000 })).toBe(true)
    expect(ok).toHaveBeenCalledTimes(1)
  })
})

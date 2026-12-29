/**
 * Holiday mode (ADO #227) in the senders: a recurring scheduled task is skipped
 * without running, a one-shot waits, a kept task runs; email alerts mark new
 * mail seen without triage and still send kept VIP alerts. Real db, agent mocked.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { rmSync } from 'node:fs'

const h = vi.hoisted(() => {
  process.env.AGENT_STORE_DIR = `${process.env.AGENT_STORE_DIR ?? '/tmp'}-holiday-senders-${process.pid}`
  return { runAgent: vi.fn(), sent: [] as Array<[string, string]> }
})

vi.mock('../src/agent.js', () => ({
  runAgent: h.runAgent,
  isChatLaneActive: () => false,
  markLane: () => {},
  clearLane: () => {},
}))

import { initDatabase, createTask, getTask, getDb } from '../src/db.js'
import { initScheduler, runDueTasks, stopScheduler } from '../src/scheduler.js'
import { getHoliday, saveHoliday, startHoliday, endHoliday } from '../src/holiday/state.js'
import * as alerts from '../src/email-alerts/service.js'
import * as store from '../src/email-alerts/store.js'

rmSync(process.env.AGENT_STORE_DIR!, { recursive: true, force: true })

const nowS = () => Math.floor(Date.now() / 1000)
const send = async (chatId: string, text: string) => {
  h.sent.push([chatId, text])
}

beforeAll(async () => {
  initDatabase()
  initScheduler(send)
  stopScheduler()
  await new Promise((r) => setTimeout(r, 10))
})

beforeEach(() => {
  h.sent.length = 0
  h.runAgent.mockReset()
  h.runAgent.mockResolvedValue({ text: 'Done.', newSessionId: null })
  getDb().exec('DELETE FROM scheduled_tasks')
  getDb().exec("DELETE FROM app_state WHERE key = 'holiday.state'")
})

describe('scheduled tasks', () => {
  it('a recurring task is skipped without running, moved to its next time and counted', async () => {
    createTask('hol-1', 'chat-h', 'Summarise my inbox', '0 9 * * *', nowS() - 60, 'Inbox summary', 'announce', 'America/Toronto')
    startHoliday(Date.now(), null)
    await runDueTasks()
    expect(h.runAgent).not.toHaveBeenCalled()
    expect(h.sent).toEqual([])
    const row = getTask('hol-1')!
    expect(row.last_result).toBe('SKIPPED: holiday mode')
    expect(row.next_run).toBeGreaterThan(nowS())
    expect(getHoliday().skipped).toEqual({ tasks: 1 })
  })

  it('a one-shot is left due and runs once holiday mode ends', async () => {
    createTask('hol-2', 'chat-h', 'Remind me to call the bank', '0 9 * * *', nowS() - 60, 'Call the bank', 'announce', 'America/Toronto', true)
    startHoliday(Date.now(), null)
    await runDueTasks()
    expect(h.runAgent).not.toHaveBeenCalled()
    expect(getTask('hol-2')!.next_run).toBeLessThanOrEqual(nowS())
    endHoliday()
    await runDueTasks()
    expect(h.runAgent).toHaveBeenCalledTimes(1)
  })

  it('a kept task runs as normal', async () => {
    createTask('hol-3', 'chat-h', 'Bill reminder', '0 9 * * *', nowS() - 60, 'Bills', 'announce', 'America/Toronto')
    startHoliday(Date.now(), null)
    saveHoliday({ ...getHoliday(), keepTasks: ['hol-3'] })
    await runDueTasks()
    expect(h.runAgent).toHaveBeenCalledTimes(1)
    expect(h.sent.some(([, t]) => t.startsWith('Bills:'))).toBe(true)
  })
})

describe('scheduled tasks created while away', () => {
  it('a reminder asked for after holiday mode came on runs now and its result goes out', async () => {
    startHoliday(Date.now() - 5_000, null)
    createTask('hol-6', 'chat-h', 'Remind me to call the vet', '0 9 * * *', nowS() - 60, 'Call the vet', 'announce', 'America/Toronto', true)
    h.runAgent.mockResolvedValueOnce({ text: 'Call the vet now.', newSessionId: null })
    await runDueTasks()
    expect(h.runAgent).toHaveBeenCalledTimes(1)
    expect(h.sent.some(([, t]) => t.startsWith('Call the vet:'))).toBe(true)
    expect(getTask('hol-6')).toBeFalsy()
  })

  it('a recurring task set up while away runs and delivers; one from before is still skipped', async () => {
    createTask('hol-7', 'chat-h', 'Morning summary', '0 9 * * *', nowS() - 60, 'Old summary', 'announce', 'America/Toronto')
    getDb().prepare('UPDATE scheduled_tasks SET created_at = ? WHERE id = ?').run(nowS() - 86_400, 'hol-7')
    startHoliday(Date.now() - 5_000, null)
    createTask('hol-8', 'chat-h', 'Check the pool pump', '0 9 * * *', nowS() - 60, 'Pool', 'silent', 'America/Toronto')
    h.runAgent.mockResolvedValue({ text: 'The pump is off, the filter needs cleaning.', newSessionId: null })
    await runDueTasks()
    expect(h.runAgent).toHaveBeenCalledTimes(1)
    expect(h.sent.some(([, t]) => t.startsWith('Pool:'))).toBe(true)
    expect(h.sent.some(([, t]) => t.startsWith('Old summary:'))).toBe(false)
    expect(getTask('hol-7')!.last_result).toBe('SKIPPED: holiday mode')
  })
})

describe('scheduled tasks, holiday starting mid-run', () => {
  it('a run already going when holiday mode starts does not send its result', async () => {
    createTask('hol-4', 'chat-h', 'Long research', '0 9 * * *', nowS() - 60, 'Research', 'announce', 'America/Toronto')
    h.runAgent.mockImplementation(async () => {
      startHoliday(Date.now(), null)
      return { text: 'Here is the research.', newSessionId: null }
    })
    await runDueTasks()
    expect(h.runAgent).toHaveBeenCalledTimes(1)
    expect(h.sent.filter(([, t]) => !t.startsWith('Running:'))).toEqual([])
    expect(getHoliday().skipped).toEqual({ tasks: 1 })
  })
})

describe('one-shot running when holiday mode starts', () => {
  it('its result still goes out, then it is deleted as usual', async () => {
    createTask('hol-5', 'chat-h', 'Remind me about the dentist', '0 9 * * *', nowS() - 60, 'Dentist', 'announce', 'America/Toronto', true)
    h.runAgent.mockImplementation(async () => {
      startHoliday(Date.now(), null)
      return { text: 'Dentist at 3pm.', newSessionId: null }
    })
    await runDueTasks()
    expect(h.sent.some(([, t]) => t.startsWith('Dentist:'))).toBe(true)
    expect(getTask('hol-5')).toBeFalsy()
  })
})

describe('email alerts', () => {
  const NOW = new Date()
  let seq = 0
  const mail = (from: string) => {
    seq++
    return { mailbox: 'a@x.com', msgId: `hm${seq}`, rfcMessageId: `<hr${seq}@x.com>`, receivedAt: NOW.getTime() - 1000, headers: { from }, subject: `Subject ${seq}` }
  }
  const deps = (mails: ReturnType<typeof mail>[]) => {
    const sends: string[] = []
    const triage = vi.fn(async () => ({ kind: 'verdict' as const, verdict: { critical: true, reason: 'urgent' } }))
    return {
      sends,
      triage,
      boxes: async () => ({ boxes: [{ id: 'a@x.com', provider: 'gmail' as const, list: async () => mails, body: async () => 'body' }], broken: [] }),
      send: async (text: string) => {
        sends.push(text)
        return { chatId: 'c', messageId: String(sends.length) }
      },
      now: () => NOW,
      tz: 'UTC',
    }
  }

  beforeEach(() => {
    for (const t of ['email_alert_seen', 'email_alerts', 'email_alert_lists']) getDb().exec(`DELETE FROM ${t}`)
    store.saveSettings({ ...store.getSettings(), enabled: true, quietStart: '00:00', quietEnd: '00:00', seededMailboxes: ['a@x.com'], pauseUntil: null, pauseIndefinite: false, pauseStartedAt: null, pauseSummaryPending: false })
    store.listAdd('vip', 'boss@client.com')
  })

  it('new mail is marked seen without triage and nothing is sent; VIPs are held back too by default', async () => {
    startHoliday(Date.now(), null)
    const m = [mail('Client <c@client.com>'), mail('Boss <boss@client.com>')]
    const d = deps(m)
    await alerts.tick(d as never)
    expect(d.triage).not.toHaveBeenCalled()
    expect(d.sends).toEqual([])
    expect(store.isSeen('a@x.com', m[0]!.msgId)).toBe(true)
    expect(getHoliday().skipped).toEqual({ email: 1, vip: 1 })
    // Back from holiday: the same mail is not alerted later.
    endHoliday()
    const d2 = deps(m)
    await alerts.tick(d2 as never)
    expect(d2.sends).toEqual([])
  })

  it('kept VIP alerts still go out, the rest stay silent', async () => {
    startHoliday(Date.now(), null)
    saveHoliday({ ...getHoliday(), keep: ['vip'] })
    const d = deps([mail('Client <c@client.com>'), mail('Boss <boss@client.com>')])
    await alerts.tick(d as never)
    expect(d.triage).not.toHaveBeenCalled()
    expect(d.sends.length).toBe(1)
    expect(d.sends[0]).toContain('boss@client.com')
  })

  it('holiday mode starting during triage: the alert is not sent and not kept', async () => {
    const d = deps([mail('Client <c@client.com>')])
    d.triage.mockImplementation(async () => {
      startHoliday(Date.now(), null)
      return { kind: 'verdict' as const, verdict: { critical: true, reason: 'urgent' } }
    })
    await alerts.tick(d as never)
    expect(d.triage).toHaveBeenCalledTimes(1)
    expect(d.sends).toEqual([])
    expect(store.alertsByStatus('sent')).toEqual([])
    expect(getHoliday().skipped).toEqual({ email: 1 })
  })

  it('off: alerts work as before', async () => {
    const d = deps([mail('Client <c@client.com>')])
    await alerts.tick(d as never)
    expect(d.triage).toHaveBeenCalledTimes(1)
    expect(d.sends.length).toBe(1)
  })
})

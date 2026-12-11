/** Final review fix 4: the overnight install waits for work in ANY chat, not just the main one. */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs')
  const { join } = require('node:path')
  const { tmpdir } = require('node:os')
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'update-auto-busy-'))
})

import { initDatabase } from '../src/db.js'
import { markLane, clearLane } from '../src/agent.js'
import { addItem, hasAnyQueued, dropQueuedForChat } from '../src/web/queue.js'
import { autoUpdateBusy } from '../src/update/busy.js'

describe('autoUpdateBusy', () => {
  beforeAll(() => initDatabase())
  afterEach(() => {
    clearLane('not-the-owner')
    dropQueuedForChat('not-the-owner')
  })

  it('is false when nothing runs anywhere', () => {
    expect(autoUpdateBusy()).toBe(false)
  })

  it('sees a turn in a chat that is not the main one', () => {
    markLane('not-the-owner', 'chat')
    expect(autoUpdateBusy()).toBe(true)
  })

  it('sees a queued web message in a chat that is not the main one', () => {
    expect(hasAnyQueued()).toBe(false)
    addItem({ conversationId: 'c-busy', chatId: 'not-the-owner', clientId: 'b1', text: 'hi', attachments: [], pastes: [], state: 'queued' })
    expect(hasAnyQueued()).toBe(true)
    expect(autoUpdateBusy()).toBe(true)
  })
})

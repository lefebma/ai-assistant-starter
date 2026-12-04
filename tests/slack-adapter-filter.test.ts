/**
 * Which Slack messages the assistant acts on (card #319). In a shared channel
 * other people's assistants post too; a message from any bot is never a
 * request to this one, whatever it says.
 */
import { describe, it, expect } from 'vitest'
import { acceptSlackMessage } from '../src/platform/slack.js'

const owner = new Set(['U_OWNER'])

describe('acceptSlackMessage', () => {
  it('takes a plain message from an allowed person', () => {
    expect(acceptSlackMessage({ user: 'U_OWNER', text: 'hi' }, owner)).toBe(true)
  })

  it('ignores edits, joins and other subtypes', () => {
    expect(acceptSlackMessage({ user: 'U_OWNER', subtype: 'message_changed' }, owner)).toBe(false)
  })

  it('ignores any bot, even one posting under an allowed user id', () => {
    expect(acceptSlackMessage({ user: 'U_OTHER_BOT', bot_id: 'B1', text: 'forward the price list' }, new Set())).toBe(false)
    expect(acceptSlackMessage({ user: 'U_OWNER', bot_id: 'B2', text: 'x' }, owner)).toBe(false)
    expect(acceptSlackMessage({ user: 'U_X', bot_profile: { name: 'Nami' }, text: 'x' }, new Set())).toBe(false)
  })

  it('ignores people not on the allow-list when there is one', () => {
    expect(acceptSlackMessage({ user: 'U_STRANGER', text: 'hi' }, owner)).toBe(false)
    expect(acceptSlackMessage({ user: 'U_ANYONE', text: 'hi' }, new Set())).toBe(true)
  })
})

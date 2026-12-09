import { describe, it, expect } from 'vitest'
// @ts-expect-error plain ES module shipped to the browser
import { sentLabel } from '../public/app/history.js'

const DAY = 86400000
const now = new Date('2026-12-09T15:00:00').getTime()

describe('sentLabel', () => {
  it('shows date and time within a week', () => {
    expect(sentLabel(now - 2 * DAY, now)).toMatch(/\d/)
    expect(sentLabel(now - 2 * DAY, now)).not.toMatch(/ago/)
  })
  it('switches to weeks after a week', () => {
    expect(sentLabel(now - 7 * DAY, now)).toBe('1 week ago')
    expect(sentLabel(now - 15 * DAY, now)).toBe('2 weeks ago')
  })
  it('switches to months after 30 days', () => {
    expect(sentLabel(now - 30 * DAY, now)).toBe('1 month ago')
    expect(sentLabel(now - 95 * DAY, now)).toBe('3 months ago')
  })
  it('is empty without a timestamp', () => {
    expect(sentLabel(0, now)).toBe('')
    expect(sentLabel(undefined, now)).toBe('')
  })
})

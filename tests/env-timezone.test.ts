import { afterEach, describe, expect, it } from 'vitest'
import { installTimezone, setTimezoneOverride } from '../src/env.js'

describe('setTimezoneOverride', () => {
  afterEach(() => setTimezoneOverride(null))

  it('wins over TIMEZONE in the process env', () => {
    const before = process.env.TIMEZONE
    process.env.TIMEZONE = 'Asia/Tokyo'
    try {
      setTimezoneOverride('America/Toronto')
      expect(installTimezone()).toBe('America/Toronto')
    } finally {
      if (before === undefined) delete process.env.TIMEZONE
      else process.env.TIMEZONE = before
    }
  })

  it('clears the cache and falls back to the old order on null', () => {
    const before = process.env.TIMEZONE
    process.env.TIMEZONE = 'Asia/Tokyo'
    try {
      setTimezoneOverride('America/Toronto')
      expect(installTimezone()).toBe('America/Toronto')
      setTimezoneOverride(null)
      expect(installTimezone()).toBe('Asia/Tokyo')
    } finally {
      if (before === undefined) delete process.env.TIMEZONE
      else process.env.TIMEZONE = before
    }
  })

  it('ignores a blank override', () => {
    setTimezoneOverride('   ')
    expect(installTimezone()).not.toBe('   ')
  })
})

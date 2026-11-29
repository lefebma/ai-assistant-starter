import { afterEach, describe, expect, it, vi } from 'vitest'
import { installTimezone, setTimezoneOverride } from '../src/env.js'
import { applyStoredTimezone } from '../src/hosted/timezone.js'

describe('applyStoredTimezone', () => {
  afterEach(() => setTimezoneOverride(null))

  it('locked with a stored value sets the override', () => {
    const getState = vi.fn(() => 'Europe/Paris')
    applyStoredTimezone({ locked: true, getState })
    expect(getState).toHaveBeenCalledWith('timezone')
    expect(installTimezone()).toBe('Europe/Paris')
  })

  it('locked without a value leaves the old order', () => {
    const before = installTimezone()
    applyStoredTimezone({ locked: true, getState: () => null })
    expect(installTimezone()).toBe(before)
  })

  it('unlocked never reads the store', () => {
    const getState = vi.fn(() => 'Europe/Paris')
    applyStoredTimezone({ locked: false, getState })
    expect(getState).not.toHaveBeenCalled()
    expect(installTimezone()).not.toBe('Europe/Paris')
  })

  it('a throwing store is swallowed', () => {
    const before = installTimezone()
    expect(() =>
      applyStoredTimezone({ locked: true, getState: () => { throw new Error('no table') } }),
    ).not.toThrow()
    expect(installTimezone()).toBe(before)
  })
})

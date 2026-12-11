import { afterEach, describe, expect, it, vi } from 'vitest'
import { installTimezone, setTimezoneOverride } from '../src/env.js'
import { applyStoredTimezone } from '../src/hosted/timezone.js'

describe('applyStoredTimezone', () => {
  afterEach(() => setTimezoneOverride(null))

  it('locked with a stored value sets the override', () => {
    const getState = vi.fn(() => 'Europe/Paris')
    applyStoredTimezone({ getState })
    expect(getState).toHaveBeenCalledWith('timezone')
    expect(installTimezone()).toBe('Europe/Paris')
  })

  it('locked without a value leaves the old order', () => {
    const before = installTimezone()
    applyStoredTimezone({ getState: () => null })
    expect(installTimezone()).toBe(before)
  })

  it('unlocked reads the store too, since General settings can set it', () => {
    const getState = vi.fn(() => 'Europe/Paris')
    applyStoredTimezone({ getState })
    expect(getState).toHaveBeenCalledWith('timezone')
    expect(installTimezone()).toBe('Europe/Paris')
  })

  it('unlocked without a value leaves the .env order', () => {
    const before = installTimezone()
    applyStoredTimezone({ getState: () => null })
    expect(installTimezone()).toBe(before)
  })

  it('a throwing store is swallowed', () => {
    const before = installTimezone()
    expect(() =>
      applyStoredTimezone({ getState: () => { throw new Error('no table') } }),
    ).not.toThrow()
    expect(installTimezone()).toBe(before)
  })
})

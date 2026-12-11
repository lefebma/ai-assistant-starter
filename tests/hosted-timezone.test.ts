import { afterEach, describe, expect, it, vi } from 'vitest'
import { installTimezone, setTimezoneOverride } from '../src/env.js'
import { applyStoredTimezone } from '../src/hosted/timezone.js'

describe('applyStoredTimezone', () => {
  afterEach(() => setTimezoneOverride(null))

  it('a stored value sets the override', () => {
    const getState = vi.fn(() => 'Europe/Paris')
    applyStoredTimezone({ getState })
    expect(getState).toHaveBeenCalledWith('timezone')
    expect(installTimezone()).toBe('Europe/Paris')
  })

  it('no stored value leaves the old order', () => {
    const before = installTimezone()
    applyStoredTimezone({ getState: () => null })
    expect(installTimezone()).toBe(before)
  })

  it('a stored value applies on an unlocked box too', () => {
    const getState = vi.fn(() => 'Europe/Paris')
    applyStoredTimezone({ getState })
    expect(getState).toHaveBeenCalledWith('timezone')
    expect(installTimezone()).toBe('Europe/Paris')
  })

  it('no stored value on an unlocked box leaves the .env order', () => {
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

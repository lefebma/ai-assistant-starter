import { describe, it, expect } from 'vitest'
import { extractChangelogSection, isManualRelease, manualInSpan, versionsBetween } from '../src/update/changelog.js'

const CHANGELOG = `# Changelog

## Unreleased

## 1.22.0 - 2026-09-04

Context and coverage.

- **Added: reply context.** Details.

## 1.21.0 - 2026-09-02

Voice on a phone.

- **Added: voice picker.**
`

describe('extractChangelogSection', () => {
  it('returns the entry for the requested version, not the first section', () => {
    const out = extractChangelogSection(CHANGELOG, '1.22.0')
    expect(out).toContain('## 1.22.0 - 2026-09-04')
    expect(out).toContain('reply context')
    expect(out).not.toContain('Unreleased')
    expect(out).not.toContain('voice picker')
  })

  it('accepts a leading v', () => {
    expect(extractChangelogSection(CHANGELOG, 'v1.21.0')).toContain('voice picker')
  })

  it('returns null for a version with no entry', () => {
    expect(extractChangelogSection(CHANGELOG, '1.23.0')).toBeNull()
  })

  it('returns null for an entry with an empty body (the Unreleased case)', () => {
    expect(extractChangelogSection(CHANGELOG, 'Unreleased')).toBeNull()
  })

  it('handles the last entry in the file', () => {
    const out = extractChangelogSection(CHANGELOG, '1.21.0')
    expect(out).toContain('## 1.21.0 - 2026-09-02')
    expect(out?.endsWith('- **Added: voice picker.**')).toBe(true)
  })

  it('handles CRLF line endings', () => {
    const out = extractChangelogSection(CHANGELOG.replace(/\n/g, '\r\n'), '1.22.0')
    expect(out).toContain('reply context')
  })
})

describe('isManualRelease with list markers and emphasis (final review fix 5)', () => {
  it('matches a bulleted, bold marker', () => {
    expect(isManualRelease('## 1.2.0\n\n- **Manual update:** run the installer.')).toBe(true)
  })
  it('matches underscore emphasis and a star bullet', () => {
    expect(isManualRelease('## 1.2.0\n\n__Manual update__ needed.')).toBe(true)
    expect(isManualRelease('## 1.2.0\n\n* _manual update_ needed.')).toBe(true)
  })
  it('still ignores a mid-sentence mention', () => {
    expect(isManualRelease('## 1.2.0\n\n- No manual update needed this time.')).toBe(false)
  })
})

describe('manualInSpan (every release from current, exclusive, to latest)', () => {
  const log = (mid: string) => `# Changelog\n\n## Unreleased\n\n## 1.105.0 - 2026-12-12\n\n- Newest.\n\n## 1.104.0 - 2026-12-10\n\n${mid}\n\n## 1.103.0 - 2026-12-09\n\n- **Manual update:** old, already installed.\n`
  it('is true when a skipped release is manual even though the target is not', () => {
    expect(manualInSpan(log('- **Manual update:** moves the store.'), '1.103.0', '1.105.0')).toBe(true)
  })
  it('is false when nothing in the span is manual (the current release does not count)', () => {
    expect(manualInSpan(log('- Plain change.'), '1.103.0', '1.105.0')).toBe(false)
  })
  it('is null when the text is missing, the target has no section, or a section in the span is empty', () => {
    expect(manualInSpan(null, '1.103.0', '1.105.0')).toBeNull()
    expect(manualInSpan(log('- Plain change.'), '1.103.0', '1.106.0')).toBeNull()
    expect(manualInSpan(log(''), '1.103.0', '1.105.0')).toBeNull()
  })
  it('versionsBetween lives here and is newest first', () => {
    expect(versionsBetween(log('- x'), '1.103.0', '1.105.0')).toEqual(['1.105.0', '1.104.0'])
  })
})

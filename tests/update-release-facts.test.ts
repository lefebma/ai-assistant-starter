import { describe, it, expect } from 'vitest'
import { isManualRelease, userFacingBullets } from '../src/update/changelog.js'
import { latestReleaseInfo } from '../src/updater.js'

function stub(body: unknown, ok = true): typeof fetch {
  return (async () => ({ ok, status: ok ? 200 : 500, json: async () => body })) as unknown as typeof fetch
}

describe('isManualRelease', () => {
  it('detects the marker with emphasis', () => {
    expect(isManualRelease('## 1.2.0\n\n**Manual update:** moves the store')).toBe(true)
  })
  it('detects a bare marker', () => {
    expect(isManualRelease('## 1.2.0\n\nManual update')).toBe(true)
  })
  it('ignores the phrase mid sentence', () => {
    expect(isManualRelease('## 1.2.0\n\n- Now manual updates are never needed')).toBe(false)
  })
  it('is false for null', () => {
    expect(isManualRelease(null)).toBe(false)
  })
})

describe('userFacingBullets', () => {
  it('returns at most max top-level bullets and skips nested ones', () => {
    const lines = ['## 1.2.0', '']
    for (let i = 1; i <= 8; i++) {
      lines.push(i % 2 ? `- **Item ${i}** text` : `* Item ${i}`)
      lines.push(`  - nested ${i}`)
    }
    const out = userFacingBullets(lines.join('\n'), 6)
    expect(out).toHaveLength(6)
    expect(out[0]).toBe('**Item 1** text')
    expect(out[1]).toBe('Item 2')
    expect(out.some((b) => b.includes('nested'))).toBe(false)
  })
  it('returns [] for null', () => {
    expect(userFacingBullets(null, 6)).toEqual([])
  })
})

describe('latestReleaseInfo', () => {
  it('returns published time as epoch ms', async () => {
    const r = await latestReleaseInfo(stub({ tag_name: 'v1.2.3', published_at: '2026-12-01T10:00:00Z' }))
    expect(r).toEqual({ tag: 'v1.2.3', publishedAt: Date.parse('2026-12-01T10:00:00Z') })
  })
  it('gives null when absent or unparsable', async () => {
    expect((await latestReleaseInfo(stub({ tag_name: 'v1.2.3' }))).publishedAt).toBeNull()
    expect((await latestReleaseInfo(stub({ tag_name: 'v1.2.3', published_at: 'nope' }))).publishedAt).toBeNull()
  })
  it('still rejects a non plain tag', async () => {
    await expect(latestReleaseInfo(stub({ tag_name: 'v1.2.3-beta' }))).rejects.toThrow()
  })
})

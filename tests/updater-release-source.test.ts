/**
 * Card #308 final review I2: on the locked layout root installs the latest
 * GitHub release (releases/latest/download/havn-src.tar.gz), so "update
 * available" and the notes shown must come from that release, not from main.
 * Old layout and desktop installs keep reading main.
 */
import { describe, expect, it } from 'vitest'
import { checkForUpdate, getChangelog, getChangelogText, getCurrentVersion } from '../src/updater.js'

type Call = { url: string }
function fakeFetch(routes: Record<string, { status?: number; body: string }>) {
  const calls: Call[] = []
  const f = (async (input: string | URL) => {
    const url = String(input)
    calls.push({ url })
    const r = routes[url]
    if (!r) return new Response('not found', { status: 404 })
    return new Response(r.body, { status: r.status ?? 200 })
  }) as typeof fetch
  return { f, calls }
}

const API_LATEST = 'https://api.github.com/repos/lefebma/ai-assistant-starter/releases/latest'
const RAW = 'https://raw.githubusercontent.com/lefebma/ai-assistant-starter'
const noSave = () => {}

describe('checkForUpdate', () => {
  it('on the locked layout reads VERSION from the latest release tag, not main', async () => {
    const { f, calls } = fakeFetch({
      [API_LATEST]: { body: JSON.stringify({ tag_name: 'v99.1.0' }) },
      [`${RAW}/v99.1.0/VERSION`]: { body: '99.1.0\n' },
      [`${RAW}/main/VERSION`]: { body: '99.2.0\n' },
    })
    const s = await checkForUpdate(false, { locked: true, fetch: f, save: noSave })
    expect(s.latestVersion).toBe('99.1.0')
    expect(s.updateAvailable).toBe(true)
    expect(calls.map((c) => c.url)).not.toContain(`${RAW}/main/VERSION`)
  })

  it('on the locked layout says nothing is available when main is ahead of the release', async () => {
    const current = getCurrentVersion()
    const { f } = fakeFetch({
      [API_LATEST]: { body: JSON.stringify({ tag_name: `v${current}` }) },
      [`${RAW}/v${current}/VERSION`]: { body: `${current}\n` },
      [`${RAW}/main/VERSION`]: { body: '99.2.0\n' },
    })
    const s = await checkForUpdate(false, { locked: true, fetch: f, save: noSave })
    expect(s.latestVersion).toBe(current)
    expect(s.updateAvailable).toBe(false)
  })

  it('on the locked layout refuses a tag that is not a plain version', async () => {
    const { f, calls } = fakeFetch({ [API_LATEST]: { body: JSON.stringify({ tag_name: '../main' }) } })
    const s = await checkForUpdate(false, { locked: true, fetch: f, save: noSave })
    expect(s.latestVersion).toBeNull()
    expect(s.updateAvailable).toBe(false)
    expect(calls).toHaveLength(1)
  })

  it('elsewhere reads main as before', async () => {
    const { f, calls } = fakeFetch({ [`${RAW}/main/VERSION`]: { body: '99.2.0\n' } })
    const s = await checkForUpdate(false, { locked: false, fetch: f, save: noSave })
    expect(s.latestVersion).toBe('99.2.0')
    expect(calls.map((c) => c.url)).toEqual([`${RAW}/main/VERSION`])
  })
})

describe('getChangelog', () => {
  const log = (v: string, text: string) => `# Changelog\n\n## ${v} - 2026-11-29\n\n${text}\n`
  it('on the locked layout reads CHANGELOG.md at the release tag', async () => {
    const { f, calls } = fakeFetch({
      [`${RAW}/v99.1.0/CHANGELOG.md`]: { body: log('99.1.0', '- from the tag') },
      [`${RAW}/main/CHANGELOG.md`]: { body: log('99.1.0', '- from main') },
    })
    expect(await getChangelog('99.1.0', { locked: true, fetch: f })).toContain('from the tag')
    expect(calls.map((c) => c.url)).not.toContain(`${RAW}/main/CHANGELOG.md`)
  })

  it('elsewhere reads main as before', async () => {
    const { f } = fakeFetch({ [`${RAW}/main/CHANGELOG.md`]: { body: log('99.1.0', '- from main') } })
    expect(await getChangelog('99.1.0', { locked: false, fetch: f })).toContain('from main')
  })
})

describe('getChangelogText (manual-update gate)', () => {
  it("reads the whole CHANGELOG.md at the release's tag", async () => {
    const { f, calls } = fakeFetch({ [`${RAW}/v99.1.0/CHANGELOG.md`]: { body: '## 99.1.0\n\n- x\n' } })
    expect(await getChangelogText('99.1.0', { fetch: f })).toBe('## 99.1.0\n\n- x\n')
    expect(calls.map((c) => c.url)).toEqual([`${RAW}/v99.1.0/CHANGELOG.md`])
  })
  it('is null when the fetch fails, and never falls back to the release body', async () => {
    const { f, calls } = fakeFetch({
      'https://api.github.com/repos/lefebma/ai-assistant-starter/releases/tags/v99.1.0': { body: JSON.stringify({ body: 'Manual update? no' }) },
    })
    expect(await getChangelogText('99.1.0', { fetch: f })).toBeNull()
    expect(calls.some((c) => c.url.includes('/releases/'))).toBe(false)
  })
  it('refuses a version that is not plain', async () => {
    const { f, calls } = fakeFetch({})
    expect(await getChangelogText('main', { fetch: f })).toBeNull()
    expect(calls).toEqual([])
  })
})

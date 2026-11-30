import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const file = join(__dirname, '..', '.github', 'workflows', 'release-assets.yml')
const text = readFileSync(file, 'utf-8')

describe('release-assets workflow', () => {
  it('runs on a published release and can be backfilled by hand', () => {
    expect(text).toMatch(/^\s{2}release:\s*\n\s{4}types:\s*\[published\]/m)
    expect(text).toMatch(/^\s{2}workflow_dispatch:\s*\n\s{4}inputs:\s*\n\s{6}tag:\s*\n(?:\s{8}.*\n)*?\s{8}required:\s*true/m)
  })

  it('grants contents: write', () => {
    expect(text).toMatch(/permissions:\s*\n\s+contents:\s*write/)
  })

  it('checks out the release tag', () => {
    expect(text).toMatch(/uses:\s*actions\/checkout@v4/)
    expect(text).toMatch(/ref:\s*\$\{\{\s*inputs\.tag\s*\|\|\s*github\.event\.release\.tag_name\s*\}\}/)
  })

  it('builds the tarball with git archive and the havn-src/ prefix', () => {
    expect(text).toMatch(/git archive --format=tar\.gz --prefix=havn-src\/ "\$TAG" -o havn-src\.tar\.gz/)
    expect(text).toMatch(/sha256sum havn-src\.tar\.gz > havn-src\.tar\.gz\.sha256/)
  })

  it('uploads both assets with --clobber', () => {
    expect(text).toMatch(/gh release upload "\$TAG" havn-src\.tar\.gz havn-src\.tar\.gz\.sha256 --clobber/)
    expect(text).toMatch(/GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/)
  })

  it('never interpolates expressions inside run scripts', () => {
    const lines = text.split('\n')
    let inRun = false
    let indent = 0
    for (const line of lines) {
      const m = line.match(/^(\s*)(?:- )?run:\s*(\|?)/)
      if (m) {
        inRun = m[2] === '|'
        indent = m[1].length
        if (!inRun) expect(line).not.toContain('${{')
        continue
      }
      if (inRun) {
        const cur = line.match(/^(\s*)/)![1].length
        if (line.trim() && cur <= indent) inRun = false
        else expect(line).not.toContain('${{')
      }
    }
  })

  it('contains no em dashes', () => {
    expect(text).not.toContain('—')
  })
})

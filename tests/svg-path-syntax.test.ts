import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// A doubled command letter ("MM16 10") is invalid path data: the browser logs
// "Error: <path> attribute d: Expected number" on every load and drops the
// whole path, so the sidebar chevron never drew.
const DIR = fileURLToPath(new URL('../public/app/', import.meta.url))

describe('inline svg paths in the web app', () => {
  for (const f of readdirSync(DIR).filter((n) => n.endsWith('.html'))) {
    it(`${f} has no doubled path commands`, () => {
      const html = readFileSync(join(DIR, f), 'utf-8')
      const bad = [...html.matchAll(/<path[^>]*\sd="([^"]*)"/g)].map((m) => m[1]).filter((d) => /[MmLlHhVvCcSsQqTtAa]\s*[MmLlHhVvCcSsQqTtAa]/.test(d))
      expect(bad).toEqual([])
    })
  }
})

import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Suites run in parallel workers. A port drawn from a hand-assigned band can
// collide with another suite (card #311), and a fetch to a port someone else
// owns still answers, so the failure looks like a wrong status, not a bind
// error. Start the server on port 0 (tests/helpers/free-port.ts) instead.
describe('HTTP test suites', () => {
  it('never start the server on a fixed or random-band port', () => {
    const dir = new URL('.', import.meta.url).pathname
    const offenders: string[] = []
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.test.ts') && n !== 'no-fixed-test-ports.test.ts')) {
      const src = readFileSync(join(dir, f), 'utf-8')
      if (/Math\.floor\(Math\.random\(\) \* \d+\)/.test(src) && /startHttpServer\(/.test(src)) offenders.push(f)
      if (/startHttpServer\(\s*\d{3,}\s*\)/.test(src)) offenders.push(f)
    }
    expect([...new Set(offenders)]).toEqual([])
  })
})

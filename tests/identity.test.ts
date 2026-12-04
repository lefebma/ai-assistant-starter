import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { identity } from '../src/identity.js'

let dir: string
let prev: string | undefined
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'identity-'))
  prev = process.env.ASSISTANT_NAME
  delete process.env.ASSISTANT_NAME
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  if (prev === undefined) delete process.env.ASSISTANT_NAME
  else process.env.ASSISTANT_NAME = prev
})

describe('identity', () => {
  it('prefers ASSISTANT_NAME from the environment', () => {
    process.env.ASSISTANT_NAME = 'Joy Assistant'
    expect(identity(dir).assistant).toBe('Joy Assistant')
  })

  it('reads the assistant name from PERSONALITY.md', () => {
    writeFileSync(join(dir, 'PERSONALITY.md'), 'Your name is Nami. Be kind.\n')
    expect(identity(dir).assistant).toBe('Nami')
  })

  it('falls back to Assistant', () => {
    expect(identity(dir).assistant).toBe('Assistant')
  })
})

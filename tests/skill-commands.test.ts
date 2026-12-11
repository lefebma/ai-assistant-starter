/**
 * Every command a shipped skill tells the assistant to run must be able to
 * run. The apollo and wordpress skills said `bash <script>.mjs`, and bash
 * cannot read JavaScript, so every lookup and draft failed with a syntax error.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listSkillFiles } from '../src/skills/refresh.js'

const TEMPLATES = resolve(import.meta.dirname, '..', 'templates', 'skills')

const texts = listSkillFiles(TEMPLATES)
  .filter((f) => /\.(md|json)$/.test(f))
  .map((f) => [f, readFileSync(join(TEMPLATES, f), 'utf-8')] as const)

describe('commands in shipped skills', () => {
  it('start JavaScript with node, never with a shell', () => {
    const wrong = texts.flatMap(([file, text]) =>
      [...text.matchAll(/\b(?:bash|sh|zsh)\s+\S+\.(?:m?js|cjs|ts)\b/g)].map((m) => `${file}: ${m[0]}`)
    )
    expect(wrong).toEqual([])
  })

  it('start Python with python3, never with a shell', () => {
    const wrong = texts.flatMap(([file, text]) =>
      [...text.matchAll(/\b(?:bash|sh|zsh)\s+\S+\.py\b/g)].map((m) => `${file}: ${m[0]}`)
    )
    expect(wrong).toEqual([])
  })
})

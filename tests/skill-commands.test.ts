/**
 * Every command a shipped skill tells the assistant to run must be able to
 * run. The apollo and wordpress skills said `bash <script>.mjs`, and bash
 * cannot read JavaScript, so every lookup and draft failed with a syntax error.
 * Others named a script with no interpreter, or one that could not start.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listSkillFiles } from '../src/skills/refresh.js'

const TEMPLATES = resolve(import.meta.dirname, '..', 'templates', 'skills')

const texts = listSkillFiles(TEMPLATES)
  .filter((f) => /\.(md|json)$/.test(f))
  .map((f) => [f, readFileSync(join(TEMPLATES, f), 'utf-8')] as const)

/** Commands as the shell sees them: continuation lines joined. */
const commandLines = (text: string): string[] => text.replace(/\\\n\s*/g, ' ').split('\n')
const SCRIPT = /(?:\{\{PROJECT_PATH\}\}\/|~\/[^\s`]*?)?skills\/([\w-]+)\/([\w./-]+\.(?:mjs|cjs|js|py))(?![\w.])/g

describe('commands in shipped skills', () => {
  it('name an interpreter for every script they run', () => {
    const wrong: string[] = []
    for (const [file, text] of texts) {
      for (const line of commandLines(text)) {
        for (const m of line.matchAll(SCRIPT)) {
          const tokens = line.slice(0, m.index).trim().split(/\s+/).filter(Boolean)
          // Drop VAR=value prefixes (values may be quoted and hold spaces).
          const before = line.slice(0, m.index).replace(/(?:^|\s)\w+=(?:"[^"]*"|'[^']*'|\S*)/g, ' ').trim().split(/\s+/).filter(Boolean)
          const last = before.at(-1)
          if (tokens.length > 0 && last === undefined) continue
          if (last === undefined || ['bash', 'sh', 'zsh', '|', '&&', ';', '```bash'].includes(last)) wrong.push(`${file}: ${line.trim()}`)
        }
      }
    }
    expect(wrong).toEqual([])
  })

  it('run scripts that ship with the skill', () => {
    const missing = texts.flatMap(([file, text]) =>
      [...text.matchAll(SCRIPT)]
        .filter(([, id, rest]) => !existsSync(join(TEMPLATES, id, rest)))
        .map(([path]) => `${file}: ${path}`)
    )
    expect(missing).toEqual([])
  })

  it('point at the assistant folder, never at the Claude skills folder', () => {
    expect(texts.filter(([, text]) => text.includes('~/.claude/skills/')).map(([file]) => file)).toEqual([])
  })

  it('can start every JavaScript file inside an install (package.json says "type": "module")', () => {
    const cjs = listSkillFiles(TEMPLATES).filter((f) => f.endsWith('.js'))
    const wrong = cjs.filter((f) => /\brequire\(/.test(readFileSync(join(TEMPLATES, f), 'utf-8')))
    expect(wrong).toEqual([])
  })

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

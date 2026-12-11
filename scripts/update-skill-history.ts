/**
 * Records the current templates/skills in templates/skill-history.json, which
 * is how an update tells an untouched skill from an edited one
 * (src/skills/refresh.ts). Run after changing anything under templates/skills:
 *
 *   npm run skill-history
 *
 * `--from-git` rebuilds the file from every commit that touched a skill. It
 * was used once to create it.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROJECT_ROOT } from '../src/env.js'
import { listSkillFiles, type SkillHistory, type SkillVersion } from '../src/skills/refresh.js'
import { normalizeEol } from '../src/skills/template-match.js'

/** Add one version of a skill, unless it is already the latest recorded. */
export function recordVersion(history: SkillHistory, id: string, files: Record<string, string>): boolean {
  const version: SkillVersion = {}
  for (const file of Object.keys(files).sort()) {
    const text = normalizeEol(files[file])
    const key = createHash('sha256').update(text).digest('hex').slice(0, 16)
    history.texts[key] = text
    version[file] = key
  }
  const versions = (history.skills[id] ??= [])
  if (versions.some((v) => JSON.stringify(v) === JSON.stringify(version))) return false
  versions.push(version)
  return true
}

export function recordCurrent(history: SkillHistory, templates: string): string[] {
  const added: string[] = []
  for (const entry of readdirSync(templates, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join(templates, entry.name)
    const files = Object.fromEntries(listSkillFiles(dir).map((f) => [f, readFileSync(join(dir, f), 'utf-8')]))
    if (recordVersion(history, entry.name, files)) added.push(entry.name)
  }
  return added
}

function fromGit(): SkillHistory {
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: PROJECT_ROOT, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 })
  const history: SkillHistory = { version: 1, texts: {}, skills: {} }
  for (const commit of git('log', '--reverse', '--format=%H', '--', 'templates/skills').split('\n').filter(Boolean)) {
    const skills: Record<string, Record<string, string>> = {}
    for (const path of git('ls-tree', '-r', '--name-only', commit, 'templates/skills/').split('\n').filter(Boolean)) {
      const [, , id, ...rest] = path.split('/')
      if (rest.length === 0) continue
      ;(skills[id] ??= {})[rest.join('/')] = git('show', `${commit}:${path}`)
    }
    for (const [id, files] of Object.entries(skills)) recordVersion(history, id, files)
  }
  return history
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const path = resolve(PROJECT_ROOT, 'templates', 'skill-history.json')
  const history =
    process.argv.includes('--from-git') || !existsSync(path)
      ? fromGit()
      : (JSON.parse(readFileSync(path, 'utf-8')) as SkillHistory)
  const added = recordCurrent(history, resolve(PROJECT_ROOT, 'templates', 'skills'))
  writeFileSync(path, JSON.stringify(history, null, 1) + '\n')
  console.log(added.length > 0 ? `Recorded new versions of: ${added.join(', ')}` : 'Nothing new to record.')
}

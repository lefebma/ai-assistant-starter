/**
 * Brings installed skills up to the version this release ships, as long as
 * nobody edited them.
 *
 * skills/ belongs to the owner, so updates never replace it. That also meant a
 * correction to a skill we ship reached new installs only. Every version of
 * every shipped skill is kept in templates/skill-history.json (written by
 * scripts/update-skill-history.ts). An installed skill that matches one of
 * them exactly, apart from the values setup filled in, is still ours to
 * update. Anything else is the owner's and is left alone, whole: one changed
 * file keeps the entire skill as it is.
 *
 * Runs on bot startup only. During an update the old version's code is still
 * the one running, and an update that rolls back must not leave newer skills
 * behind.
 */
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { logger } from '../logger.js'
import { PROJECT_ROOT } from '../env.js'
import { extractOwnerName } from './sync.js'
import { fillTemplate, matchTemplate, normalizeEol, type Bindings, type MatchContext } from './template-match.js'

/** One shipped version of a skill: file path inside it -> id in `texts`. */
export type SkillVersion = Record<string, string>

export interface SkillHistory {
  version: 1
  texts: Record<string, string>
  /** Oldest first. */
  skills: Record<string, SkillVersion[]>
}

export interface RefreshResult {
  refreshed: string[]
  /** Differ from every version we shipped, so left as they are. */
  edited: string[]
  /** Untouched, but today's version asks for an answer this one never held. */
  needSetup: string[]
  errors: string[]
}

export interface RefreshOptions {
  root?: string
  ownerName?: string
}

const SECONDARY = '-secondary'

/** Files under a skill, relative with forward slashes. */
export function listSkillFiles(dir: string, prefix = ''): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store' || entry.name === '__pycache__') continue
    const rel = prefix + entry.name
    if (entry.isDirectory()) out.push(...listSkillFiles(join(dir, entry.name), `${rel}/`))
    else if (entry.isFile()) out.push(rel)
  }
  return out.sort()
}

/**
 * A second mailbox is the same skill installed twice, its manifest renamed so
 * the two do not collide (buildSkillPlan in src/setup/plan.ts). Same rename
 * here, so the copy is recognised and stays a second mailbox.
 */
function asInstalled(file: string, text: string, id: string, templateId: string): string {
  if (id === templateId || file !== 'manifest.json') return text
  return text
    .replace(`"id": "${templateId}"`, `"id": "${id}"`)
    .replace(/"name": "([^"]*)"/, '"name": "$1 (secondary)"')
}

function loadHistory(root: string): SkillHistory | null {
  const path = resolve(root, 'templates', 'skill-history.json')
  if (!existsSync(path)) return null
  const parsed = JSON.parse(readFileSync(path, 'utf-8')) as SkillHistory
  if (parsed.version !== 1 || !parsed.texts || !parsed.skills) return null
  return parsed
}

function matchContext(root: string, ownerName: string): MatchContext {
  const real = realpathSync(root)
  return {
    ownerNames: [...new Set([ownerName, 'User'])],
    // A box moved to another folder keeps the old path as a link to the new one.
    isThisInstall: (path) => {
      try {
        return realpathSync(path) === real
      } catch {
        return false
      }
    },
  }
}

/** A regular file reached without following a link, or undefined. */
function readOwn(dir: string, file: string): string | undefined {
  let at = dir
  for (const part of file.split('/')) {
    at = join(at, part)
    const st = lstatSync(at, { throwIfNoEntry: false })
    if (!st || st.isSymbolicLink()) return undefined
  }
  return statSync(at).isFile() ? readFileSync(at, 'utf-8') : undefined
}

/** The values a shipped version was filled with to make what is in `dir`, or null. */
function matchVersion(
  files: Array<[string, string]>,
  dir: string,
  ctx: MatchContext
): Bindings | null {
  const values: Bindings = {}
  for (const [file, template] of files) {
    const text = readOwn(dir, file)
    if (text === undefined) return null
    const found = matchTemplate(template, text, ctx)
    if (!found) return null
    for (const [name, value] of Object.entries(found)) {
      if (values[name] !== undefined && values[name] !== value) return null
      values[name] = value
    }
  }
  return values
}

/** Replace a file in one step, keeping its permissions. */
function replaceFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const mode = statSync(path, { throwIfNoEntry: false })?.mode
  const tmp = `${path}.refresh-tmp`
  try {
    writeFileSync(tmp, text, mode === undefined ? {} : { mode: mode & 0o777 })
    renameSync(tmp, path)
  } finally {
    rmSync(tmp, { force: true })
  }
}

function refreshOne(
  id: string,
  templateId: string,
  root: string,
  history: SkillHistory,
  ctx: MatchContext,
  ownerName: string
): 'refreshed' | 'current' | 'edited' | 'needSetup' {
  const dir = resolve(root, 'skills', id)
  const templateDir = resolve(root, 'templates', 'skills', templateId)
  const template = (file: string, text: string): string => asInstalled(file, text, id, templateId)

  const shipped = listSkillFiles(templateDir).map((file): [string, string] => [
    file,
    template(file, readFileSync(join(templateDir, file), 'utf-8')),
  ])
  if (matchVersion(shipped, dir, ctx)) return 'current'

  // Newest first: where two versions could both match, the newer is the one to trust.
  for (const version of [...history.skills[templateId]].reverse()) {
    const old = Object.entries(version).map(([file, text]): [string, string] => [file, template(file, history.texts[text])])
    const values = matchVersion(old, dir, ctx)
    if (!values) continue

    const next = new Map<string, string>()
    for (const [file, text] of shipped) {
      // A file we are adding, where the owner already has one of their own.
      if (!(file in version) && lstatSync(join(dir, file), { throwIfNoEntry: false })) return 'edited'
      // Forward slashes: they work on Windows too, and these land in JSON.
      const filled = fillTemplate(text, { ...values, OWNER_NAME: ownerName, PROJECT_PATH: root.replace(/\\/g, '/') })
      if (filled === null) return 'needSetup'
      next.set(file, filled)
    }

    const backup = resolve(root, 'store', 'skill-backups', id)
    rmSync(backup, { recursive: true, force: true })
    for (const file of Object.keys(version)) {
      mkdirSync(dirname(join(backup, file)), { recursive: true })
      copyFileSync(join(dir, file), join(backup, file))
    }
    try {
      for (const [file, text] of next) {
        if (normalizeEol(readOwn(dir, file) ?? '') !== normalizeEol(text)) replaceFile(join(dir, file), text)
      }
      for (const file of Object.keys(version)) {
        if (!next.has(file)) rmSync(join(dir, file), { force: true })
      }
    } catch (err) {
      for (const file of next.keys()) if (!(file in version)) rmSync(join(dir, file), { force: true })
      for (const file of Object.keys(version)) copyFileSync(join(backup, file), join(dir, file))
      throw err
    }
    return 'refreshed'
  }
  return 'edited'
}

export function refreshUneditedSkills(options: RefreshOptions = {}): RefreshResult {
  const root = options.root ?? PROJECT_ROOT
  const result: RefreshResult = { refreshed: [], edited: [], needSetup: [], errors: [] }
  const skillsRoot = resolve(root, 'skills')
  const history = loadHistory(root)
  if (!history || !existsSync(skillsRoot)) return result

  const ownerName = options.ownerName ?? extractOwnerName()
  const ctx = matchContext(root, ownerName)

  for (const entry of readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const id = entry.name
    const templateId = history.skills[id] ? id : id.endsWith(SECONDARY) ? id.slice(0, -SECONDARY.length) : id
    // Not one of ours, or one we no longer ship.
    if (!Object.hasOwn(history.skills, templateId)) continue
    if (!existsSync(resolve(root, 'templates', 'skills', templateId))) continue
    try {
      const outcome = refreshOne(id, templateId, root, history, ctx, ownerName)
      if (outcome === 'refreshed') result.refreshed.push(id)
      if (outcome === 'edited') result.edited.push(id)
      if (outcome === 'needSetup') result.needSetup.push(id)
    } catch (err) {
      result.errors.push(`${id}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (result.refreshed.length > 0) logger.info({ skills: result.refreshed }, 'updated skills nobody had edited')
  if (result.edited.length > 0) logger.info({ skills: result.edited }, 'skills differ from every shipped version, left as they are')
  if (result.needSetup.length > 0) logger.info({ skills: result.needSetup }, 'skills need setup run again to get their new version')
  return result
}

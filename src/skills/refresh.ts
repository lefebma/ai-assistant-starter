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
 * Runs a few minutes after the assistant starts (REFRESH_DELAY_MS), never
 * during the update itself: a hosted box puts the old version back when the
 * new one does not stay up for its first minute and a half, and that must not
 * leave newer skills behind.
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { logger } from '../logger.js'
import { PROJECT_ROOT } from '../env.js'
import { weatherHome } from '../setup/plan.js'
import { loadSetupAnswers, type SavedSetup } from '../setup/saved.js'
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
  /** Seam for tests that need a write to fail. */
  write?: (path: string, text: string, mode?: number) => void
}

/** Past havn-root's HEALTH_GIVE_UP_MS (90 s), with room for a slow start. */
export const REFRESH_DELAY_MS = 3 * 60_000

/** The skills setup installs a second time, for a second mailbox. */
const SECOND_MAILBOX: Record<string, string> = { 'gmail-secondary': 'gmail', 'outlook-secondary': 'outlook' }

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
export function asInstalled(file: string, text: string, id: string, templateId: string): string {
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

/** What setup was told, for the placeholders it fills. The defaults it offers count too. */
function knownValues(saved: SavedSetup | null): Record<string, string[]> {
  const texts = (...values: unknown[]): string[] => values.filter((v): v is string => typeof v === 'string' && v !== '')
  const home =
    typeof saved?.city === 'string' ? weatherHome({ city: saved.city, latitude: saved.latitude ?? '', longitude: saved.longitude ?? '' }) : undefined
  return {
    OWNER_BIO: texts(saved?.ownerBio),
    EMAIL_ADDRESS: texts(saved?.gmailAddress, saved?.gmailAddress2, saved?.outlookAddress, saved?.outlookAddress2),
    WP_SITE_URL: texts(saved?.skillConfig?.wpSiteUrl),
    WP_USERNAME: texts(saved?.skillConfig?.wpUsername),
    OBSIDIAN_VAULT_PATH: texts(saved?.skillConfig?.obsidianVaultPath, '~/Documents/Knowledge'),
    WEATHER_HOME: texts(home),
  }
}

function matchContext(root: string, ownerName: string): MatchContext {
  const real = realpathSync(root)
  const saved = loadSetupAnswers(root)
  const savedName = typeof saved?.ownerName === 'string' ? saved.ownerName : ''
  return {
    ownerNames: [...new Set([ownerName, savedName, 'User'])].filter(Boolean),
    known: knownValues(saved),
    isFolder: (path) =>
      statSync(path.replace(/^~(?=[\\/]|$)/, homedir()), { throwIfNoEntry: false })?.isDirectory() ?? false,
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

/** Whether a new file can go there without crossing a link or a file of the owner's. */
function isFree(dir: string, file: string): boolean {
  const parts = file.split('/')
  let at = dir
  for (const part of parts.slice(0, -1)) {
    at = join(at, part)
    const st = lstatSync(at, { throwIfNoEntry: false })
    if (!st) return true
    if (!st.isDirectory()) return false
  }
  return !lstatSync(join(dir, file), { throwIfNoEntry: false })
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
      // Blank in one file only: that file had no answer to fill in.
      if (values[name] && value && values[name] !== value) return null
      values[name] ||= value
    }
  }
  return values
}

/** Replace a file in one step. The temporary name is new, so nothing of the owner's is in its way. */
function replaceFile(path: string, text: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`
  try {
    // wx: create it or fail, never write through something already there.
    writeFileSync(tmp, text, { flag: 'wx' })
    if (mode !== undefined) chmodSync(tmp, mode & 0o777)
    renameSync(tmp, path)
  } finally {
    rmSync(tmp, { force: true })
  }
}

/** What a refresh in progress is changing, so one that was cut off can be undone. */
interface Journal {
  /** null for a file that was not there before, or is not there after. */
  files: Record<string, { before: string | null; after: string | null }>
}

const backupDir = (root: string, id: string): string => resolve(root, 'store', 'skill-backups', id)
const journalPath = (root: string, id: string): string => resolve(root, 'store', 'skill-backups', `${id}.in-progress.json`)
/** The journal of the last refresh that finished. */
const donePath = (root: string, id: string): string => resolve(root, 'store', 'skill-backups', `${id}.done.json`)

/** Put a skill back as the journal found it, and forget the attempt. */
function undo(root: string, id: string, journal: Journal): void {
  const dir = resolve(root, 'skills', id)
  for (const [file, { before }] of Object.entries(journal.files)) {
    const path = join(dir, file)
    if (before === null) rmSync(path, { force: true })
    else if (readOwn(dir, file) !== before) replaceFile(path, before, statSync(path, { throwIfNoEntry: false })?.mode)
  }
  rmSync(backupDir(root, id), { recursive: true, force: true })
  rmSync(journalPath(root, id), { force: true })
}

/** Undo a refresh the machine died in, unless someone changed the skill since. */
function recover(root: string, id: string): void {
  const path = journalPath(root, id)
  if (!existsSync(path)) return
  let journal: Journal
  try {
    journal = JSON.parse(readFileSync(path, 'utf-8')) as Journal
  } catch {
    // Cut off while writing the journal itself, before any skill file changed.
    rmSync(backupDir(root, id), { recursive: true, force: true })
    rmSync(path, { force: true })
    return
  }
  const dir = resolve(root, 'skills', id)
  const ours = Object.entries(journal.files).every(([file, { before, after }]) => {
    const now = readOwn(dir, file) ?? null
    return now === before || now === after
  })
  if (ours) undo(root, id, journal)
  else rmSync(path, { force: true })
}

/**
 * True when the owner put back what the last finished refresh replaced: every
 * file it changed reads as before. Files it only added do not count, since
 * copying the backup over does not remove them.
 */
function wasPutBack(root: string, id: string): boolean {
  let done: Journal
  try {
    done = JSON.parse(readFileSync(donePath(root, id), 'utf-8')) as Journal
  } catch {
    return false
  }
  const replaced = Object.entries(done.files).filter(([, { before }]) => before !== null)
  const dir = resolve(root, 'skills', id)
  return replaced.length > 0 && replaced.every(([file, { before }]) => readOwn(dir, file) === before)
}

function refreshOne(
  id: string,
  templateId: string,
  root: string,
  history: SkillHistory,
  ctx: MatchContext,
  ownerName: string,
  write: NonNullable<RefreshOptions['write']>
): 'refreshed' | 'current' | 'edited' | 'needSetup' {
  recover(root, id)
  const dir = resolve(root, 'skills', id)
  const templateDir = resolve(root, 'templates', 'skills', templateId)
  const template = (file: string, text: string): string => asInstalled(file, text, id, templateId)

  const shipped = listSkillFiles(templateDir).map((file): [string, string] => [
    file,
    template(file, readFileSync(join(templateDir, file), 'utf-8')),
  ])
  if (matchVersion(shipped, dir, ctx)) return 'current'
  if (wasPutBack(root, id)) return 'edited'

  // Newest first: where two versions could both match, the newer is the one to trust.
  for (const version of [...history.skills[templateId]].reverse()) {
    const old = Object.entries(version).map(([file, text]): [string, string] => [file, template(file, history.texts[text])])
    const values = matchVersion(old, dir, ctx)
    if (!values) continue

    const next = new Map<string, string>()
    for (const [file, text] of shipped) {
      // A file we are adding, where the owner already has one of their own.
      if (!(file in version) && !isFree(dir, file)) return 'edited'
      // Forward slashes: they work on Windows too, and these land in JSON.
      const filled = fillTemplate(text, { ...values, OWNER_NAME: ownerName, PROJECT_PATH: root.replace(/\\/g, '/') })
      if (filled === null) return 'needSetup'
      next.set(file, filled)
    }

    const journal: Journal = { files: {} }
    for (const file of new Set([...Object.keys(version), ...next.keys()])) {
      const before = readOwn(dir, file) ?? null
      const after = next.get(file) ?? null
      if (before === null || after === null || normalizeEol(before) !== normalizeEol(after)) journal.files[file] = { before, after }
    }
    const backup = backupDir(root, id)
    rmSync(donePath(root, id), { force: true })
    rmSync(backup, { recursive: true, force: true })
    for (const file of Object.keys(version)) replaceFile(join(backup, file), readOwn(dir, file) ?? '', statSync(join(dir, file)).mode)
    replaceFile(journalPath(root, id), JSON.stringify(journal))
    try {
      for (const [file, { after }] of Object.entries(journal.files)) {
        const path = join(dir, file)
        if (after === null) rmSync(path, { force: true })
        else write(path, after, statSync(path, { throwIfNoEntry: false })?.mode ?? statSync(join(templateDir, file)).mode)
      }
    } catch (err) {
      undo(root, id, journal)
      throw err
    }
    renameSync(journalPath(root, id), donePath(root, id))
    return 'refreshed'
  }
  return 'edited'
}

export function refreshUneditedSkills(options: RefreshOptions = {}): RefreshResult {
  const root = options.root ?? PROJECT_ROOT
  const result: RefreshResult = { refreshed: [], edited: [], needSetup: [], errors: [] }
  const skillsRoot = resolve(root, 'skills')
  const history = loadHistory(root)
  // skills/ itself being a link means the owner keeps their skills elsewhere.
  if (!history || !lstatSync(skillsRoot, { throwIfNoEntry: false })?.isDirectory()) return result

  // extractOwnerName() says 'User' when CLAUDE.md was reworded; setup still knows.
  const read = options.ownerName ?? extractOwnerName()
  const ownerName = read === 'User' ? loadSetupAnswers(root)?.ownerName || read : read
  const ctx = matchContext(root, ownerName)

  for (const entry of readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const id = entry.name
    const templateId = Object.hasOwn(SECOND_MAILBOX, id) ? SECOND_MAILBOX[id] : id
    // Not one of ours, or one we no longer ship.
    if (!Object.hasOwn(history.skills, templateId)) continue
    if (!existsSync(resolve(root, 'templates', 'skills', templateId))) continue
    try {
      const outcome = refreshOne(id, templateId, root, history, ctx, ownerName, options.write ?? replaceFile)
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

/**
 * The Gmail and Outlook skills for a mailbox connected with /connect.
 *
 * Those two are filled with an address, so they are not always-on (sync.ts):
 * `npm run setup` copies them when it is given one. Web setup never asks, so a
 * hosted box connected its mailbox and had no skill that could read it. The
 * assistant then tried the IMAP skill and said no account was connected.
 *
 * Same files and fill as setup (emailSkill in src/setup/plan.ts), including
 * the -secondary copy for a second address, so refresh.ts keeps them current.
 * Never changes a skill that is already there; disconnecting a mailbox removes
 * the one installed here, unless the owner edited it.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { logger } from '../logger.js'
import { PROJECT_ROOT } from '../env.js'
import { tokenSecretName } from '../ms/store.js'
import { loadSetupAnswers } from '../setup/saved.js'
import { asInstalled, listSkillFiles } from './refresh.js'
import { fillTemplate, normalizeEol } from './template-match.js'

export type MailSkill = 'gmail' | 'outlook'

export interface MailSkillOptions {
  root?: string
  /** The owner's own skills folder (see loader.ts). */
  userSkills?: string
}

/** The address goes into shell commands and the prompt, and it comes from the provider. */
const ADDRESS = /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/
/** How src/ms/store.ts names a mailbox; every ms-* command takes it as --account. */
const OUTLOOK_LABEL = /^[A-Z0-9]+(_[A-Z0-9]+)+$/

const places = (kind: MailSkill): string[] => [kind, `${kind}-secondary`]

function sameMailbox(kind: MailSkill, a: string, b: string): boolean {
  if (a.toLowerCase() === b.toLowerCase()) return true
  // Outlook commands find a mailbox by its label, whichever way it is written.
  return kind === 'outlook' && /[A-Za-z0-9]/.test(a) && /[A-Za-z0-9]/.test(b) && tokenSecretName(a) === tokenSecretName(b)
}

/** How the skill's text writes this mailbox, or undefined. A longer address containing it does not count. */
function namedAs(kind: MailSkill, dir: string, address: string): string | undefined {
  const path = join(dir, 'SKILL.md')
  if (!existsSync(path)) return undefined
  return readFileSync(path, 'utf-8').split(/[^\w.+@-]+/).find((word) => sameMailbox(kind, word, address))
}

/** Every file of the skill, filled for one mailbox. */
function filled(kind: MailSkill, id: string, address: string, root: string): Map<string, string> {
  const template = resolve(root, 'templates', 'skills', kind)
  // Forward slashes: they work on Windows too, and these land in JSON.
  const values = { EMAIL_ADDRESS: address, PROJECT_PATH: root.replace(/\\/g, '/') }
  const out = new Map<string, string>()
  for (const file of listSkillFiles(template)) {
    const text = fillTemplate(asInstalled(file, readFileSync(join(template, file), 'utf-8'), id, kind), values)
    if (text === null) throw new Error(`the ${kind} skill asks for more than an address`)
    out.set(file, text)
  }
  return out
}

/**
 * Install the skill for one mailbox. Returns the id it was installed under, or
 * null when the mailbox already has one or both places are taken by others.
 * Throws when it cannot be installed, so the owner is not told mail works.
 */
export function installMailSkill(kind: MailSkill, address: string, options: MailSkillOptions = {}): string | null {
  const root = options.root ?? PROJECT_ROOT
  const userSkills = options.userSkills ?? resolve(homedir(), '.ai-assistant', 'skills')
  if (!ADDRESS.test(address) && !(kind === 'outlook' && OUTLOOK_LABEL.test(address))) {
    throw new Error('the address has characters the mail commands cannot take')
  }
  const skills = resolve(root, 'skills')
  const folders = (id: string): string[] => [join(skills, id), join(userSkills, id)]
  if (places(kind).some((id) => folders(id).some((dir) => namedAs(kind, dir, address)))) return null
  // One in the owner's own folder counts as taken: ours would replace it when loaded.
  const id = places(kind).find((i) => !folders(i).some((dir) => existsSync(dir)))
  if (!id) {
    logger.info({ kind }, 'a connected mailbox has no skill of its own: both places are taken')
    return null
  }

  // Written elsewhere, then moved in whole: the loader never sees half of one.
  const staging = resolve(root, 'store', `skill-install-${randomBytes(6).toString('hex')}`)
  try {
    for (const [file, text] of filled(kind, id, address, root)) {
      mkdirSync(dirname(join(staging, file)), { recursive: true })
      writeFileSync(join(staging, file), text)
    }
    mkdirSync(skills, { recursive: true })
    renameSync(staging, join(skills, id))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  logger.info({ skill: id }, 'installed the skill for a connected mailbox')
  return id
}

/**
 * Take a disconnected mailbox's skill away, so the one connected instead gets
 * the main place. Only a copy exactly as installed here: an edited one is the
 * owner's, and an address given to setup may have a sign-in of its own (gog).
 * Returns the id removed, or null.
 */
export function removeMailSkill(kind: MailSkill, address: string, options: MailSkillOptions = {}): string | null {
  const root = options.root ?? PROJECT_ROOT
  const saved = loadSetupAnswers(root)
  const fromSetup = [saved?.gmailAddress, saved?.gmailAddress2, saved?.outlookAddress, saved?.outlookAddress2]
  if (fromSetup.some((a) => typeof a === 'string' && a !== '' && sameMailbox(kind, a, address))) return null
  for (const id of places(kind)) {
    const dir = resolve(root, 'skills', id)
    const name = namedAs(kind, dir, address)
    if (!name) continue
    const files = filled(kind, id, name, root)
    const found = listSkillFiles(dir)
    const untouched = found.length === files.size && found.every((f) => {
      const text = files.get(f)
      return text !== undefined && normalizeEol(text) === normalizeEol(readFileSync(join(dir, f), 'utf-8'))
    })
    if (!untouched) return null
    rmSync(dir, { recursive: true })
    logger.info({ skill: id }, 'removed the skill of a disconnected mailbox')
    return id
  }
  return null
}

/**
 * For mailboxes connected before /connect installed skills. Acts only on a
 * kind with no skill at all; one that is there is the owner's, and its
 * accounts are not even looked up.
 */
export async function repairMailSkills(
  accounts: Record<MailSkill, () => Promise<string[]>>,
  options: MailSkillOptions = {},
): Promise<string[]> {
  const root = options.root ?? PROJECT_ROOT
  const done: string[] = []
  const warn = (kind: MailSkill, err: unknown): void =>
    logger.warn({ kind, err: err instanceof Error ? err.message : 'error' }, 'could not install the skill for a connected mailbox')
  for (const kind of ['gmail', 'outlook'] as const) {
    if (existsSync(resolve(root, 'skills', kind))) continue
    try {
      for (const address of await accounts[kind]()) {
        try {
          const id = installMailSkill(kind, address, options)
          if (id) done.push(id)
        } catch (err) {
          warn(kind, err)
        }
      }
    } catch (err) {
      warn(kind, err)
    }
  }
  return done
}

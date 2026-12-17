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
 * Never changes a skill that is already there.
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { logger } from '../logger.js'
import { PROJECT_ROOT } from '../env.js'
import { asInstalled, listSkillFiles } from './refresh.js'
import { fillTemplate } from './template-match.js'

export type MailSkill = 'gmail' | 'outlook'

/** The address goes into shell commands and the prompt, and it comes from the provider. */
const ADDRESS = /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/

/** Whether the skill's text names this address, not just a longer one containing it. */
function covers(dir: string, address: string): boolean {
  const path = join(dir, 'SKILL.md')
  if (!existsSync(path)) return false
  return readFileSync(path, 'utf-8').toLowerCase().split(/[^\w.+@-]+/).includes(address.toLowerCase())
}

/**
 * Install the skill for one mailbox. Returns the id it was installed under, or
 * null when there was nothing to do: the address is covered, is not one we can
 * write into a command, or both places are taken by other addresses.
 */
export function installMailSkill(kind: MailSkill, address: string, options: { root?: string } = {}): string | null {
  const root = options.root ?? PROJECT_ROOT
  if (!ADDRESS.test(address)) return null
  const skills = resolve(root, 'skills')
  const ids = [kind, `${kind}-secondary`]
  if (ids.some((id) => covers(join(skills, id), address))) return null
  const id = ids.find((i) => !existsSync(join(skills, i)))
  if (!id) return null

  const template = resolve(root, 'templates', 'skills', kind)
  // Forward slashes: they work on Windows too, and these land in JSON.
  const values = { EMAIL_ADDRESS: address, PROJECT_PATH: root.replace(/\\/g, '/') }
  // Written beside skills/, then moved in whole: the loader never sees half of one.
  const staging = resolve(root, 'store', `skill-install-${randomBytes(6).toString('hex')}`)
  try {
    for (const file of listSkillFiles(template)) {
      const text = fillTemplate(asInstalled(file, readFileSync(join(template, file), 'utf-8'), id, kind), values)
      if (text === null) throw new Error(`the ${kind} skill asks for more than an address`)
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
 * For mailboxes connected before /connect installed skills. Acts only on a
 * kind with no skill at all; one that is there is the owner's, and its
 * accounts are not even looked up.
 */
export async function repairMailSkills(
  accounts: Record<MailSkill, () => Promise<string[]>>,
  options: { root?: string } = {},
): Promise<string[]> {
  const root = options.root ?? PROJECT_ROOT
  const done: string[] = []
  for (const kind of ['gmail', 'outlook'] as const) {
    if (existsSync(resolve(root, 'skills', kind))) continue
    try {
      for (const address of await accounts[kind]()) {
        const id = installMailSkill(kind, address, { root })
        if (id) done.push(id)
      }
    } catch (err) {
      logger.warn({ kind, err: err instanceof Error ? err.message : 'error' }, 'could not install the skill for a connected mailbox')
    }
  }
  return done
}

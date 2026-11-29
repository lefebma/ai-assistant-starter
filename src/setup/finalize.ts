/**
 * Writing an install's configuration from a finished set of answers. Shared by
 * the terminal wizard (scripts/setup.ts) and the web setup (src/setup/web), so
 * the two can never write different files for the same answers.
 */
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { onLockedLayout } from '../hosted/layout.js'
import { applyPlan } from './execute.js'
import { saveSetupAnswers } from './saved.js'
import { buildEnvContent, buildSkillPlan, installedSkillsList, type Answers } from './plan.js'

/**
 * Where setup leaves its env on a locked layout. There .env is a symlink to
 * root-owned /etc/havn/havn.env, which the havn user cannot write, so a root
 * step imports this file before the service starts.
 */
export const SETUP_ENV_FILE = 'store/setup-env'

/** True when setup already wrote its env: .env, or on a locked layout also the store file. */
export function setupEnvExists(projectRoot: string, locked: boolean = onLockedLayout(projectRoot)): boolean {
  if (existsSync(resolve(projectRoot, '.env'))) return true
  return locked && existsSync(resolve(projectRoot, SETUP_ENV_FILE))
}

/** Temp file in the same directory, then rename, so root never imports a half-written env. */
function writeEnvAtomic(path: string, content: string): void {
  mkdirSync(resolve(path, '..'), { recursive: true, mode: 0o750 })
  const tmp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, content, { mode: 0o600 })
    renameSync(tmp, path)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
}

/** Platform values the questions collect but the env template leaves blank. */
export interface PlatformCredentials {
  botToken?: string
  chatId?: string
  teamsAppId?: string
  teamsAppSecret?: string
  teamsTenantId?: string
}

/** The .env for these answers, with the platform values filled in. Pure. */
export function renderEnv(answers: Answers, creds: PlatformCredentials = {}): string {
  const fill = (env: string, name: string, value: string | undefined): string =>
    value ? env.replace(new RegExp(`^${name}=$`, 'm'), () => `${name}=${value}`) : env
  let env = buildEnvContent(answers)
  env = fill(env, 'TELEGRAM_BOT_TOKEN', creds.botToken)
  env = fill(env, 'ALLOWED_CHAT_ID', creds.chatId)
  env = fill(env, 'TEAMS_APP_ID', creds.teamsAppId)
  env = fill(env, 'TEAMS_APP_SECRET', creds.teamsAppSecret)
  env = fill(env, 'TEAMS_TENANT_ID', creds.teamsTenantId)
  return env
}

export interface WriteResult {
  /** Human summary of the skills installed. */
  installed: string
  notes: string[]
  skipped: string[]
  /** False when a .env already existed and was left alone. */
  envWritten: boolean
}

/**
 * Skills, CLAUDE.md, .env and the working directories. Never overwrites an
 * existing .env: a re-run must not wipe a working install's credentials.
 * With `opts`, also saves the non-secret answers for the first-chat profile.
 */
export function writeConfiguration(
  answers: Answers,
  creds: PlatformCredentials,
  projectRoot: string,
  home: string,
  opts?: { profilePending?: boolean; locked?: boolean }
): WriteResult {
  const result = applyPlan(buildSkillPlan(answers, home), projectRoot)
  const locked = opts?.locked ?? onLockedLayout(projectRoot)
  const envWritten = !setupEnvExists(projectRoot, locked)
  if (envWritten) {
    if (locked) writeEnvAtomic(resolve(projectRoot, SETUP_ENV_FILE), renderEnv(answers, creds))
    else writeFileSync(resolve(projectRoot, '.env'), renderEnv(answers, creds), { mode: 0o600 })
  }
  for (const dir of ['projects', 'store', 'logs', 'workspace/uploads']) {
    mkdirSync(resolve(projectRoot, dir), { recursive: true })
  }
  if (opts) saveSetupAnswers(projectRoot, answers, opts.profilePending === true)
  return { installed: installedSkillsList(answers), notes: result.notes, skipped: result.skipped, envWritten }
}

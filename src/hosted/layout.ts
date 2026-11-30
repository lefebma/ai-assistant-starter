import { lstatSync, readlinkSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { PROJECT_ROOT } from '../env.js'

export const LOCKED_ROOT = '/opt/havn'
export const ETC_DIR = '/etc/havn'
export const HAVN_ENV_FILE = '/etc/havn/havn.env'
export const GITCONFIG_FILE = '/etc/havn/gitconfig'
export const SSH_CONFIG_FILE = '/etc/havn/ssh_config'
export const LOCKED_ROLES_FILE = '/etc/havn/roles.json'
export const LOCKED_GOG = '/opt/havn/bin/gog'
export const UPDATE_STATUS_FILE = '/run/havn-update/status.json'
export const UPDATE_REQUEST_NAME = 'update-request.json'

/** Directories that stay writable by the havn user on a locked layout. */
export const DATA_DIRS: readonly string[] = [
  'store',
  'logs',
  'workspace',
  'workspaces',
  'projects',
  'skills',
  'decisions',
  'feature-requests',
  'support-requests',
  'certification',
  'owner',
]

/** Owner-editable files; on a locked layout they are symlinks into owner/. */
export const OWNER_FILES: readonly string[] = [
  'PROFILE.md',
  'PERSONALITY.md',
  'CLAUDE.md',
  'seed-jobs.json',
]

let cachedLocked: boolean | undefined

/**
 * True only when the app root is /opt/havn and owned by root. The result for
 * the default arguments is cached per process; explicit arguments are not.
 */
export function onLockedLayout(
  root?: string,
  stat?: (p: string) => { uid: number },
): boolean {
  const useDefaults = root === undefined && stat === undefined
  if (useDefaults && cachedLocked !== undefined) return cachedLocked
  const r = root ?? PROJECT_ROOT
  const st = stat ?? ((p: string) => statSync(p))
  let result = false
  try {
    result = r === LOCKED_ROOT && st(r).uid === 0
  } catch {
    result = false
  }
  if (useDefaults) cachedLocked = result
  return result
}

/** Resolve a symlinked owner file to its target; anything else is returned unchanged. */
export function ownerFilePath(
  path: string,
  lstat: (p: string) => { isSymbolicLink(): boolean } = (p) => lstatSync(p),
  readlink: (p: string) => string = (p) => readlinkSync(p),
): string {
  try {
    if (!lstat(path).isSymbolicLink()) return path
    return resolve(dirname(path), readlink(path))
  } catch {
    return path
  }
}

/**
 * Card #315: which Google Drive folders the web files panel may show. The owner
 * picks folders per Drive account; nothing picked means nothing shown. The
 * choice is kept in app_state (so it travels with store/ across updates) and
 * enforced here on the server: a list, preview or download of anything outside
 * the chosen folders is refused as "not found", whatever the page asks for.
 *
 * An item is inside the scope when it is a chosen folder or sits under one. The
 * check walks the item's parents upwards (one `gog drive get` per level). Ids
 * already seen inside the scope (every row of a listing of an allowed folder)
 * are remembered for a few minutes so a normal browse costs no extra calls, and
 * the memory is dropped whenever the choice changes.
 */
import { getAppState, setAppState } from '../db.js'
import { DRIVE_ID, DriveFailure, getParents, type DriveDeps } from './drive.js'

export interface ScopeFolder {
  id: string
  name: string
}

export const MAX_SCOPE_FOLDERS = 50
const MAX_NAME = 200
const MAX_WALK = 25
const KNOWN_TTL_MS = 5 * 60_000
const MAX_KNOWN = 5000
const KEY = 'drive.folders'

type Stored = Record<string, ScopeFolder[]>

function readAll(): Stored {
  try {
    const parsed: unknown = JSON.parse(getAppState(KEY) ?? '{}')
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Stored) : {}
  } catch {
    return {}
  }
}

const accountKey = (account: string): string => account.trim().toLowerCase()

/** Folders accepted from a caller: valid ids, trimmed names, no repeats, at most MAX_SCOPE_FOLDERS. Null when the shape is wrong. */
export function cleanFolders(input: unknown): ScopeFolder[] | null {
  if (!Array.isArray(input) || input.length > MAX_SCOPE_FOLDERS) return null
  const seen = new Set<string>()
  const out: ScopeFolder[] = []
  for (const item of input) {
    if (typeof item !== 'object' || item === null) return null
    const { id, name } = item as { id?: unknown; name?: unknown }
    if (typeof id !== 'string' || !DRIVE_ID.test(id)) return null
    if (seen.has(id)) continue
    seen.add(id)
    out.push({ id, name: typeof name === 'string' && name.trim() ? name.trim().slice(0, MAX_NAME) : id })
  }
  return out
}

export function getScope(account: string): ScopeFolder[] {
  const list = readAll()[accountKey(account)]
  return cleanFolders(list) ?? []
}

export function setScope(account: string, folders: ScopeFolder[]): void {
  const all = readAll()
  if (folders.length) all[accountKey(account)] = folders
  else delete all[accountKey(account)]
  setAppState(KEY, JSON.stringify(all))
  forget(account)
}

// ---------- ids known to be inside the scope ----------

const known = new Map<string, number>() // `${account}|${id}` -> expiry (ms)

function remember(account: string, id: string, now: number): void {
  if (known.size >= MAX_KNOWN) known.clear()
  known.set(`${accountKey(account)}|${id}`, now + KNOWN_TTL_MS)
}

function isKnown(account: string, id: string, now: number): boolean {
  const key = `${accountKey(account)}|${id}`
  const until = known.get(key)
  if (until === undefined) return false
  if (until <= now) {
    known.delete(key)
    return false
  }
  return true
}

/** Drop what is remembered for one account (the choice changed). */
export function forget(account: string): void {
  const prefix = `${accountKey(account)}|`
  for (const k of known.keys()) if (k.startsWith(prefix)) known.delete(k)
}

/** Note rows of a listing of an allowed folder as inside the scope. */
export function learn(account: string, ids: string[], now: number = Date.now()): void {
  for (const id of ids) remember(account, id, now)
}

/** The ids the box has been told are inside the scope; for tests. */
export function knownCount(): number {
  return known.size
}

/**
 * Whether `id` is a chosen folder or sits under one. Refuses (false) for an item
 * whose parents lead nowhere in the scope, including a shared item with no
 * visible parent. Throws what Drive throws for a failing call (not_found for a
 * missing id is a refusal, the others pass through).
 */
export async function isWithinScope(account: string, id: string, deps?: DriveDeps, getParentsOf: typeof getParents = getParents): Promise<boolean> {
  const scope = getScope(account)
  if (!scope.length || !DRIVE_ID.test(id)) return false
  const chosen = new Set(scope.map((f) => f.id))
  const now = deps ? deps.now() : Date.now()
  const inside = (x: string): boolean => chosen.has(x) || isKnown(account, x, now)
  if (inside(id)) return true

  const seen = new Set<string>([id])
  let level = [id]
  // parent -> the child it was found from, so only the chain that led into the scope is remembered.
  const cameFrom = new Map<string, string>()
  for (let depth = 0; depth < MAX_WALK && level.length; depth++) {
    const next: string[] = []
    for (const item of level) {
      let parents: string[]
      try {
        parents = await getParentsOf(account, item, deps)
      } catch (err) {
        if (err instanceof DriveFailure && err.code === 'not_found') return false
        throw err
      }
      for (const p of parents) {
        if (inside(p)) {
          const chain: string[] = []
          for (let x: string | undefined = item; x !== undefined; x = cameFrom.get(x)) chain.push(x)
          learn(account, chain, now)
          return true
        }
        if (!seen.has(p)) {
          seen.add(p)
          next.push(p)
          cameFrom.set(p, item)
        }
      }
    }
    level = next
  }
  return false
}

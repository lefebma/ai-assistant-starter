/**
 * The running box's ConnectFlow: a lazily built singleton from config.
 * Kept apart from the HTTP route so bot.ts can import it without a cycle
 * (http-server -> web -> bot).
 */
import { ConnectFlow } from './box.js'
import { GmailTokenKeeper, readGmailEntries, relayRevoker } from './gmail-token.js'
import { DriveTokenKeeper } from './drive-token.js'
import { getSecret, defaultVault } from '../vault/index.js'
import { saveTokens, loadTokens, clearTokens, listAuthedAccounts } from '../ms/store.js'
import { installGogShim, resolveReal } from './gog-shim.js'
import { resolveGogBin, setGogShim } from '../infra/gog-bin.js'
import { LOCKED_GOG, onLockedLayout } from '../hosted/layout.js'
import { readEnvFile } from '../env.js'
import { STORE_DIR } from '../config.js'
import { logger } from '../logger.js'
import { installMailSkill, removeMailSkill, repairMailSkills } from '../skills/mail.js'
import { reloadKeepingSwitches } from '../skills/index.js'
import { delimiter, dirname, join } from 'node:path'
import { existsSync } from 'node:fs'

let flow: ConnectFlow | null | undefined
let keeper: GmailTokenKeeper | null = null
let driveKeeper: DriveTokenKeeper | null = null
let onDriveRevoked: ((account: string) => void | Promise<void>) | undefined
let onRevoked: ((account: string) => void | Promise<void>) | undefined

/** The route module sets this, so the owner hears about a revoked Gmail grant without this module importing notify. */
export function setGmailRevokedHandler(fn: (account: string) => void | Promise<void>): void {
  onRevoked = fn
}

/** Same for Drive: the owner hears about a withdrawn Drive grant. */
export function setDriveRevokedHandler(fn: (account: string) => void | Promise<void>): void {
  onDriveRevoked = fn
}

/** The box's Drive token keeper, once /connect is configured. */
export function getDriveKeeper(): DriveTokenKeeper | null {
  getConnectFlow()
  return driveKeeper
}

/** The box's Gmail token keeper, once /connect is configured. */
export function getGmailKeeper(): GmailTokenKeeper | null {
  getConnectFlow()
  return keeper
}

/** The relay settings, or null when /connect is not set up on this install. */
export function connectSettings(): { relayUrl: string; boxId: string; handoffKey: string } | null {
  const relayUrl = getSecret('CONNECT_RELAY_URL') ?? ''
  const boxId = getSecret('CONNECT_BOX_ID') ?? ''
  const handoffKey = getSecret('CONNECT_HANDOFF_KEY') ?? ''
  if (!relayUrl.startsWith('https://') || !boxId || handoffKey.length < 32) return null
  return { relayUrl, boxId, handoffKey }
}

const vault = { get: (n: string) => defaultVault().get(n), set: (n: string, v: string) => defaultVault().set(n, v), delete: (n: string) => defaultVault().delete(n) }

export function getConnectFlow(): ConnectFlow | null {
  if (flow !== undefined) return flow
  const settings = connectSettings()
  if (!settings) return (flow = null)
  const { relayUrl, boxId, handoffKey } = settings
  const shim = setUpGogShim()
  const k = new GmailTokenKeeper({ relayUrl, boxId, handoffKey, vault, shim, onRevoked: (a) => onRevoked?.(a) })
  keeper = k
  const dk = new DriveTokenKeeper({ relayUrl, boxId, handoffKey, vault, onRevoked: (a) => onDriveRevoked?.(a) })
  driveKeeper = dk
  flow = new ConnectFlow({
    relayUrl, boxId, handoffKey,
    vault,
    msTokens: { save: saveTokens, load: loadTokens, clear: clearTokens, list: () => listAuthedAccounts() },
    revokers: { gmail: relayRevoker({ relayUrl, boxId, handoffKey }) },
    onChange: async (p) => {
      if (p === 'gmail') await k.tick()
      if (p === 'drive') await dk.tick()
    },
    onConnected: (p, account) => {
      if ((p === 'gmail' || p === 'outlook') && installMailSkill(p, account)) reloadKeepingSwitches()
    },
    onDisconnected: (p, account) => {
      if ((p === 'gmail' || p === 'outlook') && removeMailSkill(p, account)) reloadKeepingSwitches()
    },
  })
  return flow
}

/** Mailboxes connected before /connect installed their skill get it at the next start. */
export async function repairConnectedMailSkills(): Promise<void> {
  if (!getConnectFlow()) return
  const done = await repairMailSkills({
    gmail: async () => [...readGmailEntries(vault).values()].map((e) => e.account),
    outlook: async () => {
      // The token store keeps a label, not the address, so ask Microsoft. Loaded
      // here because ms/cli.ts imports this module.
      const { mailboxAddress, realDeps } = await import('../ms/cli.js')
      const deps = realDeps()
      // The label itself works as --account, so a failed lookup costs readability only.
      const found = await Promise.all(listAuthedAccounts().map(async (label) => ({ label, address: await mailboxAddress(label, deps).catch(() => label) })))
      // One may have been removed while Microsoft was being asked.
      const still = new Set(listAuthedAccounts())
      return found.filter((f) => still.has(f.label)).map((f) => f.address)
    },
  })
  if (done.length > 0) reloadKeepingSwitches()
}

/**
 * Put the gog wrapper first: on PATH for the agent's shell, and through
 * resolveGogBin for the box's own calls. The real gog is resolved before the
 * wrapper exists, so the wrapper can never find itself. False if it could not
 * be installed (Windows, no gog): the keeper then uses the single-token
 * fallback.
 */
export function setUpGogShim(deps: { locked?: boolean; exists?: (p: string) => boolean; install?: typeof installGogShim } = {}): boolean {
  try {
    if (deps.locked ?? onLockedLayout()) {
      // The wrapper is root-owned in /opt/havn/bin. Nothing is installed into
      // the havn-writable store. Its folder goes first on PATH, which the
      // agent's shell inherits, because the skills call plain `gog`: left off
      // it, they reached the real gog, which holds no relay token. The folder
      // is root-owned and holds only the wrapper, so the service cannot put
      // anything there. The real gog comes from HAVN_GOG_REAL in the unit
      // environment (default /usr/local/bin/gog).
      if (!(deps.exists ?? existsSync)(LOCKED_GOG)) return false
      setGogShim(LOCKED_GOG, process.env.HAVN_GOG_REAL || '/usr/local/bin/gog')
      const bin = dirname(LOCKED_GOG)
      process.env.PATH = [bin, ...(process.env.PATH ?? '').split(delimiter).filter((d) => d && d !== bin)].join(delimiter)
      return true
    }
    const dir = join(STORE_DIR, 'connect-bin')
    const real = resolveReal(resolveGogBin({ ...process.env, ...readEnvFile(['GOG_BIN']) }), process.env.PATH ?? '', undefined, dir)
    if (!real) return false
    const path = (deps.install ?? installGogShim)(dir, real, process.execPath)
    if (!path) return false
    setGogShim(path, real)
    const rest = (process.env.PATH ?? '').split(delimiter).filter((d) => d && d !== dir)
    process.env.PATH = [dir, ...rest].join(delimiter)
    return true
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : 'error' }, 'connect: could not install the gog wrapper')
    return false
  }
}

export function resetConnectFlowForTests(): void {
  setGogShim(undefined)
  flow = undefined
  keeper = null
  driveKeeper = null
}


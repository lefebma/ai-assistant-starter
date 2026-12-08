/**
 * The email-alerts control command as a process: real database, mailboxes,
 * model and clock around runControl. scripts/email-alerts.ts points logs at
 * stderr before loading this, because stdout is the owner's reply and the
 * agent relays it word for word.
 */
import { initDatabase } from '../db.js'
import { applyStoredTimezone } from '../hosted/timezone.js'
import { installTimezone, readEnvFile } from '../env.js'
import { logger } from '../logger.js'
import { aiPausedForBackground } from '../ai-limit.js'
import { runControl, replayTriage } from './control.js'
import { discoverMailboxes, relayAccountsFromVault, type DiscoverDeps } from './sources.js'
import { withTimeout } from './triage.js'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { STORE_DIR } from '../config.js'
import { LOCKED_GOG, onLockedLayout } from '../hosted/layout.js'
import { RELAY_TOKENS_ENV } from '../connect/gmail-token.js'
import { resolveGogBin, setGogShim } from '../infra/gog-bin.js'
import { resolveReal } from '../connect/gog-shim.js'

/**
 * The agent's shell does not hand the subscription token to the commands it
 * runs, so a replay asked for in chat failed every model read with "Not
 * logged in". Read it from .env, where the service gets it (systemd's
 * EnvironmentFile on hosted boxes). Only this token: an API key in the environment would move every turn onto
 * API billing, which the runtime keeps to its overflow lane.
 */
export function loadAgentToken(
  env: NodeJS.ProcessEnv = process.env,
  lookup: (name: string) => string | undefined = (name) => readEnvFile([name])[name]?.trim() || undefined
): void {
  if (env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return
  const token = lookup('CLAUDE_CODE_OAUTH_TOKEN')
  if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token
}

/**
 * The service's gog wrapper (src/connect/gog-shim.ts) is only wired into the
 * service process, so this process called the real gog, which knows nothing
 * of a relay-connected Gmail account (card #294). When the agent's shell
 * handed this process the relay tokens (the service puts them in its
 * environment and the shell inherits it), use the wrapper the service
 * generated, as any gog call typed in that shell would. Nothing is read from
 * disk and no token is copied: without them in the environment this does
 * nothing, and discovery names the relay accounts it cannot read.
 */
export function useInheritedGogShim(
  env: NodeJS.ProcessEnv = process.env,
  deps: { locked?: boolean; exists?: (p: string) => boolean; storeDir?: string } = {}
): boolean {
  if (!env[RELAY_TOKENS_ENV]?.trim()) return false
  const exists = deps.exists ?? existsSync
  const locked = deps.locked ?? onLockedLayout()
  const dir = join(deps.storeDir ?? STORE_DIR, 'connect-bin')
  const path = locked ? LOCKED_GOG : join(dir, 'gog')
  if (!exists(path)) return false
  const real = locked
    ? env.HAVN_GOG_REAL || '/usr/local/bin/gog'
    : resolveReal(resolveGogBin({ ...env, ...readEnvFile(['GOG_BIN']) }), env.PATH ?? '', exists, dir)
  // The wrapper bakes this path in: with no real gog behind it every call would fail.
  if (!real || !exists(real)) return false
  setGogShim(path, real)
  return true
}

/**
 * What discovery needs to name relay accounts it cannot read. `shimmed` is
 * whether the inherited wrapper is really in use, not merely whether the
 * tokens are in the environment: with tokens but no wrapper the token is not
 * the problem and a "may have expired" message would point the wrong way.
 */
export function relayDiscoveryDeps(shimmed: boolean): Pick<DiscoverDeps, 'relayAccounts' | 'tokensInherited'> {
  return { relayAccounts: relayAccountsFromVault, tokensInherited: shimmed }
}

export async function main(argv: string[]): Promise<string> {
  if (argv[0] === 'replay' && aiPausedForBackground()) {
    logger.info('AI allowance used up, replay not run')
    return "The assistant's AI allowance for this month is used up, so a replay can't run now."
  }
  initDatabase()
  applyStoredTimezone()
  const tz = installTimezone()
  const now = (): Date => new Date()

  // The agent runs this from inside its own session; the model runtime
  // refuses to nest under that marker, and replay needs the model.
  delete process.env.CLAUDECODE
  delete process.env.CLAUDE_CODE_SSE_PORT
  loadAgentToken()
  const shimmed = useInheritedGogShim()

  const run = withTimeout(async (message, signal) => {
    const { getAgentRuntime } = await import('../runtime/index.js')
    return (await getAgentRuntime('cron').run({ message, model: 'haiku', isolated: true, signal })).text
  })

  // The command word only: arguments can be addresses.
  logger.info({ command: argv[0] ?? '' }, 'email-alerts control')
  return runControl(argv, {
    boxes: () => discoverMailboxes(relayDiscoveryDeps(shimmed)),
    triage: replayTriage(run, now, tz),
    now,
    tz,
  })
}

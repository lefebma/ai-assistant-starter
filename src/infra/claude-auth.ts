/**
 * Asking the bundled Claude binary whether this machine is signed in.
 *
 * `claude auth status --json` answers authoritatively and offline (it reads
 * the local credential store, which is the macOS login Keychain on darwin and
 * ~/.claude/.credentials.json elsewhere). That is worth far more than checking
 * either location directly: the store's shape is Claude Code's business and
 * has already moved once.
 *
 * The exit code alone is not enough. Older builds print a JSON body and still
 * exit 0 when logged out, so the body is what we read; a non-zero exit with no
 * parseable body is treated as "cannot tell", not as "signed in".
 */
import { execFile, spawnSync } from 'node:child_process'
import { inToolsCgroup } from '../egress/hosted.js'
import { EGRESS, EGRESS_CGROUP, EGRESS_JOIN } from '../config.js'
import { onLockedLayout } from '../hosted/layout.js'

export type AuthStatus = {
  loggedIn: boolean
  /** Human-readable one-liner for the self-test and setup output. */
  detail: string
}

/**
 * Parse `claude auth status --json`. Unparseable output means we could not
 * establish a login, which is the safe direction to fail: a false "signed in"
 * sends someone away from an install that cannot answer a message.
 */
export function parseAuthStatus(stdout: string): AuthStatus {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout.trim())
  } catch {
    return { loggedIn: false, detail: 'could not read authentication status' }
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return { loggedIn: false, detail: 'could not read authentication status' }
  }

  const record = parsed as Record<string, unknown>
  if (record.loggedIn !== true) return { loggedIn: false, detail: 'not signed in' }

  const method = typeof record.authMethod === 'string' ? record.authMethod : 'unknown'
  const plan = typeof record.subscriptionType === 'string' ? record.subscriptionType : null
  const email = typeof record.email === 'string' ? record.email : null

  // An API key counts as authenticated to Claude Code, so loggedIn is true for
  // both routes. Saying "signed in on this machine" to someone who actually
  // set a key sends them looking for a sign-in they never made, so name which
  // one is in play.
  const parts = [describeMethod(method)]
  if (plan) parts.push(`${plan} plan`)
  if (email) parts.push(email)
  return { loggedIn: true, detail: parts.join(', ') }
}

function describeMethod(method: string): string {
  if (method === 'api_key') return 'using an API key'
  if (method === 'claude.ai') return 'signed in with a Claude account'
  return `signed in via ${method}`
}

/** Runs a command and returns stdout, or null when it cannot be run at all. */
export type RunCommand = (bin: string, args: string[]) => string | null

/**
 * The tools cgroup only while the fence is enforced. With EGRESS=off the
 * kernel rule is still loaded but no proxy runs, so a process in the cgroup
 * has no way out; the chat runtime already skips it then (runtime/claude.ts).
 */
export function fenceCgroup(egress: string = EGRESS, cgroup: string = EGRESS_CGROUP): string {
  return egress === 'enforce' ? cgroup : ''
}

/**
 * Default RunCommand. Deliberately ignores the exit status and hands back
 * whatever was printed: a logged-out build still writes a usable JSON body,
 * and treating a non-zero exit as "no answer" would report every logged-out
 * machine as an unreadable one.
 */
export function spawnClaude(
  bin: string,
  args: string[],
  locked: boolean = onLockedLayout(),
  cgroup: string = fenceCgroup(),
  join: string = EGRESS_JOIN,
  spawn: typeof spawnSync = spawnSync,
): string | null {
  // On a locked box the check runs inside the egress fence, like every other Claude process.
  const f = locked ? inToolsCgroup(bin, args, cgroup, join) : { command: bin, args }
  const r = spawn(f.command, f.args, { encoding: 'utf-8', timeout: 20_000 })
  if (r.error) return null
  return typeof r.stdout === 'string' ? r.stdout : null
}

/**
 * Ask the vendored binary about credentials. A null `bin` (platform package
 * missing) is reported as not-signed-in rather than throwing, so setup can
 * still finish and say something useful.
 */
export function checkClaudeAuth(bin: string | null, run: RunCommand): AuthStatus {
  if (!bin) return { loggedIn: false, detail: 'Claude engine not found in this install' }
  const out = run(bin, ['auth', 'status', '--json'])
  if (out === null) return { loggedIn: false, detail: 'could not run the Claude engine' }
  return parseAuthStatus(out)
}

/** Async RunCommand: same contract as RunCommand, without blocking the event loop. */
export type RunCommandAsync = (bin: string, args: string[]) => Promise<string | null>

/**
 * Async twin of spawnClaude for request paths (the web Settings panel): a
 * synchronous spawn there would freeze every stream, the Telegram poll and
 * webhooks while the CLI starts. Same rule on exit status: whatever was
 * printed is handed back; null only when the binary could not run at all.
 */
export function spawnClaudeAsync(bin: string, args: string[], exec: typeof execFile = execFile): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      exec(bin, args, { encoding: 'utf-8', timeout: 20_000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
        // A string code is a spawn failure (ENOENT, EACCES); killed is the
        // timeout. A non-zero exit (numeric code) still printed its answer.
        if (err && (typeof (err as NodeJS.ErrnoException).code === 'string' || err.killed)) return resolve(null)
        resolve(typeof stdout === 'string' ? stdout : null)
      })
    } catch {
      resolve(null)
    }
  })
}

/**
 * spawnClaudeAsync inside the egress fence: on a locked box the sign-in check
 * runs in the tools cgroup like every other Claude process. With no
 * EGRESS_CGROUP, inToolsCgroup leaves the command alone.
 */
export function spawnClaudeFencedAsync(
  bin: string,
  args: string[],
  cgroup: string = fenceCgroup(),
  join: string = EGRESS_JOIN,
  exec: typeof execFile = execFile,
): Promise<string | null> {
  const f = inToolsCgroup(bin, args, cgroup, join)
  return spawnClaudeAsync(f.command, f.args, exec)
}

/** Async twin of checkClaudeAuth. */
export async function checkClaudeAuthAsync(bin: string | null, run: RunCommandAsync): Promise<AuthStatus> {
  if (!bin) return { loggedIn: false, detail: 'Claude engine not found in this install' }
  const out = await run(bin, ['auth', 'status', '--json'])
  if (out === null) return { loggedIn: false, detail: 'could not run the Claude engine' }
  return parseAuthStatus(out)
}

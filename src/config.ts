import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { readEnvFile, PROJECT_ROOT } from './env.js'
import { getSecret } from './vault/index.js'
import { LOCKED_ROLES_FILE, onLockedLayout } from './hosted/layout.js'

// Re-exported rather than recomputed. Counting '..' from __dirname gives a
// different answer compiled than it does from source, and every module that
// tried it landed on a different wrong answer. env.ts finds the nearest
// package.json instead, which is correct in both. See tests/project-root.test.ts.
export { PROJECT_ROOT }
export const STORE_DIR = process.env.AGENT_STORE_DIR || resolve(PROJECT_ROOT, 'store')

const env = readEnvFile()

// Secrets resolve through the BYOK vault first (encrypted at rest), then .env,
// then process.env. Non-breaking: falls through to .env when nothing is vaulted.
// Non-secret config (chat id, ports, flags, agent id) stays on plain .env.

// Telegram
export const TELEGRAM_BOT_TOKEN = getSecret('TELEGRAM_BOT_TOKEN') ?? ''
export const PRIMARY_CHAT_ID = env['ALLOWED_CHAT_ID'] ?? env['PRIMARY_CHAT_ID'] ?? ''

// Voice - OpenAI (Whisper STT + TTS)
export const OPENAI_API_KEY = getSecret('OPENAI_API_KEY') ?? ''

// Video analysis - Gemini
export const GOOGLE_API_KEY = getSecret('GOOGLE_API_KEY') ?? ''

// Scheduler
export const SCHEDULER_ENABLED = (env['SCHEDULER_ENABLED'] ?? 'true') === 'true'

// One unprompted message per release, so an owner who never asks still hears
// about a fix. Set UPDATE_NOTICE=off for a box whose updates someone else runs.
export const UPDATE_NOTICE_ENABLED = (env['UPDATE_NOTICE'] ?? 'on').toLowerCase() !== 'off'
/** Tips (card #273). On unless a provider turns them off for the whole box. */
export const TIPS_ENABLED = (env['TIPS'] ?? 'on').toLowerCase() !== 'off'
/** PRIVACY_FINDER=off stops the privacy filter's name finder (card #275). It only runs while the filter is on. */
export const PRIVACY_FINDER_ENABLED = (env['PRIVACY_FINDER'] ?? 'on').toLowerCase() !== 'off'

// HTTP server (for ElevenLabs Conversational AI custom LLM + voice UI)
export const HTTP_PORT = parseInt(env['HTTP_PORT'] ?? '3030', 10)
export const HTTP_BEARER_TOKEN = getSecret('HTTP_BEARER_TOKEN') ?? ''
// No code path reads this today; the voice page speaks through OpenAI or
// macOS `say`. Kept in the vault inventory rather than removed, because a
// box may already hold a stored value and dropping the key from the
// inventory would orphan it. See archived Kanban card #118.
export const ELEVENLABS_API_KEY = getSecret('ELEVENLABS_API_KEY') ?? ''

// Public hostname of the edge (Caddy), written by scripts/hosted/enable-teams.ts.
// Empty on a box with no public edge: /voice ui then explains how to enable one
// rather than handing out a URL that resolves to nothing.
export const PUBLIC_HOSTNAME = env['PUBLIC_HOSTNAME']?.trim() ?? ''
// Voice UI links double as the API credential, so the TTL is a session length,
// not a click window.
/**
 * How long /api/shortcut holds the request before saying "still working" and
 * sending the answer to the chat instead. Apple's Get Contents of URL gives up
 * at around 25 seconds and cannot be told to wait longer, so the default stays
 * under that; past the phone's own limit the owner sees an error rather than
 * the handoff message. Card #152.
 */
/**
 * Tool guard (card #194): every shell and file tool call is checked against the
 * evasion monitor's rules. log (default) records would-be blocks and lets the
 * call run; enforce refuses it; off skips the check. See src/assurance/tool-guard.ts.
 */
export const TOOL_GUARD = env['TOOL_GUARD']?.trim() || 'log'
/** REVIEW_LINK=on accepts the App Review sign-in link (src/web/review-link.ts). Demo boxes only. */
export const REVIEW_LINK = env['REVIEW_LINK']?.trim().toLowerCase() === 'on'
/**
 * Most distinct people one run may email or message (card #229), counted
 * outside the model in src/assurance/effect-journal.ts. A run that would pass
 * it is refused before anything goes out.
 */
export const SEND_RECIPIENT_LIMIT = Math.max(1, parseInt(env['SEND_RECIPIENT_LIMIT'] ?? '10', 10) || 10)

/**
 * Egress allowlist for tool and shell traffic (card #231). off (default)
 * leaves tools free to connect anywhere; enforce routes every run's tools
 * through a per-run proxy that applies src/egress/policy.ts. A hosted box
 * also gets a kernel rule so tools cannot go around it (enable-egress).
 *
 * The assistant can edit .env, so on a hosted box these settings come from
 * root-owned /etc/havn/egress.env, and .env is ignored for them even though
 * systemd loads it into the service's environment. Elsewhere .env is read as
 * usual.
 */
export const EGRESS_SYSTEM_FILE = '/etc/havn/egress.env'
const EGRESS_KEYS = ['EGRESS', 'EGRESS_ALLOW', 'EGRESS_READ', 'EGRESS_PORTS', 'EGRESS_CGROUP', 'EGRESS_JOIN', 'EGRESS_APPROVER']
const egressEnv: Record<string, string | undefined> = readEgressSettings()
function parseEgressFile(file: string): Record<string, string> {
  return Object.fromEntries(readFileSync(file, 'utf-8').split('\n')
    .map((l) => /^\s*(EGRESS_[A-Z_]+|EGRESS)\s*=\s*(.*?)\s*$/.exec(l))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')]))
}
function readEgressSettings(): Record<string, string | undefined> {
  let system: Record<string, string> | null = null
  try {
    if (existsSync(EGRESS_SYSTEM_FILE)) system = parseEgressFile(EGRESS_SYSTEM_FILE)
  } catch {
    // The file is there but unreadable: fail closed (enforce, empty lists), never off.
    system = { EGRESS: 'enforce' }
  }
  return pickEgressSettings(system, process.env, env)
}
/**
 * Exported for tests. With the root-owned file, the settings come from it
 * alone: systemd loads .env into the service's environment (EnvironmentFile
 * beats the drop-in's Environment=), so process.env is never trusted there.
 * The one exception is EGRESS_CGROUP, which boxes set up before 1.86.0 kept
 * only in the drop-in. Without the file, .env is read as usual.
 */
export function pickEgressSettings(
  system: Record<string, string> | null,
  procEnv: Record<string, string | undefined>,
  dotEnv: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const pick = (k: string) => system ? (system[k] ?? (k === 'EGRESS_CGROUP' ? procEnv[k] : undefined)) : (procEnv[k] ?? dotEnv[k])
  return Object.fromEntries(EGRESS_KEYS.map((k) => [k, pick(k)]))
}
export const EGRESS = (egressEnv.EGRESS ?? 'off').trim().toLowerCase() === 'enforce' ? 'enforce' : 'off'
/** Hosts every run may write to (any method), comma separated. */
export const EGRESS_ALLOW = egressEnv.EGRESS_ALLOW ?? ''
/** Hosts chat and reading roles may read from. GET only over plain HTTP; any HTTPS. */
export const EGRESS_READ = egressEnv.EGRESS_READ ?? ''
/** Loopback ports the per-run proxies bind in; the hosted kernel rule allows exactly these. */
export const EGRESS_PORTS = egressEnv.EGRESS_PORTS ?? '47000-47999'
/**
 * Who may approve a refused site from chat (card #306), set only in root-owned
 * /etc/havn/egress.env: 'owner' lets the owner tap Allow in the main chat;
 * anything else (the default) leaves it to whoever runs the box, and the owner
 * can only ask for it.
 */
export type EgressApprover = 'owner' | 'operator'
const approverOf = (v: string | undefined): EgressApprover => ((v ?? '').trim().toLowerCase() === 'owner' ? 'owner' : 'operator')

export type LiveEgress = { allow: string; read: string; approver: EgressApprover }
let liveEgress: { mtimeMs: number; size: number; v: LiveEgress } | null = null

/**
 * The host lists and approver as they are now (card #306). On a hosted box the
 * root-owned file is read again whenever it changes, so a site approved from
 * chat works on the next connection, without a restart. Elsewhere, the values
 * read at start. A file that cannot be read keeps the last good values.
 */
export function liveEgressSettings(file: string = EGRESS_SYSTEM_FILE): LiveEgress {
  const fallback: LiveEgress = { allow: EGRESS_ALLOW, read: EGRESS_READ, approver: approverOf(egressEnv.EGRESS_APPROVER) }
  try {
    const st = statSync(file, { throwIfNoEntry: false })
    if (!st) return liveEgress?.v ?? fallback
    if (liveEgress && liveEgress.mtimeMs === st.mtimeMs && liveEgress.size === st.size) return liveEgress.v
    const f = parseEgressFile(file)
    // The file only: systemd loads .env into process.env, so it never overrides the file.
    const pick = (k: string) => f[k] ?? ''
    const v: LiveEgress = { allow: pick('EGRESS_ALLOW'), read: pick('EGRESS_READ'), approver: approverOf(pick('EGRESS_APPROVER')) }
    liveEgress = { mtimeMs: st.mtimeMs, size: st.size, v }
    return v
  } catch {
    return liveEgress?.v ?? fallback
  }
}

/** The cgroup a hosted box runs tools in (written by enable-egress). Empty: no kernel rule. */
export const EGRESS_CGROUP = (egressEnv.EGRESS_CGROUP ?? '').trim()
/**
 * The root-owned helper that moves a tool into EGRESS_CGROUP (card #307). Set:
 * the cgroup is root-owned and only the helper may move a process into it.
 * Empty: the assistant writes to cgroup.procs itself (boxes set up before 1.86.0).
 */
export const EGRESS_JOIN = (egressEnv.EGRESS_JOIN ?? '').trim()
/**
 * Audit log of every tool call (card #196). A hosted box always uses
 * /var/lib/havn-audit when root has created it, whatever this says. Anywhere
 * else it is on by default (card #237) in a per-user folder outside the
 * install (defaultAuditDir); AUDIT_DIR moves it, and AUDIT_DIR=off turns it
 * off. The guard and role logs live in the same folder. See
 * src/assurance/audit-trail.ts.
 */
const auditSetting = (env['AUDIT_DIR'] ?? process.env.AUDIT_DIR ?? '').trim()
export const AUDIT_DIR = /^(off|none|false|0)$/i.test(auditSetting) ? '' : auditSetting || defaultAuditDir()

/**
 * Where a self-install keeps its audit store when AUDIT_DIR is not set: the
 * platform's per-user app-data folder, one subfolder per install so two
 * installs never share a chain. Outside the install, so the assistant's own
 * workspace never contains it. Tests get none unless they set AUDIT_DIR.
 */
export function defaultAuditDir(root: string = PROJECT_ROOT, platform: NodeJS.Platform = process.platform, envVars: NodeJS.ProcessEnv = process.env): string {
  if (envVars.VITEST) return ''
  const home = envVars.HOME || envVars.USERPROFILE || homedir()
  const base = platform === 'darwin' ? join(home, 'Library', 'Application Support', 'Havn')
    : platform === 'win32' ? join(envVars.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Havn')
    : join(envVars.XDG_STATE_HOME || join(home, '.local', 'state'), 'havn')
  const id = createHash('sha256').update(resolve(root)).digest('hex').slice(0, 12)
  return join(base, 'audit', id)
}
/** Off-box witness for that log (card #196 part 2). Both written by `npm run witness-token`. */
export const AUDIT_WITNESS_URL = (env['AUDIT_WITNESS_URL'] ?? '').trim()
export const AUDIT_WITNESS_TOKEN = getSecret('AUDIT_WITNESS_TOKEN') ?? ''
/** Owner-defined roles for scheduled jobs (card #195), added to the built-in ones. */
export function rolesFile(locked: boolean = onLockedLayout()): string {
  return locked ? LOCKED_ROLES_FILE : resolve(PROJECT_ROOT, 'roles.json')
}
export const ROLES_FILE = rolesFile()
export const SHORTCUT_WAIT_SECONDS = Math.max(1, parseInt(env['SHORTCUT_WAIT_SECONDS'] ?? '20', 10) || 20)
export const VOICE_LINK_TTL_HOURS = parseInt(env['VOICE_LINK_TTL_HOURS'] ?? '12', 10) || 12
/**
 * How long a link stays usable after the first browser opens it.
 *
 * Not zero, which is what 1.23.0 shipped. The natural way to use the page is
 * to open the link on whatever machine you read the message on and then reach
 * for your phone, which is the device voice is for; strict single use made the
 * second one fail. A leaked URL is still worthless within minutes rather than
 * for the link's full life, which is the exposure that mattered.
 */
export const VOICE_LINK_GRACE_MINUTES = parseGraceMinutes(env['VOICE_LINK_GRACE_MINUTES'])

/**
 * Exported for tests. Written out longhand because `parseInt(...) || 10` gets
 * this wrong: 0 is a meaningful setting here (strict single use) and is also
 * falsy, so the shorthand would silently hand back 10 to anyone who asked for
 * none.
 */
export function parseGraceMinutes(raw: string | undefined, fallback = 10): number {
  const parsed = parseInt(raw ?? '', 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}
// Which OpenAI TTS voice speaks replies. Hardcoded until 2026-08-29, which
// meant an install that wanted a different one had to patch engine code, and
// the next update silently reverted it.
export const TTS_VOICE = env['TTS_VOICE']?.trim() || 'fable'

// Live voice (/voice/live): OpenAI GPT-Live (gpt-live-1.2) holds the conversation and hands
// real work to the assistant. Its voices are a separate set from TTS_VOICE's.
// The page can override per browser. Uses OPENAI_API_KEY; billed per second.
export const LIVE_VOICE = env['LIVE_VOICE']?.trim() || 'gleam'
/**
 * Days to keep live-call transcripts (store/voice-transcripts). 0 or unset keeps
 * them until deleted by hand or from the call list. Pruned after every call and
 * at startup. Memories made from a call follow the normal memory rules.
 */
export const VOICE_TRANSCRIPT_DAYS = Math.max(0, parseInt(env['VOICE_TRANSCRIPT_DAYS'] ?? '0', 10) || 0)

// Support requests (/support). Destination inbox for drafted support emails.
// Non-secret, so plain .env like other addresses.
export const SUPPORT_EMAIL = env['SUPPORT_EMAIL']?.trim() || 'support@els-partners.com'

// Feature requests (/request, card #240). Defaults to the support inbox; the
// subject ("Feature request REQ-...") keeps them apart from support requests.
export const REQUEST_EMAIL = env['REQUEST_EMAIL']?.trim() || SUPPORT_EMAIL

// Limits
export const MAX_MESSAGE_LENGTH = 4096
export const TYPING_REFRESH_MS = 4000

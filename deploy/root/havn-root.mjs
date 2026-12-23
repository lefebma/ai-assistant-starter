// havn-root: the root half of a locked Havn box (card #308).
//
// Installed root-owned at /usr/local/lib/havn/havn-root.mjs and run as
//   /usr/bin/node /usr/local/lib/havn/havn-root.mjs update | import-env | recover | provision | move [--undo]
//     | env-set [KEY=value ...]   (no arguments: KEY=value lines on stdin)
// It is never run from the app tree, and it uses Node built-ins only: there is
// no node_modules next to it, and it must not trust anything havn can write.
//
// Rules this file keeps (each one is a way havn could otherwise become root):
// - It never follows, writes through or chowns a havn-owned path. The request
//   and setup-env files are opened with O_NOFOLLOW and checked with fstat.
//   Ownership is only ever set inside the code paths, by name.
// - Release code is unpacked and built as havn-build, never as root or havn,
//   then taken back by root (build processes killed first, top-down, without
//   following links) before it is moved into /opt/havn.
// - Child processes get a fixed, minimal environment and argv arrays. No
//   shell string is ever built from data.
// - Once `running` is written, a terminal status always follows.

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import {
  closeSync, constants as FS, fchmodSync, fchownSync, fstatSync, fsyncSync, lchownSync,
  linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync,
  realpathSync, renameSync, rmdirSync, rmSync, statfsSync, statSync, symlinkSync, unlinkSync, writeSync,
} from 'node:fs'
import { hostname as osHostname } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

// ---------- Constants. Copied from src/hosted/layout.ts (this file cannot
// import app code); tests/havn-root.test.ts asserts they stay equal. ----------

export const LOCKED_ROOT = '/opt/havn'
export const HAVN_ENV_FILE = '/etc/havn/havn.env'
export const UPDATE_STATUS_FILE = '/run/havn-update/status.json'
export const UPDATE_REQUEST_NAME = 'update-request.json'
/**
 * The preload every unfenced node that runs app code as havn starts with
 * (src/hosted/node-paths.ts): it keeps Node from loading code out of
 * /home/havn/.node_modules, which havn's tools can write.
 */
export const NODE_PATHS_PRELOAD = `${LOCKED_ROOT}/dist/src/hosted/node-paths.js`

export const DATA_DIRS = [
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

export const OWNER_FILES = [
  'PROFILE.md',
  'PERSONALITY.md',
  'CLAUDE.md',
  'seed-jobs.json',
]

/** Top-level names root owns and replaces on every update. Nothing else is touched. */
export const CODE_PATHS = ['dist', 'node_modules', 'src', 'scripts', 'public', 'templates', 'docs', 'deploy', 'package.json', 'package-lock.json', 'tsconfig.json', 'VERSION', '.npmrc', '.mcp.json', '.claude', 'CHANGELOG.md', 'README.md', 'LICENSE', 'bin']

export const UNIT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
export const TARBALL_URL = 'https://github.com/lefebma/ai-assistant-starter/releases/latest/download/havn-src.tar.gz'
export const SHA256_URL = `${TARBALL_URL}.sha256`

const BUILD_USER = 'havn-build'
const APP_USER = 'havn'
const APP_HOME = '/home/havn'
const SERVICE = 'havn'
const MAX_REQUEST_BYTES = 4 * 1024
const MAX_SETUP_ENV_BYTES = 64 * 1024
const MAX_TARBALL_BYTES = 256 * 1024 * 1024
const MAX_SHA_BYTES = 4 * 1024
const KEEP_BACKUPS = 2
const HEALTH_POLL_MS = 5_000
const HEALTH_NEED_MS = 60_000
const HEALTH_GIVE_UP_MS = 90_000
const PLAIN_VERSION = /^\d+\.\d+\.\d+$/
const BACKUP_NAME = /^v(\d+\.\d+\.\d+)-(\d+)$/
const SWAP_MANIFEST = '.havn-swap.json'
/** VERSION moves last, so a tree whose VERSION is new finished its swap. */
const SWAP_ORDER = [...CODE_PATHS.filter((p) => p !== 'VERSION'), 'VERSION']
const COOLDOWN_MS = 2 * 60_000
const ROLLBACK_NEED_MS = 30_000
const ROLLBACK_GIVE_UP_MS = 60_000
const NOFOLLOW_READ = FS.O_RDONLY | FS.O_NOFOLLOW | FS.O_NONBLOCK

export const DEFAULT_PATHS = {
  root: LOCKED_ROOT,
  staging: '/var/lib/havn-update',
  backups: '/var/backups/havn',
  status: UPDATE_STATUS_FILE,
  request: `${LOCKED_ROOT}/store/${UPDATE_REQUEST_NAME}`,
  setupEnv: `${LOCKED_ROOT}/store/setup-env`,
  envFile: HAVN_ENV_FILE,
  setupImported: '/etc/havn/setup-imported',
  /** The fence's settings, root-owned (enable-egress, cloud-init); importEnv may only tighten it. */
  egressEnv: '/etc/havn/egress.env',
  lock: '/run/havn-update/lock',
  // Written by provision, and refreshed from each installed release.
  tool: '/usr/local/lib/havn/havn-root.mjs',
  etc: '/etc/havn',
  units: '/etc/systemd/system',
  sysctl: '/etc/sysctl.d/60-havn-ptrace.conf',
  homeLink: '/home/havn/havn',
  // Used by move (Task 10).
  appHome: '/home/havn',
  roles: '/etc/havn/roles.json',
  logrotate: '/etc/logrotate.d/havn',
  /** The release VERSION the bootstrap installed beside the tool; move builds only that release. */
  toolVersion: '/usr/local/lib/havn/VERSION',
}

/** The root tool's own file name in deploy/root. */
const TOOL_FILE = 'havn-root.mjs'
/** Exit code of `provision` when the release is not published yet: worth trying again (EX_TEMPFAIL). */
export const EXIT_NOT_READY = 75
const NOT_READY = 'the new release is not ready yet'
/** Root units from deploy/root that provision installs into /etc/systemd/system. */
export const ROOT_UNITS = ['havn-update.path', 'havn-update.service', 'havn-recover.service']
/** Root-owned settings from deploy/root that provision installs into /etc/havn. */
export const ETC_FILES = ['gitconfig', 'ssh_config']
/** Only a process's parent may ptrace it, so one tool cannot read another's memory. */
export const PTRACE_SYSCTL = 'kernel.yama.ptrace_scope = 1\n'

/** A failure with a reason plain enough to show the owner. */
class Plain extends Error {
  constructor(reason, detail) {
    super(detail ? `${reason} (${detail})` : reason)
    this.reason = reason
  }
}

const reasonOf = (err, fallback) => (err instanceof Plain ? err.reason : fallback)

// ---------- Env filtering ----------

/** The brief's deny list. Kept, and still applied, but the allowlist below is the control. */
export const ENV_DENY = [/^NODE_OPTIONS$/, /^LD_/, /^PATH$/, /^HOME$/, /_BIN$/]
const ENV_KEY = /^[A-Z][A-Z0-9_]*$/

/**
 * Keys havn.env may never carry, even if the app reads them. systemd lets an
 * EnvironmentFile override the unit's own Environment= lines, so anything
 * here would let a file havn once wrote change what runs outside the fence or
 * where it connects. tests/havn-root.test.ts scans src/ and scripts/ for env
 * reads: every key found must be in ENV_ALLOW or match one of these.
 */
export const ENV_NEVER = [
  { match: /^NODE_/, why: 'changes how Node loads code or trusts certificates' },
  { match: /^LD_/, why: 'changes which libraries load' },
  { match: /^(PATH|HOME)$/, why: 'decides which programs and settings run; the unit sets it' },
  { match: /(_BIN|_PATH)$/, why: 'names a program to run' },
  { match: /^GIT_/, why: 'git runs commands from its env; safe-git and the unit set these' },
  { match: /^SSH_/, why: 'ssh runs commands from its env' },
  { match: /^(BASH_ENV|ENV|SHELL|COMSPEC)$/, why: 'a shell runs it' },
  { match: /_PROXY$/, why: 'decides where traffic goes' },
  // The root-owned gog shim stays byte-identical to shimSource (Task 4), so it
  // still reads HAVN_GOG_REAL. The control is here: havn.env can never set it,
  // and the unit sets it to /usr/local/bin/gog.
  { match: /^HAVN_/, why: 'operator settings read on the operator machine, and HAVN_GOG_REAL, which the unit sets' },
  { match: /^EGRESS/, why: 'fence policy; only root-owned /etc/havn/egress.env and the unit set it' },
  { match: /^SSL_CERT_/, why: 'decides which certificates are trusted' },
  { match: /^(TMPDIR|XDG_[A-Z0-9_]*)$/, why: 'where programs keep runtime files and look for config' },
  { match: /^NPM_CONFIG_/, why: 'npm settings, which can run scripts' },
  { match: /^(PYTHON|PERL|RUBY)/, why: 'interpreter load paths' },
  { match: /^CLAUDE_CONFIG_DIR$/, why: 'where the Claude CLI reads settings that can run commands' },
  { match: /^ANTHROPIC_(BASE_URL|AUTH_TOKEN)$/, why: 'routes model traffic; only the app sets it, for the privacy relay' },
  { match: /^(AGENT_PROJECT_ROOT|AGENT_STORE_DIR|AGENT_VAULT_DIR|DASHBOARD_JOBS_FILE)$/, why: 'dev and test overrides of where the app lives and keeps state; the layout fixes these on a box' },
  { match: /^GOG_(ACCESS_TOKEN|RELAY_TOKENS|ACCOUNT)$/, why: 'set by the bot for each gog call' },
  { match: /^(INVOCATION_ID|XPC_SERVICE_NAME|CLAUDECODE|CLAUDE_CODE_SSE_PORT)$/, why: 'set by the service manager or the Claude CLI, never configuration' },
  { match: /^(VULTR_API_KEY|CLOUDFLARE_API_TOKEN|CLOUDFLARE_ZONE_ID|GITHUB_DEPLOY_TOKEN|TAILSCALE_AUTH_KEY)$/, why: 'operator credentials, never on a box' },
  { match: /^CLAUDE_CODE_USE_/, why: 'sends Claude Code to another provider, past the privacy relay' },
  { match: /^SELFTEST_/, why: 'test only' },
]

/** Keys the app reads from its env file and that change nothing about what runs. */
export const ENV_ALLOW = new Set([
  'AGENT_MODEL',
  'AGENT_RUNTIME',
  'AGENT_RUNTIME_CRON',
  'AI_BASE_URL',
  'AI_HISTORY_MAX_BYTES',
  'AI_MCP',
  'AI_MODEL',
  'AI_MODEL_CHEAP',
  'AI_MODEL_STRONG',
  'AI_PROVIDER',
  'ALLOWED_CHAT_ID',
  'ANTHROPIC_API_KEY',
  'APP_NAME',
  'ASSISTANT_NAME',
  'AUDIT_DIR',
  'AUDIT_WITNESS_TOKEN',
  'AUDIT_WITNESS_URL',
  'AZURE_API_KEY',
  'AZURE_API_VERSION',
  'AZURE_RESOURCE_NAME',
  'CALENDAR_ACCOUNT',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'COCKPIT_5H_TOKEN_CAP',
  'COCKPIT_DAILY_SESSION_CAP',
  'COCKPIT_DAILY_TOKEN_CAP',
  'CONNECT_BOX_ID',
  'CONNECT_HANDOFF_KEY',
  'CONNECT_RELAY_URL',
  'DASHBOARD_DATA_DIR',
  'DASHBOARD_DIR',
  'DISCORD_ALLOWED_USERS',
  'DISCORD_BOT_TOKEN',
  'ELEVENLABS_API_KEY',
  'GITHUB_TOKEN',
  'GMAIL_CLEANUP_ACCOUNT',
  'GMAIL_CLEANUP_CHAT_ID',
  // Read by gog (the Google CLI) from the bot's environment, not by the app,
  // so the source scan cannot see it; tests list it in EXTERNAL_ENV_KEYS. It
  // unlocks gog's file keyring and changes nothing about what runs.
  'GOG_KEYRING_PASSWORD',
  'GOOGLE_API_KEY',
  'GOOGLE_MAPS_API_KEY',
  'HTTP_BEARER_TOKEN',
  'HTTP_PORT',
  'LIVE_MODEL',
  'LIVE_PROVIDER',
  'LIVE_VOICE',
  'LOG_DEST',
  'LOG_LEVEL',
  'MAPS_PROVIDER',
  'MAPS_PROXY_TOKEN',
  'MAPS_PROXY_URL',
  'MONTHLY_AUDIT',
  'MS_ACCOUNT',
  'MS_CLIENT_ID',
  'MS_TENANT_ID',
  'OPENAI_API_KEY',
  'OPEN_MODEL_API_KEY',
  'OWNER_NAME',
  'PLATFORM',
  'PRIMARY_CHAT_ID',
  'PRIVACY',
  'PRIVACY_FINDER',
  'PUBLIC_HOSTNAME',
  'REQUEST_EMAIL',
  'REVIEW_LINK',
  'SCHEDULER_ENABLED',
  'SEND_RECIPIENT_LIMIT',
  'SERVICE_LABEL',
  'SERVICE_NAME',
  'SESSION_MAX_AGE_HOURS',
  'SESSION_MAX_MESSAGES',
  'SESSION_ROTATE_SUMMARY',
  'SHORTCUT_WAIT_SECONDS',
  'SLACK_ALLOWED_USERS',
  'SLACK_APP_TOKEN',
  'SLACK_BOT_TOKEN',
  'SUPPORT_EMAIL',
  'SYNC_BRANCH',
  'SYNC_REMOTE',
  'TEAMS_APP_ID',
  'TEAMS_APP_SECRET',
  'TEAMS_TENANT_ID',
  'TELEGRAM_BOT_TOKEN',
  'TIMEZONE',
  'TIPS',
  'TOOL_GUARD',
  'TTS_VOICE',
  'UPDATE_NOTICE',
  'VAULT_KEY_BACKEND',
  'VOICE_LINK_GRACE_MINUTES',
  'VOICE_LINK_TTL_HOURS',
  'VOICE_TRANSCRIPT_DAYS',
  'WATCHDOG_TIMEOUT_MIN',
])

/** Per-mailbox names (src/imap/store.ts): IMAP_ACCOUNT_<MAILBOX>, IMAP_PASSWORD_<MAILBOX>. Data only. */
export const ENV_ALLOW_PREFIXES = ['IMAP_ACCOUNT_', 'IMAP_PASSWORD_']

const neverAllowed = (key) => ENV_NEVER.some((r) => r.match.test(key)) || ENV_DENY.some((r) => r.test(key))
/** True for a key havn.env may hold. ENV_NEVER and ENV_DENY win over ENV_ALLOW. */
export const envKeyAllowed = (key) =>
  ENV_KEY.test(key) && (ENV_ALLOW.has(key) || ENV_ALLOW_PREFIXES.some((p) => key.startsWith(p) && key.length > p.length)) && !neverAllowed(key)

/**
 * Exactly the keys first-run setup can write (buildEnvContent and renderEnv in
 * src/setup). store/setup-env is writable by anything running as havn,
 * fenced tools included, so it may carry only what setup itself emits; a
 * drift test renders every option and checks this list. All are in ENV_ALLOW.
 */
export const SETUP_ENV_ALLOW = new Set([
  'TELEGRAM_BOT_TOKEN',
  'ALLOWED_CHAT_ID',
  'SLACK_BOT_TOKEN',
  'SLACK_APP_TOKEN',
  'SLACK_ALLOWED_USERS',
  'DISCORD_BOT_TOKEN',
  'DISCORD_ALLOWED_USERS',
  'TEAMS_APP_ID',
  'TEAMS_APP_SECRET',
  'TEAMS_TENANT_ID',
  'TIMEZONE',
  'MONTHLY_AUDIT',
  'AGENT_RUNTIME',
  'AI_PROVIDER',
  'AI_MODEL',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GOOGLE_API_KEY',
])

/**
 * Characters that make systemd's EnvironmentFile parser and the app's own
 * reader (src/env.ts) see different things: a bare \r is a line break to
 * systemd, quotes and backslashes are interpreted (and a trailing backslash
 * joins the next line), and other control characters have no business in a
 * setting. A value with any of them is dropped whole.
 */
// eslint-disable-next-line no-control-regex
const UNSAFE_VALUE = /[\u0000-\u001f\u007f"'\\]/

/** `KEY=value` with an allowed key and a value both parsers read the same way. */
function envLineAllowed(line) {
  const eq = line.indexOf('=')
  if (eq <= 0) return false
  if (!envKeyAllowed(line.slice(0, eq))) return false
  return !UNSAFE_VALUE.test(line.slice(eq + 1))
}

/** One line of an env file, with a single trailing \r (CRLF) removed and nothing else. */
const stripCr = (raw) => (raw.endsWith('\r') ? raw.slice(0, -1) : raw)

/** filterEnv, then only the keys setup writes. */
export function filterSetupEnv(text) {
  return filterEnv(text).split('\n').filter((l) => l && SETUP_ENV_ALLOW.has(l.slice(0, l.indexOf('=')))).map((l) => `${l}\n`).join('')
}

/** Keep `KEY=value` lines whose key is allowed. Drop comments and everything else. */
export function filterEnv(text) {
  let out = ''
  for (const raw of String(text).split('\n')) {
    const line = stripCr(raw)
    if (envLineAllowed(line)) out += `${line}\n`
  }
  return out
}

/**
 * Existing allowed lines keep their place (comments are dropped); a key setup also has
 * takes setup's value; new keys go at the end. An existing key that is not
 * allowed is dropped, so one planted before this release does not survive.
 * The names of dropped KEY= lines (or `line N` for anything else that is not
 * blank) go into `dropped`, never their values.
 */
function mergeEnv(existing, incoming, dropped = []) {
  const add = new Map()
  for (const line of incoming.split('\n')) {
    if (!line) continue
    add.set(line.slice(0, line.indexOf('=')), line)
  }
  const out = []
  const lines = existing.split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  for (const [i, raw] of lines.entries()) {
    const line = stripCr(raw)
    // Only allowed KEY=value lines survive: no comments or blank lines, so
    // nothing can hide a line break that systemd would read and we did not.
    if (!envLineAllowed(line)) {
      const eq = line.indexOf('=')
      if (eq > 0 && ENV_KEY.test(line.slice(0, eq))) dropped.push(line.slice(0, eq))
      else if (line.trim() && !line.startsWith('#')) dropped.push(`line ${i + 1}`)
      continue
    }
    const key = line.slice(0, line.indexOf('='))
    if (add.has(key)) {
      out.push(add.get(key))
      add.delete(key)
    } else {
      out.push(line)
    }
  }
  for (const line of add.values()) out.push(line)
  return out.length ? `${out.join('\n')}\n` : ''
}

// ---------- Small pure helpers ----------

/** Numeric compare of two x.y.z versions. Throws on anything else. */
export function compareVersions(a, b) {
  if (!PLAIN_VERSION.test(a) || !PLAIN_VERSION.test(b)) throw new Error(`not a version: ${a} / ${b}`)
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i]
  return 0
}

/** The hash from `sha256sum` output (`<hex>  name`), lower case, or null. */
export function parseSha256File(text) {
  const m = /^([0-9a-fA-F]{64})(\s|$)/.exec(String(text).trim())
  return m ? m[1].toLowerCase() : null
}

function inside(dir, p) {
  const rel = relative(dir, p)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

/**
 * Every symlink under `dir` that is not allowed. A link is allowed only when
 * it is relative, sits inside one of the CODE_PATHS entries, and resolves
 * inside that same entry. So node_modules/.bin/tsc -> ../typescript/bin/tsc
 * passes, while dist/x -> ../store/y (root code loading a havn file after the
 * swap), any absolute link and any link at the top of the tree fail. The
 * walk never descends into a link; each link is then also resolved with
 * realpath, which must succeed and stay inside the same entry.
 */
export function findEscapingLinks(dir) {
  const realDir = realpathSync(dir)
  const bad = []
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name)
      const st = lstatSync(p)
      if (st.isSymbolicLink()) {
        const to = readlinkSync(p)
        const top = relative(dir, p).split(sep)[0]
        const home = join(dir, top)
        const lexical = !isAbsolute(to) && p !== home && CODE_PATHS.includes(top) && inside(home, resolve(dirname(p), to))
        // Also as the kernel resolves it: a target that runs through another
        // link can land somewhere the lexical check did not see. Dangling is
        // refused. Root calls this only on a tree it owns, so it holds still.
        let real = null
        if (lexical) {
          try { real = realpathSync(p) } catch { real = null }
        }
        const ok = lexical && real !== null && inside(join(realDir, top), real)
        if (!ok) bad.push(p)
      } else if (st.isDirectory()) {
        walk(p)
      }
    }
  }
  walk(dir)
  return bad
}

/**
 * Regular files under `dir` with a hard link outside it: the link count is
 * higher than the names found inside. npm ci makes in-tree hard links (esbuild
 * links its platform binary), which are fine; a link to a file elsewhere
 * would let root's chown reach outside the stage.
 */
export function findOutsideHardlinks(dir) {
  const seen = new Map()
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name)
      const st = lstatSync(p)
      if (st.isDirectory()) walk(p)
      else if (st.isFile() && st.nlink > 1) {
        const k = `${st.dev}:${st.ino}`
        const e = seen.get(k) ?? { path: p, nlink: st.nlink, count: 0 }
        e.count++
        seen.set(k, e)
      }
    }
  }
  walk(dir)
  return [...seen.values()].filter((e) => e.count < e.nlink).map((e) => e.path)
}

// ---------- Files root reads and writes ----------

/**
 * Read a small file without following a final symlink. Throws Plain(reason)
 * for a link, a non-regular file, the wrong owner, an oversize file, or (with
 * singleLink, for files in havn-writable places) a file with more than one
 * hard link.
 * Returns null when it does not exist.
 */
function readNoFollow(path, maxBytes, reason, ownerUid, singleLink = false) {
  let fd
  try {
    fd = openSync(path, NOFOLLOW_READ)
  } catch (err) {
    if (err && err.code === 'ENOENT') return null
    throw new Plain(reason, err && err.code === 'ELOOP' ? 'a link' : String(err && err.code))
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) throw new Plain(reason, 'not a regular file')
    // A hard link to a file elsewhere would let havn point root at it.
    if (singleLink && st.nlink !== 1) throw new Plain(reason, 'a hard link')
    if (ownerUid !== undefined && st.uid !== ownerUid) throw new Plain(reason, 'wrong owner')
    if (st.size > maxBytes) throw new Plain(reason, 'too large')
    const buf = Buffer.alloc(maxBytes + 1)
    let n = 0
    for (;;) {
      const r = readSync(fd, buf, n, buf.length - n, null)
      if (r === 0) break
      n += r
      if (n > maxBytes) throw new Plain(reason, 'too large')
    }
    return buf.subarray(0, n).toString('utf-8')
  } finally {
    closeSync(fd)
  }
}

/**
 * Create or truncate `path` without following a final link. It is created
 * 0600, given its owner (when one is passed) and its final mode through the
 * fd, and only then written, so the content is never readable more widely
 * than `mode` allows.
 */
function writeNoFollow(path, content, mode, owner, fchown = fchownSync) {
  const fd = openSync(path, FS.O_WRONLY | FS.O_CREAT | FS.O_TRUNC | FS.O_NOFOLLOW, 0o600)
  try {
    if (owner) fchown(fd, owner.uid, owner.gid)
    fchmodSync(fd, mode)
    writeSync(fd, content)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function unlinkQuiet(path) {
  try { unlinkSync(path) } catch { /* gone already, or a directory we will not remove */ }
}

/** A root-owned directory: created if missing, refused if it is a link. */
function ensureDir(path, mode, deps) {
  mkdirSync(path, { recursive: true, mode })
  const st = lstatSync(path)
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Plain('the update could not be prepared', `${path} is not a directory`)
  deps.chown(path, 0, 0)
  // chmod through the path is safe: it is a directory root just checked, in a root-owned parent.
  const fd = openSync(path, FS.O_RDONLY | FS.O_DIRECTORY | FS.O_NOFOLLOW)
  try { fchmodSync(fd, mode) } finally { closeSync(fd) }
}

/**
 * The real chown: never follows a link. Files and directories are opened with
 * O_NOFOLLOW and changed through the fd, so a path swapped for a link between
 * the walk's lstat and here fails instead of reaching outside. Modes become
 * 0755 for directories and executables and 0644 for other files, which also
 * drops setuid, setgid and group or other write.
 */
export function fixOwner(path, uid, gid, hooks = {}) {
  const st = lstatSync(path)
  if (st.isSymbolicLink()) {
    lchownSync(path, uid, gid)
    return
  }
  hooks.afterLstat?.()
  const flags = NOFOLLOW_READ | (st.isDirectory() ? FS.O_DIRECTORY : 0)
  const fd = openSync(path, flags)
  try {
    const fst = fstatSync(fd)
    if (fst.ino !== st.ino || fst.dev !== st.dev) throw new Error(`${path} changed under us`)
    fchownSync(fd, uid, gid)
    const mode = fst.isDirectory() || (fst.mode & 0o111) ? 0o755 : 0o644
    fchmodSync(fd, mode)
  } finally {
    closeSync(fd)
  }
}

/**
 * Set ownership on a tree, top-down, never descending into a link. Top-down
 * matters: once a directory is root's, nobody else can rename what is in it.
 * Only regular files, directories and links are allowed.
 */
function chownTree(path, uid, gid, deps) {
  const st = lstatSync(path)
  if (!st.isFile() && !st.isDirectory() && !st.isSymbolicLink()) {
    throw new Plain('the release contains something that is not a file', path)
  }
  deps.chown(path, uid, gid)
  if (st.isDirectory()) for (const name of readdirSync(path)) chownTree(join(path, name), uid, gid, deps)
}

/** uid (from /etc/passwd) and gid (the group of the same name, from /etc/group). */
function lookupIds(name) {
  const field = (file) => {
    for (const line of readFileSync(file, 'utf-8').split('\n')) {
      const parts = line.split(':')
      if (parts[0] === name && parts.length > 2 && /^\d+$/.test(parts[2])) return Number(parts[2])
    }
    throw new Error(`no ${name} in ${file}`)
  }
  return { uid: field('/etc/passwd'), gid: field('/etc/group') }
}

// ---------- Default deps ----------

function defaultRun(file, args, opts = {}) {
  return new Promise((resolveRun) => {
    const cap = 1024 * 1024
    let stdout = ''
    let stderr = ''
    const child = spawn(file, args, {
      cwd: opts.cwd,
      env: opts.env ?? { PATH: UNIT_PATH },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: opts.timeoutMs,
      signal: opts.signal,
      killSignal: 'SIGKILL',
    })
    child.stdout.on('data', (d) => { if (stdout.length < cap) stdout += d })
    child.stderr.on('data', (d) => { if (stderr.length < cap) stderr += d })
    child.on('error', (err) => resolveRun({ code: 127, stdout, stderr: `${stderr}${err.message}` }))
    child.on('close', (code) => resolveRun({ code: code === null ? 1 : code, stdout, stderr }))
  })
}

function resolveDeps(deps = {}) {
  return {
    run: defaultRun,
    fetch: (url, init) => globalThis.fetch(url, init),
    now: Date.now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    chown: fixOwner,
    fchown: fchownSync,
    lookup: lookupIds,
    log: (msg) => process.stderr.write(`havn-root: ${msg}\n`),
    restore,
    signals: process,
    proc: realProc,
    ...deps,
    paths: { ...DEFAULT_PATHS, ...(deps.paths ?? {}) },
  }
}

const baseEnv = () => ({ PATH: UNIT_PATH })

/** Reads from /proc, so a lock can tell a live holder from a reused pid. Linux only. */
const realProc = {
  bootId() {
    try { return readFileSync('/proc/sys/kernel/random/boot_id', 'utf-8').trim() } catch { return null }
  },
  /** Field 22 of /proc/<pid>/stat (start time in clock ticks since boot), or null. */
  startTime(pid) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf-8')
      // comm (field 2) is in parentheses and may hold spaces; fields from 3 on follow the last ')'.
      const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      return rest[22 - 3] ?? null
    } catch {
      return null
    }
  },
  ownerUid(pid) {
    try { return lstatSync(`/proc/${pid}`).uid } catch { return null }
  },
}

// ---------- Lock ----------

const selfPid = (deps) => deps.selfPid ?? process.pid

function lockRecord(deps) {
  const pid = selfPid(deps)
  return { pid, boot: deps.proc.bootId(), start: deps.proc.startTime(pid) }
}

function readLock(path) {
  try {
    const v = JSON.parse(readNoFollow(path, 1024, 'lock') ?? 'null')
    return v && typeof v === 'object' ? v : null
  } catch {
    return null
  }
}

const sameLock = (a, b) => !!a && !!b && a.pid === b.pid && a.boot === b.boot && a.start === b.start

/**
 * Live only when the same process still holds it: same boot, same pid with
 * the same start time, and that process is root's. A reused pid, a lock from
 * before a reboot or an unreadable lock is stale.
 */
function lockIsLive(l, deps) {
  if (!l || !Number.isInteger(l.pid) || l.pid <= 0 || l.pid === selfPid(deps)) return false
  const boot = deps.proc.bootId()
  if (!boot || l.boot !== boot) return false
  const start = deps.proc.startTime(l.pid)
  if (!start || l.start !== start) return false
  return deps.proc.ownerUid(l.pid) === 0
}

/**
 * Create `path` holding `body`; false when it already exists. The content is
 * written to a temp file in the same folder first and hard-linked into place
 * (link fails with EEXIST just as O_EXCL does), so `path` never exists empty.
 */
function createExclusive(path, body, deps) {
  const tmp = `${path}.${selfPid(deps)}.new`
  unlinkQuiet(tmp)
  writeNoFollow(tmp, body, 0o644)
  try {
    ;(deps.link ?? linkSync)(tmp, path)
    return true
  } catch (err) {
    if (err && err.code === 'EEXIST') return false
    throw err
  } finally {
    unlinkQuiet(tmp)
  }
}

/**
 * One root step at a time. The lock lives in /run/havn-update (tmpfs, so a
 * reboot clears it) and records pid, boot id and process start time.
 *
 * Taking over a stale lock goes through a second exclusive file,
 * lock.takeover, so only one process at a time may replace it: the holder
 * re-checks the lock, writes a new one under a temp name, renames it over
 * and reads it back, then removes lock.takeover. A lock.takeover left by a
 * dead process is removed, and that attempt gives up (the next one goes
 * through). Returns a release function, or null when a live run holds it.
 */
export function takeLock(deps) {
  const path = deps.paths.lock
  ensureDir(dirname(path), 0o755, deps)
  const mine = lockRecord(deps)
  const body = `${JSON.stringify(mine)}\n`
  const release = () => {
    try { if (sameLock(readLock(path), mine)) unlinkSync(path) } catch { /* a later run sees it stale */ }
  }
  if (createExclusive(path, body, deps)) return release
  if (lockIsLive(readLock(path), deps)) return null

  const gate = `${path}.takeover`
  if (!createExclusive(gate, body, deps)) {
    if (!lockIsLive(readLock(gate), deps)) unlinkQuiet(gate)
    return null
  }
  try {
    deps.onTakeover?.()
    if (lockIsLive(readLock(path), deps)) return null
    const tmp = `${path}.${mine.pid}.tmp`
    unlinkQuiet(tmp)
    writeNoFollow(tmp, body, 0o644)
    renameSync(tmp, path)
    return sameLock(readLock(path), mine) ? release : null
  } finally {
    if (sameLock(readLock(gate), mine)) unlinkQuiet(gate)
  }
}

// ---------- Status ----------

/** Write the status the bot reads: temp file and rename, 0644, in a 0755 directory. */
export function writeStatus(s, path = UPDATE_STATUS_FILE) {
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true, mode: 0o755 })
  const st = lstatSync(dir)
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${dir} is not a directory`)
  const dfd = openSync(dir, FS.O_RDONLY | FS.O_DIRECTORY | FS.O_NOFOLLOW)
  try { fchmodSync(dfd, 0o755) } finally { closeSync(dfd) }
  const tmp = join(dir, `.status.${process.pid}.tmp`)
  unlinkQuiet(tmp)
  writeNoFollow(tmp, `${JSON.stringify(s)}\n`, 0o644)
  renameSync(tmp, path)
}

// ---------- The request ----------

/**
 * 'none' (no file), 'bad' or 'ok'. The file is havn's, so it is opened with
 * O_NOFOLLOW, checked with fstat, and removed whatever it held. Only
 * want: latest is accepted; nothing else in it is used.
 */
function readRequest(path) {
  const parent = dirname(path)
  try {
    if (lstatSync(parent).isSymbolicLink()) return 'bad'
  } catch {
    return 'none'
  }
  let text
  try {
    text = readNoFollow(path, MAX_REQUEST_BYTES, 'bad request', undefined, true)
  } catch {
    unlinkQuiet(path)
    return 'bad'
  }
  if (text === null) return 'none'
  unlinkQuiet(path)
  try {
    const body = JSON.parse(text)
    return body && typeof body === 'object' && body.want === 'latest' ? 'ok' : 'bad'
  } catch {
    return 'bad'
  }
}

/** The version in a root-owned tree, or '' when it cannot be read. */
function readVersion(dir) {
  try {
    const v = (readNoFollow(join(dir, 'VERSION'), 64, 'no version') ?? '').trim()
    return PLAIN_VERSION.test(v) ? v : ''
  } catch {
    return ''
  }
}

// ---------- Stage ----------

async function download(url, maxBytes, deps) {
  let res
  try {
    res = await deps.fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
  } catch (err) {
    throw new Plain(NOT_READY, String(err && err.message))
  }
  if (!res.ok) throw new Plain(NOT_READY, `HTTP ${res.status} for ${url}`)
  const len = Number(res.headers?.get?.('content-length') ?? 0)
  if (len > maxBytes) throw new Plain(NOT_READY, `${url} is too large`)
  let buf
  try {
    buf = Buffer.from(await res.arrayBuffer())
  } catch (err) {
    throw new Plain(NOT_READY, String(err && err.message))
  }
  if (buf.length > maxBytes) throw new Plain(NOT_READY, `${url} is too large`)
  return buf
}

/** Run a command as havn-build with nothing but PATH and HOME set. */
function asBuild(cmd, cwd, home, deps, timeoutMs) {
  return deps.run('runuser', ['-u', BUILD_USER, '--', '/usr/bin/env', '-i', `PATH=${UNIT_PATH}`, `HOME=${home}`, ...cmd], {
    cwd,
    env: baseEnv(),
    timeoutMs,
  })
}

/** Kill anything havn-build left running, so the tree holds still while root takes it back. */
async function stopBuildProcesses(deps) {
  await deps.run('pkill', ['-KILL', '-u', BUILD_USER], { env: baseEnv() })
  for (let i = 0; i < 25; i++) {
    const r = await deps.run('pgrep', ['-u', BUILD_USER], { env: baseEnv() })
    if (r.code === 1) return
    await deps.sleep(200)
  }
  throw new Plain('the update could not be prepared', 'build processes would not stop')
}

/** Kill build processes, take the tree back as root:root, then look for links out. */
async function takeBack(dir, deps) {
  await stopBuildProcesses(deps)
  // Hard links first: chown changes the inode, so one reaching outside must
  // be refused before root touches it.
  const hard = findOutsideHardlinks(dir)
  if (hard.length) throw new Plain('release contains a hard link', hard.slice(0, 3).join(', '))
  chownTree(dir, 0, 0, deps)
  const bad = findEscapingLinks(dir)
  if (bad.length) throw new Plain('release contains a link outside itself', bad.slice(0, 3).join(', '))
}

function removeStages(staging) {
  let names = []
  try { names = readdirSync(staging) } catch { return }
  // rmSync never follows links; anything havn-build made was killed first.
  for (const n of names) if (n.startsWith('stage-')) rmSync(join(staging, n), { recursive: true, force: true })
}

/** Every file root installs outside the app tree, from deploy/root. */
const ROOT_SIDE_FILES = () => [TOOL_FILE, ...ROOT_UNITS, ...ETC_FILES]
/** deploy/havn.service.template, which move renders into havn.service. Read like the root files. */
export const UNIT_TEMPLATE = 'havn.service.template'
const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/
const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024

const tarString = (b, off, len) => {
  const end = b.indexOf(0, off)
  return b.toString('utf-8', off, end === -1 || end > off + len ? off + len : end)
}
const tarOctal = (b, off, len) => {
  const t = tarString(b, off, len).trim()
  if (!/^[0-7]*$/.test(t)) throw new Plain('the release could not be unpacked', 'bad tar header')
  return t ? parseInt(t, 8) : 0
}

/** The `path` record of a pax extended header, or null. */
function paxPath(body) {
  let at = 0
  while (at < body.length) {
    const sp = body.indexOf(0x20, at)
    if (sp === -1) break
    const len = Number(body.toString('utf-8', at, sp))
    if (!Number.isInteger(len) || len <= 0) break
    const rec = body.toString('utf-8', sp + 1, at + len - 1)
    if (rec.startsWith('path=')) return rec.slice(5)
    at += len
  }
  return null
}

/**
 * Root-side files straight from the checked archive bytes (ruling R22), read
 * in memory: nothing is unpacked to disk and no tree is read, so no build step
 * (an npm lifecycle script included) can change what root later installs as
 * the root tool or a root unit. A deploy/root entry with a `.` or `..` part
 * or an odd name, a named file that is not a regular file, or a name given
 * twice is refused; a nested entry is skipped with a note to `log`. Returns name -> content for the files the release ships.
 */
export function readRootSide(tarGz, log = () => {}) {
  const bad = (detail) => new Plain('the release root files are not plain files', detail)
  let b
  try {
    b = gunzipSync(tarGz, { maxOutputLength: MAX_UNPACKED_BYTES })
  } catch (err) {
    throw new Plain('the release could not be unpacked', String(err && err.message))
  }
  const want = new Set(ROOT_SIDE_FILES())
  const out = new Map()
  let prefix = null
  let longName = null
  for (let off = 0; off + 512 <= b.length;) {
    const h = b.subarray(off, off + 512)
    if (h.every((x) => x === 0)) break
    const size = tarOctal(h, 124, 12)
    const type = String.fromCharCode(h[156] || 0x30)
    const bodyAt = off + 512
    if (bodyAt + size > b.length) throw new Plain('the release could not be unpacked', 'truncated archive')
    const body = b.subarray(bodyAt, bodyAt + size)
    off = bodyAt + Math.ceil(size / 512) * 512
    if (type === 'g') continue
    if (type === 'x' || type === 'L') {
      longName = type === 'x' ? paxPath(body) : tarString(body, 0, body.length)
      continue
    }
    const pre = tarString(h, 345, 155)
    const name = longName ?? (pre ? `${pre}/${tarString(h, 0, 100)}` : tarString(h, 0, 100))
    longName = null
    if (prefix === null) prefix = name.split('/')[0]
    if (name === `${prefix}/VERSION`) {
      if (type !== '0' && type !== '\0') throw bad(`${name} is not a regular file`)
      if (out.has('VERSION')) throw bad(`${name} appears twice`)
      if (size > 64) throw bad(`${name} is too large`)
      out.set('VERSION', body.toString('utf-8'))
      continue
    }
    if (name === `${prefix}/deploy/${UNIT_TEMPLATE}`) {
      if (type !== '0' && type !== '\0') throw bad(`${name} is not a regular file`)
      if (out.has(UNIT_TEMPLATE)) throw bad(`${name} appears twice`)
      if (size > ROOT_FILE_MAX) throw bad(`${name} is too large`)
      out.set(UNIT_TEMPLATE, body.toString('utf-8'))
      continue
    }
    const m = /^([^/]*)\/deploy\/root\/(.*)$/.exec(name)
    if (!m) continue
    const rest = m[2].replace(/\/$/, '')
    if (rest === '') continue
    if (m[1] !== prefix) throw bad(name)
    // deploy/root stays flat (a test keeps it so): root installs by plain name
    // only. A nested entry is never installed, so a release that grows one is
    // noted and skipped rather than failing the whole update. A `.` or `..`
    // segment is still refused.
    if (rest.includes('/')) {
      if (!rest.split('/').every((seg) => PLAIN_NAME.test(seg))) throw bad(name)
      log(`release has deploy/root/${rest}, which root does not install; skipped`)
      continue
    }
    if (!PLAIN_NAME.test(rest)) throw bad(name)
    if (!want.has(rest)) continue
    if (type !== '0' && type !== '\0') throw bad(`${name} is not a regular file`)
    if (out.has(rest)) throw bad(`${name} appears twice`)
    if (size > ROOT_FILE_MAX) throw bad(`${name} is too large`)
    out.set(rest, body.toString('utf-8'))
  }
  return out
}

/**
 * Download, check, unpack and build the latest release in
 * /var/lib/havn-update/stage-<version>. Returns a root-owned tree with no
 * links that leave it. Changes nothing outside the staging directory.
 */
export async function stage(depsIn) {
  const deps = resolveDeps(depsIn)
  const S = deps.paths.staging
  const build = deps.lookup(BUILD_USER)
  ensureDir(S, 0o755, deps)
  await stopBuildProcesses(deps)
  removeStages(S)
  const dl = join(S, 'download')
  const home = join(S, 'home')
  rmSync(dl, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
  ensureDir(dl, 0o755, deps)
  // Its own fd, not fixOwner: that would reset the mode to 0755.
  mkdirSync(home, { mode: 0o700 })
  const hfd = openSync(home, FS.O_RDONLY | FS.O_DIRECTORY | FS.O_NOFOLLOW)
  try {
    deps.fchown(hfd, build.uid, build.gid)
    fchmodSync(hfd, 0o700)
  } finally {
    closeSync(hfd)
  }

  const tar = await download(TARBALL_URL, MAX_TARBALL_BYTES, deps)
  const shaText = (await download(SHA256_URL, MAX_SHA_BYTES, deps)).toString('utf-8')
  // The sha256 comes from the same GitHub release as the tarball, so it
  // catches a corrupt or truncated download, not a tampered release. Anyone
  // who can replace one asset can replace both.
  const want = parseSha256File(shaText)
  if (!want) throw new Plain('checksum mismatch', 'the .sha256 asset is not sha256sum output')
  const got = createHash('sha256').update(tar).digest('hex')
  if (got !== want) throw new Plain('checksum mismatch', `${got} != ${want}`)
  const archive = join(dl, 'havn-src.tar.gz')
  writeNoFollow(archive, tar, 0o644)
  // Before any havn-build step, from the bytes that just passed the check.
  const rootFiles = readRootSide(tar, deps.log)

  const incoming = join(S, 'stage-incoming')
  mkdirSync(incoming, { mode: 0o755 })
  deps.chown(incoming, build.uid, build.gid)
  const x = await asBuild(['tar', '-xzf', archive, '-C', incoming, '--strip-components=1', '--no-same-owner', '--no-same-permissions'], incoming, home, deps, 5 * 60_000)
  if (x.code !== 0) throw new Plain('the release could not be unpacked', x.stderr.slice(0, 300))
  await takeBack(incoming, deps)

  const version = readVersion(incoming)
  if (!version) throw new Plain('the release has no version number')
  const dir = join(S, `stage-${version}`)
  renameSync(incoming, dir)

  // Hand it back to havn-build for npm. Root owns it again right after.
  chownTree(dir, build.uid, build.gid, deps)
  const ci = await asBuild(['npm', 'ci', '--no-audit', '--no-fund', '--onnxruntime-node-install=skip'], dir, home, deps, 20 * 60_000)
  if (ci.code !== 0) {
    await stopBuildProcesses(deps)
    throw new Plain('the new release could not be installed', ci.stderr.slice(-300))
  }
  const b = await asBuild(['npm', 'run', 'build'], dir, home, deps, 10 * 60_000)
  if (b.code !== 0) {
    await stopBuildProcesses(deps)
    throw new Plain('the new release could not be built', b.stderr.slice(-300))
  }
  // .mcp.json names commands that run, so it is root-owned code on a locked
  // box: the release renders it here, for the final install path, and swap
  // moves it in with everything else.
  const mcp = await asBuild(['/usr/bin/node', join('dist', 'scripts', 'render-mcp.js'), dir, deps.paths.root], dir, home, deps, 60_000)
  if (mcp.code !== 0) {
    await stopBuildProcesses(deps)
    throw new Plain('the new release could not be built', mcp.stderr.slice(-300))
  }
  await takeBack(dir, deps)
  return { dir, version, rootFiles }
}

// ---------- Swap and restore ----------

function exists(p) {
  try { lstatSync(p); return true } catch { return false }
}

/**
 * Written to a temp name, fsynced, renamed over and the folder fsynced, so a
 * crash leaves either the old manifest or the new one, never an empty file.
 */
export function writeManifest(backupDir, m) {
  const tmp = join(backupDir, `${SWAP_MANIFEST}.tmp`)
  unlinkQuiet(tmp)
  writeNoFollow(tmp, JSON.stringify(m), 0o600)
  renameSync(tmp, join(backupDir, SWAP_MANIFEST))
  const dfd = openSync(backupDir, FS.O_RDONLY | FS.O_DIRECTORY | FS.O_NOFOLLOW)
  try { fsyncSync(dfd) } finally { closeSync(dfd) }
}

function readManifest(backupDir) {
  try {
    const m = JSON.parse(readNoFollow(join(backupDir, SWAP_MANIFEST), 64 * 1024, 'manifest') ?? 'null')
    return m && typeof m === 'object' ? m : null
  } catch {
    return null
  }
}

/**
 * Move the staged code into `target`, keeping what it replaces in
 * `backupDir`. Only CODE_PATHS entries are touched: data folders and owner
 * files are never renamed, chowned or read. Also installs the fixed gog shim
 * (bin/gog, 0755) with bin/package.json marking it CommonJS, since the app's
 * package.json says "type": "module" and the shim uses require().
 *
 * Crash safe: the manifest lists what will move before anything does, is
 * rewritten after every rename, and says complete: true only once all have
 * happened. VERSION moves last. A backup whose manifest is not complete is a
 * swap that died part way, and `recover` puts it back.
 */
export function swap(stageDir, target, backupDir, depsIn) {
  const deps = { chown: fixOwner, log: () => {}, rename: renameSync, writeManifest, ...depsIn }

  // Refuse before moving anything: a link where code should be is not ours.
  for (const p of CODE_PATHS) {
    for (const base of [target, stageDir]) {
      const full = join(base, p)
      if (exists(full) && lstatSync(full).isSymbolicLink()) throw new Plain('the install has a link where code should be', full)
    }
  }

  const shim = readNoFollow(join(stageDir, 'deploy', 'root', 'gog'), 64 * 1024, 'the release has no gog shim')
  if (shim === null) throw new Plain('the release has no gog shim')
  const bin = join(stageDir, 'bin')
  mkdirSync(bin, { recursive: true, mode: 0o755 })
  writeNoFollow(join(bin, 'gog'), shim, 0o755)
  writeNoFollow(join(bin, 'package.json'), '{"type":"commonjs"}\n', 0o644)

  mkdirSync(backupDir, { recursive: true, mode: 0o700 })
  const planned = SWAP_ORDER.filter((p) => exists(join(stageDir, p)))
  const m = { complete: false, stageDir, planned, movedOut: [], movedIn: [] }
  deps.writeManifest(backupDir, m)
  for (const p of planned) {
    const to = join(target, p)
    if (exists(to)) {
      deps.rename(to, join(backupDir, p))
      m.movedOut.push(p)
      deps.writeManifest(backupDir, m)
    }
    deps.rename(join(stageDir, p), to)
    m.movedIn.push(p)
    deps.writeManifest(backupDir, m)
  }
  for (const p of m.movedIn) chownTree(join(target, p), 0, 0, deps)

  // Owner files live in owner/ (havn's); the top-level names are root's links.
  // A real file already there is left alone: moving it is the move's job.
  for (const name of OWNER_FILES) {
    const at = join(target, name)
    if (exists(at)) continue
    // Root creates it in a root-owned directory, so it is root's already.
    symlinkSync(`owner/${name}`, at)
  }
  // Only now is the swap finished; a crash before this line is put back.
  m.complete = true
  deps.writeManifest(backupDir, m)
  return m
}

/**
 * Undo `swap`, complete or not, and safe to run again after it was itself
 * cut short. Progress goes in the manifest (`restoring: true`, `restored`),
 * rewritten after each step, and a name already restored is never touched
 * again.
 *
 * Old code: every name in movedOut or actually present in the backup goes
 * back. One in movedOut but no longer in the backup was put back by a restore
 * that died before recording it, so the target holds the old code and it is
 * left alone. New code: only names swap recorded in movedIn (plus the single
 * in-flight planned name once it has left the stage) are removed, and only
 * when they had no old version. The backup folder is removed only when no
 * code is left in it; otherwise it is kept and this throws.
 */
export function restore(target, backupDir, depsIn) {
  const deps = { log: () => {}, rename: renameSync, writeManifest, ...depsIn }
  // Already finished (the folder goes last): nothing to do.
  if (!exists(backupDir)) return
  const m = readManifest(backupDir) ?? {}
  const only = (a) => (Array.isArray(a) ? a.filter((p) => CODE_PATHS.includes(p)) : [])
  const planned = only(m.planned)
  const movedOut = only(m.movedOut)
  const movedIn = only(m.movedIn)
  const stageDir = typeof m.stageDir === 'string' ? m.stageDir : null
  const restored = only(m.restored)
  const record = () => {
    m.restoring = true
    m.restored = restored
    deps.writeManifest(backupDir, m)
  }
  record()

  // The one name swap may have moved in without recording it.
  const inFlight = planned.find((p) => !movedIn.includes(p))
  const wasMovedIn = (p) => movedIn.includes(p) || (p === inFlight && stageDir !== null && !exists(join(stageDir, p)))

  const old = SWAP_ORDER.filter((p) => movedOut.includes(p) || exists(join(backupDir, p)))
  for (const p of old) {
    if (restored.includes(p)) continue
    if (exists(join(backupDir, p))) {
      // Root-owned code; rmSync removes a link itself and never follows one.
      if (wasMovedIn(p)) rmSync(join(target, p), { recursive: true, force: true })
      deps.rename(join(backupDir, p), join(target, p))
    }
    restored.push(p)
    record()
  }
  for (const p of SWAP_ORDER) {
    if (restored.includes(p) || old.includes(p) || !wasMovedIn(p)) continue
    rmSync(join(target, p), { recursive: true, force: true })
    restored.push(p)
    record()
  }
  const left = CODE_PATHS.filter((p) => exists(join(backupDir, p)))
  if (left.length) throw new Error(`backup ${backupDir} still holds ${left.join(', ')}`)
  rmSync(backupDir, { recursive: true, force: true })
}

/** The code names a backup folder holds. */
const heldCode = (dir) => CODE_PATHS.filter((p) => exists(join(dir, p)))

/**
 * Every backup whose swap or rollback never finished, restored. Only folders
 * named like a backup (v<version>-<ms>) are looked at. Returns the ones put
 * back.
 *
 * A backup that holds code but has no readable manifest is left alone: swap
 * writes the manifest atomically before its first rename, so no crash of this
 * tool leaves that state, only disk damage or hand edits, and the live code is
 * most likely fine. Putting the backup back would roll a healthy box back.
 */
function recoverInterrupted(deps) {
  const P = deps.paths
  let names = []
  try { names = readdirSync(P.backups) } catch { return [] }
  const done = []
  for (const n of names) {
    if (!BACKUP_NAME.test(n)) continue
    const dir = join(P.backups, n)
    try {
      if (!lstatSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    const m = readManifest(dir)
    if (!m) {
      if (heldCode(dir).length) deps.log(`Backup ${n} has no readable record; leaving it alone.`)
      continue
    }
    if (m.complete === true && m.restoring !== true) continue
    deps.log(`putting back an update that did not finish: ${n}`)
    try {
      deps.restore(P.root, dir, deps)
      done.push(n)
    } catch (err) {
      deps.log(`could not put back ${n}: ${err && err.message}`)
    }
  }
  return done
}

function readStatusFile(path) {
  try {
    const s = JSON.parse(readNoFollow(path, 64 * 1024, 'status') ?? 'null')
    return s && typeof s === 'object' && typeof s.state === 'string' ? s : null
  } catch {
    return null
  }
}

/**
 * Boot-time and start-of-update repair (havn-recover.service runs it before
 * havn). Puts back any swap a crash or power cut left half done, and turns a
 * `running` status nobody will finish into a terminal one.
 */
export function recover(depsIn) {
  const deps = resolveDeps(depsIn)
  const release = takeLock(deps)
  if (!release) return { busy: true, restored: [] }
  try {
    return { busy: false, restored: recoverLocked(deps) }
  } finally {
    release()
  }
}

function recoverLocked(deps) {
  const P = deps.paths
  const restored = recoverInterrupted(deps)
  const st = readStatusFile(P.status)
  if (st && st.state === 'running') {
    writeStatus({ state: 'failed', from: readVersion(P.root), reason: 'the update was interrupted', at: deps.now() }, P.status)
  }
  return restored
}

function pruneBackups(dir, keep, deps) {
  let names = []
  try { names = readdirSync(dir) } catch { return }
  const found = names
    .map((n) => ({ n, m: BACKUP_NAME.exec(n) }))
    .filter((e) => e.m)
    // Never one a swap or rollback has not finished with: recover needs it.
    // Never one holding code without a readable record either: it may be
    // someone's only copy.
    .filter((e) => {
      const at = join(dir, e.n)
      const man = readManifest(at)
      if (!man) return heldCode(at).length === 0
      return man.complete === true && man.restoring !== true
    })
    .sort((a, b) => Number(b.m[2]) - Number(a.m[2]))
  for (const e of found.slice(keep)) {
    deps.log(`removing old backup ${e.n}`)
    rmSync(join(dir, e.n), { recursive: true, force: true })
  }
}

// ---------- Restart and health ----------

/**
 * Restart havn and wait for `need` ms of continuous `active`, polling every
 * 5 s. Not active before the first active reading is start-up; any drop after
 * it fails at once rather than restarting the window. That is deliberate:
 * havn runs with Restart=always and RestartSec=70, so a drop means the
 * version crashed and will be down past the limit anyway. Gives up at
 * `giveUp` ms, or early when a stop was asked for.
 */
async function restartHealthy(deps, need = HEALTH_NEED_MS, giveUp = HEALTH_GIVE_UP_MS, stopped = () => false) {
  const r = await deps.run('systemctl', ['restart', SERVICE], { env: baseEnv(), timeoutMs: 120_000 })
  if (r.code !== 0) return false
  const start = deps.now()
  let since = null
  for (;;) {
    if (stopped()) return false
    const a = await deps.run('systemctl', ['is-active', SERVICE], { env: baseEnv(), timeoutMs: 30_000 })
    const t = deps.now()
    if (a.code === 0 && a.stdout.trim() === 'active') {
      if (since === null) since = t
      if (t - since >= need) return true
    } else if (since !== null) {
      return false
    }
    if (t - start >= giveUp) return false
    await deps.sleep(HEALTH_POLL_MS)
  }
}

async function postUpdate(target, deps, signal) {
  const script = join(target, 'dist', 'scripts', 'post-update.js')
  // A stop request kills it (signal), so the rollback starts at once.
  // The preload first (NODE_PATHS_PRELOAD): post-update runs unfenced as havn.
  const preload = join(target, 'dist', 'src', 'hosted', 'node-paths.js')
  const r = await deps.run('runuser', ['-u', APP_USER, '--', '/usr/bin/env', '-i', `PATH=${UNIT_PATH}`, `HOME=${APP_HOME}`, '/usr/bin/node', '--import', preload, script], {
    cwd: target,
    env: baseEnv(),
    timeoutMs: 2 * 60_000,
    signal,
  })
  // Best effort, as in the old updater: skills and CLAUDE.md conventions. The
  // health check decides whether the release is good.
  if (r.code !== 0) deps.log(`post-update exited ${r.code}: ${r.stderr.slice(-300)}`)
}

/**
 * After a healthy update: the root tool, units and settings from the new
 * release, so fixes to the root side ship with releases. Failure never rolls
 * the app back; it is logged and the next update tries again. The running
 * process keeps the code it loaded; havn-update.service is never restarted
 * from inside itself.
 */
async function refreshRootSide(rootFiles, deps) {
  try {
    const c = await syncRootFiles(rootFiles, deps)
    if (c.tool || c.version || c.units.length || c.etc.length) {
      deps.log(`root side refreshed:${c.tool ? ' havn-root.mjs' : ''}${c.version ? ' VERSION' : ''}${[...c.units, ...c.etc].map((n) => ` ${n}`).join('')}`)
    }
    return c
  } catch (err) {
    deps.log(`could not refresh the root tool and units; the next update tries again: ${err && err.message}`)
    return null
  }
}

// ---------- update ----------

const yieldToSignals = () => new Promise((r) => setImmediate(r))

/**
 * Install the latest release, or say why not. Returns the status it wrote,
 * or null when there was no request (a spurious trigger writes nothing).
 */
/** What /update hears when the lock is held by something that is not a running update. */
export const BUSY_REASON = 'another update or move is running; try again in a few minutes'

export async function runUpdate(depsIn) {
  const deps = resolveDeps(depsIn)
  const P = deps.paths
  const req = readRequest(P.request)
  if (req === 'none') return null
  const finish = (s) => {
    const st = { ...s, at: deps.now() }
    writeStatus(st, P.status)
    return st
  }
  const release = takeLock(deps)
  if (!release) {
    // A running update owns the status file and will finish it: never
    // overwrite its `running`. Anything else holding the lock (a move, an
    // env-set) writes no status, so say why here, or the bot would wait 15
    // minutes for a word that never comes.
    deps.log('another update or move is running; this request is dropped')
    if (readStatusFile(P.status)?.state === 'running') return null
    return finish({ state: 'failed', from: readVersion(P.root), reason: BUSY_REASON })
  }
  try {
    // A swap a crash left half done goes back before anything reads the version.
    recoverLocked(deps)
    return await runLocked(deps, req, finish)
  } finally {
    release()
  }
}

async function runLocked(deps, req, finish) {
  const P = deps.paths
  const from = readVersion(P.root)
  if (req === 'bad') return finish({ state: 'failed', from, reason: 'bad request' })
  if (!from) return finish({ state: 'failed', from, reason: 'the running version could not be read' })

  // A real run at most every two minutes, timed from when the last real run
  // ended (a root-owned stamp, not the status, which a refusal rewrites). A
  // tool that keeps writing requests gets refusals, not back-to-back builds,
  // and the owner's /update still gets through once the window passes.
  const stampPath = join(P.staging, 'last-run')
  let last = NaN
  try { last = Number((readNoFollow(stampPath, 64, 'stamp') ?? '').trim()) } catch { /* none */ }
  const age = deps.now() - last
  // A stamp from the future (clock moved back) counts as expired.
  if (Number.isFinite(age) && age >= 0 && age < COOLDOWN_MS) {
    return finish({ state: 'failed', from, reason: 'asked again too soon' })
  }

  // `running` goes out as soon as the request is good, so the bot's "already
  // running" guard covers staging too. From here a terminal state always follows.
  writeStatus({ state: 'running', from, at: deps.now() }, P.status)
  let final = null
  let to
  let swapped = false
  let wentBack = false
  let stopRequested = false
  let restoreFailed = false
  let unitChanges = null
  const stopper = new AbortController()
  const onStop = () => { stopRequested = true; stopper.abort(); deps.log('asked to stop; finishing safely first') }
  let listening = false
  const backupDir = join(P.backups, `v${from}-${deps.now()}`)

  const goBack = async (state, reason, failedBack = 'the new version did not start and going back failed') => {
    if (wentBack) return final
    wentBack = true
    try {
      deps.restore(P.root, backupDir, deps)
    } catch (err) {
      deps.log(`restore failed: ${err && err.message}`)
      // Keep the stage: a later restore may need it to tell new code from old.
      restoreFailed = true
      try { await deps.run('systemctl', ['restart', SERVICE], { env: baseEnv(), timeoutMs: 120_000 }) } catch { /* nothing left to try */ }
      return { state: 'failed', from: '', to, reason: failedBack }
    }
    let oldUp = false
    try {
      oldUp = await restartHealthy(deps, ROLLBACK_NEED_MS, ROLLBACK_GIVE_UP_MS, () => stopRequested)
    } catch (err) {
      deps.log(`restart after restore: ${err && err.message}`)
    }
    // Stopping (shutdown, timeout): the old code is back; whether it runs is the next boot's business.
    if (!oldUp && !stopRequested) return { state: 'failed', from: '', to, reason: 'the update and the old version both failed to start' }
    return state === 'rolled_back' ? { state, from, to } : { state, from, reason }
  }

  try {
    let staged = null
    try {
      staged = await stage(deps)
    } catch (err) {
      deps.log(`stage failed: ${err && err.message}`)
      final = { state: 'failed', from, reason: reasonOf(err, 'the update could not be prepared') }
    }
    if (staged) {
      to = staged.version
      if (compareVersions(to, from) <= 0) {
        final = { state: 'current', from }
      } else {
        ensureDir(P.backups, 0o700, deps)
        // From the first rename on, SIGTERM and SIGINT only set a flag: the
        // renames finish, then the update goes back and writes its status.
        deps.signals.on('SIGTERM', onStop)
        deps.signals.on('SIGINT', onStop)
        listening = true
        let inPlace = false
        try {
          swap(staged.dir, P.root, backupDir, deps)
          inPlace = true
        } catch (err) {
          deps.log(`swap failed: ${err && err.message}`)
          const reason = reasonOf(err, 'the new version could not be put in place')
          // Nothing was moved if the backup was never made (a refused link).
          final = exists(backupDir) ? await goBack('failed', reason, 'the update failed and going back failed') : { state: 'failed', from, reason }
        }
        if (inPlace) {
          swapped = true
          await yieldToSignals()
          if (stopRequested) {
            final = await goBack('failed', 'the update was stopped')
          } else {
            await postUpdate(P.root, deps, stopper.signal)
            if (stopRequested) {
              final = await goBack('failed', 'the update was stopped')
            } else if (await restartHealthy(deps, HEALTH_NEED_MS, HEALTH_GIVE_UP_MS, () => stopRequested)) {
              unitChanges = await refreshRootSide(staged.rootFiles, deps)
              final = { state: 'updated', from, to }
              pruneBackups(P.backups, KEEP_BACKUPS, deps)
            } else {
              final = await goBack(stopRequested ? 'failed' : 'rolled_back', 'the update was stopped')
            }
          }
        }
      }
    }
  } catch (err) {
    deps.log(`update failed: ${err && err.message}`)
    if (swapped && !wentBack) final = await goBack('rolled_back')
  } finally {
    if (!final) final = { state: 'failed', from, reason: 'the update stopped unexpectedly' }
    final = { ...final, at: deps.now() }
    // Stage removal only once nothing of havn-build's is running.
    try {
      await stopBuildProcesses(deps)
      if (!restoreFailed) removeStages(P.staging)
    } catch (err) {
      deps.log(`left the stage in place: ${err && err.message}`)
    }
    try { writeNoFollow(stampPath, `${deps.now()}\n`, 0o644) } catch (err) { deps.log(`could not stamp the run: ${err && err.message}`) }
    writeStatus(final, P.status)
    // After the status: a reload can apply a changed limit to this very run.
    if (unitChanges) {
      try { await applyUnitChanges(unitChanges, deps) } catch (err) { deps.log(`applying unit changes failed: ${err && err.message}`) }
    }
    if (listening) {
      deps.signals.off('SIGTERM', onStop)
      deps.signals.off('SIGINT', onStop)
    }
  }
  return final
}

// ---------- provision ----------

/**
 * Write a root-owned file whole: temp name in the same root-owned folder,
 * mode set through the fd, then renamed over. Root creates it, so root owns it.
 */
function installRootFile(path, content, mode, owner, fchown) {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`)
  unlinkQuiet(tmp)
  try {
    writeNoFollow(tmp, content, mode, owner, fchown)
    renameSync(tmp, path)
  } catch (err) {
    unlinkQuiet(tmp)
    throw err
  }
}

/** Updates rename between these three, which only works inside one filesystem. */
function checkOneDisk(deps) {
  const P = deps.paths
  const dev = deps.statDev ?? ((p) => statSync(p).dev)
  const devs = [P.root, P.staging, P.backups].map((p) => dev(p))
  if (new Set(devs).size !== 1) {
    throw new Plain(`${P.root}, ${P.staging} and ${P.backups} must be on one disk`, 'updates move code between them by renaming')
  }
}

/**
 * The data folders, havn's and 0750. Each is made by root inside the
 * root-owned install (so nothing of havn's can be in the way), then handed
 * over through its own fd: no path chown, nothing recursive.
 */
function makeDataDirs(target, deps) {
  const havn = deps.lookup(APP_USER)
  for (const d of DATA_DIRS) {
    const p = join(target, d)
    mkdirSync(p, { mode: 0o700 })
    const fd = openSync(p, FS.O_RDONLY | FS.O_DIRECTORY | FS.O_NOFOLLOW)
    try {
      deps.fchown(fd, havn.uid, havn.gid)
      fchmodSync(fd, 0o750)
    } finally {
      closeSync(fd)
    }
  }
}

const ROOT_FILE_MAX = 1024 * 1024

/** The current content of a root-owned file, or null when it is missing or unreadable. */
function currentContent(path) {
  try { return readNoFollow(path, ROOT_FILE_MAX, 'current') } catch { return null }
}

/** The [Install] section of a unit, or '' (none, or no unit). */
function installSection(text) {
  if (!text) return ''
  const m = /^\[Install\][^\n]*\n([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text)
  return m ? m[1].trim() : ''
}

/**
 * Bring the root tool, the root units and the /etc/havn settings in line with
 * the release: `files` is what readRootSide took from the checked archive,
 * never anything on disk the build touched (ruling R22). Each is written,
 * root 0644 by temp file and rename, only when its content differs. A new
 * root tool must first pass `node --check`, or the old one stays. With
 * `required`, a file the release lacks is an error (provision); without, it
 * is skipped. Returns what changed and which units need enabling (new, or
 * their [Install] section changed). Never reloads or restarts anything.
 */
export async function syncRootFiles(files, deps, required = false) {
  const P = deps.paths
  const changed = { tool: false, version: false, units: [], etc: [], enable: [] }
  let toolRefused = false
  const get = (name) => {
    const text = files.get(name)
    if (text === undefined && required) throw new Plain(`the release has no deploy/root/${name}`)
    return text
  }
  const differs = (text, to) => text !== undefined && currentContent(to) !== text

  const tool = get(TOOL_FILE)
  if (differs(tool, P.tool)) {
    mkdirSync(dirname(P.tool), { recursive: true, mode: 0o755 })
    // .mjs, so node checks it as the module it is.
    const tmp = join(dirname(P.tool), `.havn-root.${process.pid}.check.mjs`)
    unlinkQuiet(tmp)
    writeNoFollow(tmp, tool, 0o644)
    const r = await deps.run('/usr/bin/node', ['--check', tmp], { env: baseEnv(), timeoutMs: 60_000 })
    if (r.code === 0) {
      renameSync(tmp, P.tool)
      changed.tool = true
    } else {
      unlinkQuiet(tmp)
      toolRefused = true
      deps.log(`the new havn-root.mjs failed node --check; keeping the old one: ${r.stderr.slice(0, 200)}`)
    }
  }
  // The release the tool belongs to, beside it, as the bootstrap leaves it
  // (move pins on it). Written whenever it differs, also when the tool's text
  // did not change; never when the release's tool was refused.
  const v = (files.get('VERSION') ?? '').trim()
  const verPath = join(dirname(P.tool), 'VERSION')
  if (!toolRefused && PLAIN_VERSION.test(v) && exists(P.tool) && currentContent(verPath) !== `${v}\n`) {
    installRootFile(verPath, `${v}\n`, 0o644)
    changed.version = true
  }
  for (const u of ROOT_UNITS) {
    const text = get(u)
    const to = join(P.units, u)
    if (!differs(text, to)) continue
    const old = currentContent(to)
    mkdirSync(P.units, { recursive: true, mode: 0o755 })
    installRootFile(to, text, 0o644)
    changed.units.push(u)
    const inst = installSection(text)
    if (inst && (old === null || installSection(old) !== inst)) changed.enable.push(u)
  }
  for (const f of ETC_FILES) {
    const text = get(f)
    const to = join(P.etc, f)
    if (!differs(text, to)) continue
    mkdirSync(P.etc, { recursive: true, mode: 0o755 })
    installRootFile(to, text, 0o644)
    changed.etc.push(f)
  }
  return changed
}

/** daemon-reload, then enable the units that need it (the path unit also started). */
async function applyUnitChanges(c, deps) {
  if (!c.units.length) return
  const reload = await deps.run('systemctl', ['daemon-reload'], { env: baseEnv(), timeoutMs: 60_000 })
  if (reload.code !== 0) deps.log(`daemon-reload after the refresh failed: ${reload.stderr.slice(0, 200)}`)
  for (const u of c.enable) {
    const args = u.endsWith('.path') ? ['enable', '--now', u] : ['enable', u]
    const r = await deps.run('systemctl', args, { env: baseEnv(), timeoutMs: 60_000 })
    if (r.code !== 0) deps.log(`systemctl ${args.join(' ')} failed: ${r.stderr.slice(0, 200)}`)
  }
}

/** Only a parent may ptrace its child, from now and at every boot. */
async function installPtrace(deps) {
  const P = deps.paths
  mkdirSync(dirname(P.sysctl), { recursive: true, mode: 0o755 })
  installRootFile(P.sysctl, PTRACE_SYSCTL, 0o644)
  const sc = await deps.run('sysctl', ['-q', '-p', P.sysctl], { env: baseEnv(), timeoutMs: 30_000 })
  // The file applies at every boot; prove checks the live value.
  if (sc.code !== 0) deps.log(`could not apply ${P.sysctl} now: ${sc.stderr.slice(0, 200)}`)
}

/** daemon-reload, then the recover unit (at boot) and the update path unit (now). */
async function enableUpdateUnits(deps) {
  await systemctl(['daemon-reload'], deps)
  await systemctl(['enable', 'havn-recover.service'], deps)
  await systemctl(['enable', '--now', 'havn-update.path'], deps)
}

async function systemctl(args, deps) {
  const r = await deps.run('systemctl', args, { env: baseEnv(), timeoutMs: 60_000 })
  if (r.code !== 0) throw new Plain('the update units could not be turned on', `systemctl ${args.join(' ')}: ${r.stderr.slice(0, 300)}`)
}

/**
 * First boot of a new box: the latest release into an empty /opt/havn, in
 * the locked layout. stage and swap as for an update; then the havn-owned
 * data folders, the owner-file links swap makes, /opt/havn/.env pointing at
 * /etc/havn/havn.env, the root-owned git and ssh settings, the ptrace sysctl,
 * and the update and recover units. havn.env itself is not created: setup's
 * import does that, and web setup refuses a box that already has one. The
 * service is not started either. Throws a plain reason on anything
 * unexpected; a target that is not empty is refused before anything is
 * downloaded.
 */
export async function provision(depsIn) {
  const deps = resolveDeps(depsIn)
  const release = takeLock(deps)
  if (!release) throw new Plain('an update is running; provision is only for a new box')
  try {
    return await provisionLocked(deps)
  } finally {
    release()
  }
}

async function provisionLocked(deps) {
  const P = deps.paths
  ensureDir(P.root, 0o755, deps)
  const present = readdirSync(P.root)
  if (present.length) {
    throw new Plain(`${P.root} is not empty; provision is only for a new box. Empty ${P.root} (or recreate the box) and run provision again.`, present.slice(0, 3).join(', '))
  }
  ensureDir(P.staging, 0o755, deps)
  ensureDir(P.backups, 0o700, deps)
  checkOneDisk(deps)

  try {
    return await provisionStaged(deps)
  } finally {
    try {
      await stopBuildProcesses(deps)
      removeStages(P.staging)
    } catch (err) {
      deps.log(`left the stage in place: ${err && err.message}`)
    }
  }
}

async function provisionStaged(deps) {
  const P = deps.paths
  const staged = await stage(deps)
  // Nothing is moved out of an empty tree, so this folder only ever holds
  // swap's record. Not named like an update backup: recover and prune leave it be.
  const backupDir = join(P.backups, `provision-${deps.now()}`)
  try {
    swap(staged.dir, P.root, backupDir, deps)
  } catch (err) {
    if (exists(backupDir)) deps.restore(P.root, backupDir, deps)
    throw err
  }
  if (heldCode(backupDir).length === 0) rmSync(backupDir, { recursive: true, force: true })

  makeDataDirs(P.root, deps)
  // The app reads .env from its own folder; the real file is root's.
  symlinkSync(P.envFile, join(P.root, '.env'))

  ensureDir(P.etc, 0o755, deps)
  // The tool too: the bootstrap copy may be a release older than the one staged.
  await syncRootFiles(staged.rootFiles, deps, true)

  await installPtrace(deps)
  await enableUpdateUnits(deps)

  // The old path still works for people and docs. havn makes it, in its own
  // home, so root never writes into a havn-owned folder.
  const ln = await deps.run('runuser', ['-u', APP_USER, '--', '/usr/bin/env', '-i', `PATH=${UNIT_PATH}`, `HOME=${APP_HOME}`, 'ln', '-sT', P.root, P.homeLink], { env: baseEnv(), timeoutMs: 30_000 })
  if (ln.code !== 0) deps.log(`could not link ${P.homeLink} to ${P.root}: ${ln.stderr.slice(0, 200)}`)

  return { version: staged.version }
}

// ---------- import-env ----------

export const ALREADY_IMPORTED_NOTE = 'Setup settings were already imported; ignoring store/setup-env.'

/**
 * Bring setup's env into /etc/havn/havn.env (root:havn 0640), keeping only
 * the keys setup writes, with setup's values winning, then delete
 * store/setup-env. Runs once: a successful import leaves
 * /etc/havn/setup-imported (root, 0644, epoch ms), and after that a
 * setup-env is removed unread ('already'), so the file cannot become a
 * standing way for havn to change settings. One line is handled apart:
 * `EGRESS=enforce` (setup's website question) sets EGRESS=enforce in
 * root-owned /etc/havn/egress.env and never reaches havn.env; it can only
 * tighten the fence (wantsEgressEnforce). Returns true when it imported,
 * false when there was nothing to import. A link, a non-regular file, a hard
 * link, a file havn does not own or an oversize file throws, writes nothing,
 * and the bad entry is still removed (unlink removes a link itself, never
 * its target).
 */
export function importEnv(depsIn) {
  const deps = { chown: fixOwner, fchown: fchownSync, lookup: lookupIds, log: () => {}, ...depsIn, paths: { ...DEFAULT_PATHS, ...(depsIn?.paths ?? {}) } }
  const { setupEnv, envFile } = deps.paths
  const parent = dirname(setupEnv)
  try {
    if (lstatSync(parent).isSymbolicLink()) throw new Error(`${parent} is a link; nothing imported`)
  } catch (err) {
    if (err && err.code === 'ENOENT') return false
    throw err
  }
  let entry
  try {
    entry = lstatSync(setupEnv)
  } catch (err) {
    if (err && err.code === 'ENOENT') return false
    throw err
  }
  if (exists(deps.paths.setupImported)) {
    if (entry.isFile() || entry.isSymbolicLink()) unlinkQuiet(setupEnv)
    return 'already'
  }
  const havn = deps.lookup(APP_USER)
  let text
  try {
    text = readNoFollow(setupEnv, MAX_SETUP_ENV_BYTES, 'store/setup-env is not a plain file from setup', havn.uid, true)
  } catch (err) {
    unlinkQuiet(setupEnv)
    throw new Error(`${err.message}; nothing imported`)
  }
  if (text === null) return false

  const incoming = filterSetupEnv(text)
  const existing = readNoFollow(envFile, 1024 * 1024, `${envFile} is not a plain file`) ?? ''
  const dropped = []
  const merged = mergeEnv(existing, incoming, dropped)
  if (dropped.length) deps.log(`dropped from ${envFile}: ${dropped.join(', ')}`)

  // The website question: a yes reaches the fence here, never havn.env
  // (filterSetupEnv drops every EGRESS key). Before havn.env, so a failure
  // leaves setup-env in place and nothing half done.
  if (wantsEgressEnforce(text)) tightenEgress(deps)

  installEnvFile(envFile, merged, havn.gid, deps)
  writeImportedMarker(deps)
  unlinkSync(setupEnv)
  return true
}

/** /etc/havn/havn.env, root:havn 0640, whole: temp file, owner and mode through the fd, rename. */
function installEnvFile(envFile, content, gid, deps) {
  const dir = dirname(envFile)
  mkdirSync(dir, { recursive: true, mode: 0o755 })
  const tmp = join(dir, `.havn.env.${process.pid}.tmp`)
  unlinkQuiet(tmp)
  try {
    writeNoFollow(tmp, content, 0o640, { uid: 0, gid }, deps.fchown)
    renameSync(tmp, envFile)
  } catch (err) {
    unlinkQuiet(tmp)
    throw err
  }
}

/**
 * True when setup-env carries exactly `EGRESS=enforce`: the owner answered
 * yes to "restrict which websites your assistant can reach". Nothing else
 * counts. Any other EGRESS value and every EGRESS_* key stay refused, so a
 * setup-env written by something else running as havn can only ever turn the
 * fence on, never loosen it or widen its lists.
 */
export function wantsEgressEnforce(text) {
  return String(text).split('\n').some((raw) => stripCr(raw) === 'EGRESS=enforce')
}

/**
 * Set EGRESS=enforce in root-owned /etc/havn/egress.env, keeping every other
 * line (the cgroup, ports and host lists) as it is. Written whole: temp file,
 * root:root with the file's own mode less any group or other write, rename.
 * No file means the fence was never installed on this box: logged, and left
 * to the operator (npm run enable-egress), since an EGRESS line alone would
 * give the assistant a proxy with no kernel rule behind it.
 */
function tightenEgress(deps) {
  const file = deps.paths.egressEnv
  const reason = `${file} is not a plain file of root's`
  const text = readNoFollow(file, 64 * 1024, reason, deps.rootUid ?? 0, true)
  // No file: a box set up before the fence existed. Still honour the owner's
  // yes with a root-owned EGRESS=enforce and empty lists: the proxy then
  // applies (best effort without the kernel rule, as on a self-install) and
  // npm run enable-egress later adds the kernel half and keeps this setting.
  const src = text ?? ''
  if (text === null) deps.log(`setup asked to restrict websites and ${file} did not exist: writing EGRESS=enforce (proxy only until npm run enable-egress installs the kernel rule)`)
  const lines = src.split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  const out = []
  let set = false
  for (const raw of lines) {
    if (/^\s*EGRESS\s*=/.test(stripCr(raw))) {
      if (!set) out.push('EGRESS=enforce')
      set = true
    } else out.push(raw)
  }
  if (!set) out.unshift('EGRESS=enforce')
  const next = `${out.join('\n')}\n`
  if (next === text) return
  const mode = text === null ? 0o644 : lstatSync(file).mode & 0o755
  const tmp = join(dirname(file), `.egress.env.${process.pid}.tmp`)
  unlinkQuiet(tmp)
  try {
    writeNoFollow(tmp, next, mode, { uid: 0, gid: 0 }, deps.fchown)
    renameSync(tmp, file)
  } catch (err) {
    unlinkQuiet(tmp)
    throw err
  }
  deps.log(`setup: the owner asked to restrict websites; EGRESS=enforce set in ${file}`)
}

/** /etc/havn/setup-imported (root 0644, epoch ms): setup's settings are in, never again. */
function writeImportedMarker(deps) {
  const marker = deps.paths.setupImported
  const mtmp = join(dirname(marker), `.setup-imported.${process.pid}.tmp`)
  unlinkQuiet(mtmp)
  writeNoFollow(mtmp, `${(deps.now ?? Date.now)()}\n`, 0o644, { uid: 0, gid: 0 }, deps.fchown)
  renameSync(mtmp, marker)
}

// ---------- env-set (Task 11): operator settings into havn.env ----------

/** The lock is held: an update, a move or another env-set is running. */
export const ENV_SET_BUSY = 'An update or a move is running on this box. Try again in a few minutes.'
const MAX_ENV_SET_BYTES = 64 * 1024

/**
 * Why one `KEY=value` line may not go into havn.env, or null when it may.
 * The same rules as filterEnv (the allowlist, then values both systemd and
 * the app read the same way), but a refusal here is loud: the operator asked
 * for this setting by name.
 */
function envSetRefusal(line, n) {
  const eq = line.indexOf('=')
  // Never the text of a line without `=`: it may be a value that lost its key.
  if (eq <= 0) return `line ${n} (not KEY=value)`
  const key = showName(line.slice(0, eq))
  if (!envKeyAllowed(line.slice(0, eq))) return `${key} (not a setting havn.env may hold)`
  if (UNSAFE_VALUE.test(line.slice(eq + 1))) return `${key} (its value has a quote, a backslash or a control character)`
  return null
}

/**
 * Set settings in /etc/havn/havn.env for an operator script on a locked box
 * (enable-teams, witness-token), so nothing ever writes it but root and this
 * tool. Each line is `KEY=value`. Every line must pass, or nothing changes;
 * a refusal names the key, never the value. Existing lines keep their place
 * (mergeEnv), the file stays root:havn 0640, and it is written whole under
 * the update lock. The file must already exist: before setup has run, web
 * setup refuses a box that has one. Returns the keys set and the names of
 * existing lines mergeEnv dropped.
 */
export function envSet(lines, depsIn) {
  const deps = resolveDeps(depsIn)
  if ((deps.uid ?? process.getuid?.()) !== 0) throw new Plain('run env-set as root')
  const numbered = lines.map((l, i) => [stripCr(l), i + 1]).filter(([l]) => l !== '')
  const given = numbered.map(([l]) => l)
  if (!given.length) throw new Plain('no settings given; pass KEY=value on the command line or on stdin')
  const bad = numbered.map(([l, n]) => envSetRefusal(l, n)).filter(Boolean)
  if (bad.length) throw new Plain(`refused: ${bad.join(', ')}; nothing was changed`)

  const release = takeLock(deps)
  if (!release) throw new Plain(ENV_SET_BUSY)
  const dropped = []
  try {
    const { envFile } = deps.paths
    const existing = readNoFollow(envFile, 1024 * 1024, `${envFile} is not a plain file`)
    if (existing === null) throw new Plain(`${envFile} does not exist yet; finish setup first`)
    const incoming = given.map((l) => `${l}\n`).join('')
    installEnvFile(envFile, mergeEnv(existing, incoming, dropped), deps.lookup(APP_USER).gid, deps)
  } finally {
    release()
  }
  return { set: [...new Set(given.map((l) => l.slice(0, l.indexOf('='))))], dropped }
}

/**
 * `env-set [KEY=value ...]` as the command line sees it. With no arguments
 * the lines come from stdin, which keeps secrets off the process list. 0
 * done, EXIT_BUSY when the lock is held, 1 for a refusal or anything else.
 */
export async function envSetCli(depsIn, argv = [], stdinText = '', out = process.stdout, err = process.stderr) {
  try {
    if (stdinText.length > MAX_ENV_SET_BYTES) throw new Plain('too much on stdin')
    const lines = argv.length ? argv : stdinText.split('\n')
    const r = envSet(lines, depsIn)
    const file = (depsIn?.paths?.envFile) ?? HAVN_ENV_FILE
    out.write(`Set ${r.set.join(', ')} in ${file}. Restart havn to apply.\n`)
    if (r.dropped.length) out.write(`Dropped from ${file} (not allowed there): ${r.dropped.join(', ')}\n`)
    return 0
  } catch (e) {
    err.write(`havn-root env-set: ${e && e.message}\n`)
    return e instanceof Plain && e.reason === ENV_SET_BUSY ? EXIT_BUSY : 1
  }
}

/** All of stdin, capped (env-set's input is a few lines). Empty when stdin is a terminal. */
function readStdin(max) {
  if (process.stdin.isTTY) return ''
  const buf = Buffer.alloc(max + 1)
  let n = 0
  for (;;) {
    const r = readSync(0, buf, n, buf.length - n, null)
    if (r === 0) break
    n += r
    if (n > max) throw new Plain('too much on stdin')
  }
  return buf.subarray(0, n).toString('utf-8')
}

// ---------- move (Task 10): an existing box to /opt/havn ----------
//
// Old boxes run from /home/havn/havn, a tree havn (and so the assistant) owns
// and could have changed. move puts them on the locked layout without root
// ever running, following or trusting anything from that tree (ruling R24):
// code comes from the checked release through stage and swap; everything
// that touches havn's files (the data copy, the owner files, the tarball, the
// rename and the ~havn/havn link) runs as havn through runuser; root reads
// only the old .env and roles.json, each with O_NOFOLLOW, as a single-link
// regular file of havn's, size capped. move never runs prove: the operator
// CLI does that afterwards and calls `move --undo` when it fails.

/** Settings that name where traffic goes: move prints their host so the operator can check them. */
export const URL_KEYS = ['AI_BASE_URL', 'CONNECT_RELAY_URL', 'MAPS_PROXY_URL', 'AUDIT_WITNESS_URL']
export const ALREADY_MOVED = 'Already moved.'
/** The lock is held: a move (or an update) is running on this box right now. */
export const MOVE_BUSY = 'A move is still running on this box. Wait a few minutes and run move-to-opt again.'
/** Exit code of `move` when the lock is held, so the operator CLI can say so instead of "put back". */
export const EXIT_BUSY = 73
const MOVE_RECORD = 'move.json'
const MOVE_DIR = /^pre-opt-(\d+)$/
const MAX_OLD_ENV_BYTES = 256 * 1024
const MAX_ROLES_BYTES = 256 * 1024
const MAX_RECORD_BYTES = 16 * 1024 * 1024
/** --undo puts back the old tree as it was at the move; past this, too much may have happened since. */
const UNDO_WINDOW_MS = 2 * 60 * 60_000
/** Drop-ins of havn.service move rewrites; every other one (havn-setup's included) is read and checked. */
const REWRITTEN_DROPINS = ['20-journal.conf', 'egress.conf']
/** Room the build takes in staging (a release with node_modules, built), for the free-space check. */
const STAGE_BYTES = 2 * 1024 * 1024 * 1024

/** The journal drop-in lock-box writes (card #308). tests/havn-root.test.ts checks it against lock-box. */
export const JOURNAL_DROPIN = '[Service]\n# Card #308: never an append: file in havn-owned logs/.\nStandardOutput=journal\nStandardError=journal\n'

/** egress.conf as enable-egress writes it (cards #231, #307). Checked against setupScript in the tests. */
export const EGRESS_DROPIN = [
  '# Cards #231, #307: tools run in their own root-owned cgroup, which may reach only',
  '# the egress proxy. No root commands here: they run in havn-tools-guard.service.',
  '[Unit]',
  'Requires=havn-tools-guard.service havn-egressd.service',
  'After=havn-tools-guard.service havn-egressd.service',
  '[Service]',
  'Environment=EGRESS=enforce',
  'Environment=EGRESS_CGROUP=/sys/fs/cgroup/havn-tools',
  'Environment=EGRESS_JOIN=/usr/local/lib/havn/tools-join',
  '',
].join('\n')

/** /etc/logrotate.d/havn as cloud-init writes it for /opt/havn. Checked against the template in the tests. */
export const LOGROTATE_LOCKED = [
  `${LOCKED_ROOT}/logs/*.log {`,
  '  su havn havn',
  '  weekly',
  '  maxsize 20M',
  '  rotate 4',
  '  compress',
  '  delaycompress',
  '  missingok',
  '  notifempty',
  '  copytruncate',
  '}',
  '',
].join('\n')

/**
 * The web setup units (src/deploy/setup-edge.ts) for /opt/havn on the locked
 * layout. A set-up box keeps them, disabled; move rewrites the ones present
 * so none still names the old tree. Checked against the TS builders.
 */
export const SETUP_UNITS_LOCKED = {
  'havn-setup.service': [
    '# Web setup for a hosted Havn box. Written by scripts/hosted/enable-setup.ts.',
    '# Serves the one-time setup link on the port the assistant will use, then',
    '# disables itself and starts havn.service when the client finishes.',
    '[Unit]',
    'Description=Havn web setup',
    'After=network-online.target',
    'Wants=network-online.target',
    'Conflicts=havn.service',
    '',
    '[Service]',
    'Type=simple',
    'User=havn',
    'Group=havn',
    `WorkingDirectory=${LOCKED_ROOT}`,
    `ExecStart=/usr/bin/node --import ${NODE_PATHS_PRELOAD} ${LOCKED_ROOT}/dist/scripts/setup-web.js --hosted`,
    'Restart=on-failure',
    'RestartSec=5',
    'Environment=HOME=/home/havn',
    'StandardOutput=journal',
    'StandardError=journal',
    'NoNewPrivileges=true',
    'PrivateTmp=true',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n'),
  'havn-setup-done.path': [
    '# Written by scripts/hosted/enable-setup.ts. Fires once web setup is done.',
    '[Unit]',
    'Description=Havn web setup finished',
    '',
    '[Path]',
    `PathExists=${LOCKED_ROOT}/store/setup-finished`,
    'Unit=havn-setup-done.service',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n'),
  'havn-setup-done.service': [
    '# Written by scripts/hosted/enable-setup.ts. Retires web setup and starts',
    '# the assistant. Runs as root, triggered only by havn-setup-done.path.',
    '[Unit]',
    'Description=Hand a set-up Havn box to the assistant',
    '',
    '[Service]',
    'Type=oneshot',
    `ExecStartPre=/usr/bin/node ${DEFAULT_PATHS.tool} import-env`,
    'ExecStart=/bin/systemctl disable --now havn-setup.service havn-setup-done.path',
    'ExecStart=/bin/systemctl enable --now havn.service',
    '',
  ].join('\n'),
}

/**
 * Take the quotes off simple values: KEY="x" or KEY='x' where x holds no
 * quote, backslash or control character, so the shell, systemd and the app
 * all read the same thing. Anything else is left as it is, for filterEnv to
 * keep or drop.
 */
export function unquoteEnv(text) {
  return String(text)
    .split('\n')
    .map((raw) => {
      const line = stripCr(raw)
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(["'])(.*)\2$/.exec(line)
      return m && !UNSAFE_VALUE.test(m[3]) ? `${m[1]}=${m[3]}` : line
    })
    .join('\n')
}

/**
 * The old .env as it goes into havn.env: unquoted, then filterEnv. Also what
 * to tell the operator, by name only, never a value: the keys dropped because
 * the locked layout does not allow them (expected), the allowed keys whose
 * value cannot be carried safely (a quote, backslash or control character
 * left after unquoting: move refuses those, since dropping them would lose a
 * real setting), how many lines were not settings at all, and for URL_KEYS
 * only the host each one points at.
 */
export function carryEnv(text) {
  const unq = unquoteEnv(text)
  const content = filterEnv(unq)
  const keptLines = content.split('\n').filter(Boolean)
  const kept = new Set(keptLines.map((l) => l.slice(0, l.indexOf('='))))
  const dropped = []
  const unsafe = []
  let other = 0
  for (const raw of unq.split('\n')) {
    const line = stripCr(raw)
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const eq = line.indexOf('=')
    const key = eq > 0 ? line.slice(0, eq) : ''
    if (!ENV_KEY.test(key)) other++
    else if (kept.has(key)) continue
    else if (envKeyAllowed(key)) { if (!unsafe.includes(key)) unsafe.push(key) }
    else if (!dropped.includes(key)) dropped.push(key)
  }
  const urls = []
  for (const l of keptLines) {
    const key = l.slice(0, l.indexOf('='))
    if (!URL_KEYS.includes(key)) continue
    let host
    try { host = new URL(l.slice(key.length + 1)).host || '(no host)' } catch { host = '(not a URL)' }
    urls.push({ key, host })
  }
  return { content, kept: kept.size, dropped, unsafe, other, urls }
}

const PLAIN_HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/

/** The host the old unit was made for (its Description), else this machine's name. */
function unitHost(oldUnit, deps) {
  const m = /^Description=Havn AI assistant \(([^)\n]*)\)$/m.exec(oldUnit ?? '')
  if (m && PLAIN_HOST.test(m[1])) return m[1]
  const h = String((deps.hostname ?? osHostname)())
  return PLAIN_HOST.test(h) ? h : 'havn'
}

/** The release's havn.service.template for this host. Refuses one this tool cannot fill, or one not for /opt/havn. */
export function renderHavnUnit(template, host) {
  const text = String(template).split('{{HOST_NAME}}').join(host)
  if (/\{\{[A-Z_]+\}\}/.test(text)) throw new Plain('the release unit has a setting this tool cannot fill')
  const lines = text.split('\n')
  const need = [
    `WorkingDirectory=${LOCKED_ROOT}`,
    `EnvironmentFile=${HAVN_ENV_FILE}`,
    `ExecStart=/usr/bin/node --import ${NODE_PATHS_PRELOAD} ${LOCKED_ROOT}/dist/src/index.js`,
  ]
  for (const n of need) {
    if (!lines.includes(n)) throw new Plain(`the release unit is not for ${LOCKED_ROOT}`, n)
  }
  return text
}

/**
 * Lines of the old havn.service the new one does not have, so the operator
 * can see what the move leaves behind. Environment= lines show the key only.
 */
export function unitLinesLost(oldUnit, newUnit) {
  const have = new Set(String(newUnit).split('\n').map((l) => l.trim()))
  const lost = []
  for (const raw of String(oldUnit ?? '').split('\n')) {
    const l = raw.trim()
    if (!l || l.startsWith('#') || l.startsWith(';') || l.startsWith('[') || have.has(l)) continue
    const env = /^Environment=["']?([A-Za-z_][A-Za-z0-9_]*)=/.exec(l)
    lost.push(env ? `Environment=${env[1]}=...` : l.slice(0, 200))
  }
  return lost
}

/** Run a command as havn with nothing but PATH and HOME set, from /. */
function asHavn(cmd, deps, timeoutMs = 5 * 60_000) {
  return deps.run('runuser', ['-u', APP_USER, '--', '/usr/bin/env', '-i', `PATH=${UNIT_PATH}`, `HOME=${APP_HOME}`, ...cmd], {
    cwd: '/',
    env: baseEnv(),
    timeoutMs,
  })
}

async function havnStep(cmd, what, deps, timeoutMs) {
  const r = await asHavn(cmd, deps, timeoutMs)
  if (r.code !== 0) throw new Plain(what, r.stderr.slice(0, 300))
  return r
}

/**
 * The folder name Claude Code keeps a project's sessions under, in
 * ~/.claude/projects/: the working directory with every character that is
 * not a letter or digit made a dash (older CLIs changed only the slashes;
 * both agree on /home/havn/havn and /opt/havn).
 */
export function claudeProjectSlug(dir) {
  return String(dir).replace(/[^a-zA-Z0-9]/g, '-')
}

/** The names GNU tar's stderr says it could not read (--ignore-failed-read), never anything else. */
export function tarSkipped(stderr) {
  const names = []
  for (const line of String(stderr).split('\n')) {
    const m = /^tar: (.+?): (?:Warning: )?Cannot [a-z]+: /.exec(line)
    if (m) names.push(m[1])
  }
  return names
}

/** The old and new Claude Code session folders, when there is one to carry and the new name is free. Root only lstats. */
function claudeSessionsToCarry(P) {
  const projects = join(P.appHome, '.claude', 'projects')
  const from = join(projects, claudeProjectSlug(P.homeLink))
  const to = join(projects, claudeProjectSlug(P.root))
  let src = null
  try { src = lstatSync(from) } catch { /* none */ }
  if (!src || !src.isDirectory()) return null
  try { lstatSync(to); return null } catch { /* free */ }
  return { from, to }
}

/**
 * Claude Code finds a chat's session by the working directory, so moving
 * the tree to /opt/havn would lose every conversation (v1.92.1). As havn,
 * copy the old project folder to the new name, links as links. Skipped when
 * there is no old folder or the new name is taken. The old one stays for
 * undo. A failure is a note: the bot starts a fresh session when the one it
 * stored is gone. Root only lstats; every read and write is havn's.
 */
async function carryClaudeSessions(P, rec, dir, say, deps) {
  const s = claudeSessionsToCarry(P)
  if (!s) return
  const { from, to } = s
  // Recorded first, so undo removes even a copy that stopped part way.
  rec.claudeSessions = to
  writeRecord(dir, rec)
  const r = await asHavn(['cp', '-a', '--no-dereference', '-T', from, to], deps, 30 * 60_000)
  if (r.code !== 0) {
    say(`Note: the Claude Code sessions could not be copied (${r.stderr.slice(0, 200).trim()}); each chat starts a fresh conversation.`)
    await asHavn(['rm', '-rf', '--', to], deps)
    delete rec.claudeSessions
    writeRecord(dir, rec)
    return
  }
  say(`Claude Code sessions copied to ${to}.`)
}

/** havn-build, made the way cloud-init makes it, when the box predates it. */
async function ensureBuildUser(deps) {
  try {
    deps.lookup(BUILD_USER)
    return
  } catch { /* not there yet */ }
  const r = await deps.run('useradd', ['--system', '--no-create-home', '--shell', '/usr/sbin/nologin', BUILD_USER], { env: baseEnv(), timeoutMs: 60_000 })
  if (r.code !== 0) throw new Plain('the build user could not be made', r.stderr.slice(0, 200))
}

/** Every root-side file move may write, so --undo can put each back (or remove it). */
function moveTargets(P) {
  const u = (n) => join(P.units, n)
  return [
    u('havn.service'),
    u(join('havn.service.d', '20-journal.conf')),
    u(join('havn.service.d', 'egress.conf')),
    u(join('havn-setup.service.d', '20-journal.conf')),
    ...Object.keys(SETUP_UNITS_LOCKED).map(u),
    ...ROOT_UNITS.map(u),
    ...ETC_FILES.map((f) => join(P.etc, f)),
    P.envFile,
    P.roles,
    P.setupImported,
    P.sysctl,
    P.logrotate,
  ]
}

/** A root-side file as it is now: content, mode and owner, or absent. Refuses anything but a regular file. */
function saveFile(path) {
  let st
  try {
    st = lstatSync(path)
  } catch (err) {
    if (err && err.code === 'ENOENT') return { path, content: null }
    throw err
  }
  if (!st.isFile()) throw new Plain('a system file is not a plain file, so it cannot be saved for undo', path)
  const content = readNoFollow(path, MAX_RECORD_BYTES, `${path} could not be saved for undo`)
  return { path, content, mode: st.mode & 0o7777, uid: st.uid, gid: st.gid }
}

/** Put a saved file back as it was, or remove it if it was not there. Nothing happens when it already is. */
function putBack(s, deps) {
  if (s.content === null) {
    unlinkQuiet(s.path)
    return
  }
  if (currentContent(s.path) === s.content) return
  mkdirSync(dirname(s.path), { recursive: true, mode: 0o755 })
  const owner = s.uid || s.gid ? { uid: s.uid, gid: s.gid } : undefined
  installRootFile(s.path, s.content, s.mode, owner, deps.fchown)
}

function writeRecord(dir, rec) {
  const tmp = join(dir, `${MOVE_RECORD}.tmp`)
  unlinkQuiet(tmp)
  writeNoFollow(tmp, JSON.stringify(rec), 0o600)
  renameSync(tmp, join(dir, MOVE_RECORD))
  const dfd = openSync(dir, FS.O_RDONLY | FS.O_DIRECTORY | FS.O_NOFOLLOW)
  try { fsyncSync(dfd) } finally { closeSync(dfd) }
}

function readRecord(dir) {
  try {
    const r = JSON.parse(readNoFollow(join(dir, MOVE_RECORD), MAX_RECORD_BYTES, 'move record') ?? 'null')
    return r && typeof r === 'object' && Array.isArray(r.saved) ? r : null
  } catch {
    return null
  }
}

/** Move records, newest first. With `open`, only those not yet undone. */
function moveRecords(P, open) {
  let names = []
  try { names = readdirSync(P.backups) } catch { return [] }
  return names
    .map((n) => ({ n, m: MOVE_DIR.exec(n) }))
    .filter((e) => e.m)
    .sort((a, b) => Number(b.m[1]) - Number(a.m[1]))
    .map((e) => ({ dir: join(P.backups, e.n), rec: readRecord(join(P.backups, e.n)) }))
    .filter((e) => e.rec && (!open || !e.rec.undone))
}

/** A free name in `dir` starting with `base`. */
function freeName(dir, base, suffix = '') {
  for (let i = 1; ; i++) {
    const n = i === 1 ? base : `${base}-${i}`
    if (!exists(join(dir, n)) && !exists(join(dir, `${n}${suffix}`))) return n
  }
}

/**
 * Drop-ins that would still bring in the old tree: any that mentions
 * /home/havn or sets an EnvironmentFile, or that is not a plain file. Every
 * drop-in of havn.service and havn-setup.service is read, except the two of
 * havn.service that move rewrites.
 */
function riskyDropIns(P) {
  const bad = []
  for (const unit of ['havn.service.d', 'havn-setup.service.d']) {
    const dir = join(P.units, unit)
    let names = []
    try { names = readdirSync(dir) } catch { continue }
    for (const n of names) {
      if (!n.endsWith('.conf') || (unit === 'havn.service.d' && REWRITTEN_DROPINS.includes(n))) continue
      let t = null
      try { t = readNoFollow(join(dir, n), MAX_RECORD_BYTES, 'drop-in') } catch { t = null }
      if (t === null || /\/home\/havn|EnvironmentFile/.test(t)) bad.push(`${unit}/${n}`)
    }
  }
  return bad
}

const safeShow = (s) => JSON.stringify(String(s).slice(0, 200))
const showName = (n) => (/^[\w.@+:*-]+$/.test(n) ? n : safeShow(n))
/** A relative path from havn's tree, quoted unless it is plain. */
const showPath = (n) => (/^[\w.@+:*/-]+$/.test(n) ? n : safeShow(n))
const mb = (bytes) => `${Math.ceil(bytes / (1024 * 1024))} MB`

/**
 * A file in the old havn-owned tree, read the only way root reads one:
 * O_NOFOLLOW, a regular file with a single name, owned by havn, size capped.
 * null when it does not exist.
 */
export function readOldFile(path, maxBytes, reason, havnUid) {
  return readNoFollow(path, maxBytes, reason, havnUid, true)
}

/** Ids of the app's built-in roles (BUILTIN_ROLES in src/assurance/roles.ts); a custom role with one replaces it. */
export const BUILTIN_ROLE_IDS = ['inbox-triage', 'briefing', 'research', 'full', 'limited']

/**
 * roles.json parsed the way the app's loadRoles (src/assurance/roles.ts)
 * parses it, but refusing where the app would quietly drop an entry or fall
 * back to the built-ins: not JSON, not a list, an entry without a string id
 * and a tools list, or argument limits whose patterns do not compile. A
 * drift test checks this against loadRoles. Returns the list.
 */
export function checkRoles(text) {
  let list
  try { list = JSON.parse(text) } catch { throw new Plain('roles.json is not valid JSON') }
  if (!Array.isArray(list)) throw new Plain('roles.json is valid JSON, but not a list of roles')
  list.forEach((r, i) => {
    if (!r || typeof r.id !== 'string' || !Array.isArray(r.tools)) {
      throw new Plain(`roles.json is valid JSON, but entry ${i + 1} is not a role (it needs an id and a tools list)`)
    }
    if (!r.params) return
    try {
      // The same steps loadRoles takes; any throw there makes the app ignore the whole file.
      Object.entries(r.params).map(([, def]) => ({
        ...def,
        params: def.params ? Object.fromEntries(Object.entries(def.params).map(([k, spec]) => [k, spec.pattern ? { ...spec, pattern: new RegExp(spec.pattern) } : spec])) : undefined,
      }))
    } catch {
      throw new Plain(`roles.json is valid JSON, but role ${showName(r.id)} has argument limits the app cannot read`)
    }
  })
  return list
}

const showText = (s) => (/^[\w .@+:*/,=-]+$/.test(s) ? s : safeShow(s))
const listOf = (a, max = 30) => {
  const items = a.filter((x) => typeof x === 'string').map(showText)
  if (!items.length) return 'none'
  return `${items.slice(0, max).join(', ')}${items.length > max ? ` and ${items.length - max} more` : ''}`
}

/**
 * What roles.json would grant, one line per role, every field that grants
 * anything: tools (ALL TOOLS for "*", wildcards marked), commands, writes,
 * argument limits, expiry, obligations and egress (absent, meaning the
 * field is not there, versus none, an empty list). A role whose id is a
 * built-in's says it replaces it. Shown safely; throws like checkRoles.
 */
export function rolesSummary(text) {
  return checkRoles(text).map((r) => {
    const parts = []
    const tools = r.tools.filter((x) => typeof x === 'string')
    parts.push(`tools ${tools.includes('*') ? 'ALL TOOLS' : tools.length ? tools.map((x) => (x.endsWith('*') ? `${showText(x)} (wildcard)` : showText(x))).join(', ') : 'none'}`)
    for (const k of ['commands', 'writes']) parts.push(`${k} ${Array.isArray(r[k]) ? listOf(r[k]) : 'absent'}`)
    parts.push(`argument limits ${r.params && typeof r.params === 'object' ? listOf(Object.keys(r.params)) : 'absent'}`)
    parts.push(`expires ${typeof r.expiresAt === 'string' ? showText(r.expiresAt) : 'never'}`)
    parts.push(`obligations ${Array.isArray(r.obligations) ? (r.obligations.length ? listOf(r.obligations.map((o) => (o && typeof o.id === 'string' ? o.id : '(no id)'))) : 'none') : 'absent'}`)
    const eg = (k) => (r.egress && typeof r.egress === 'object' && Array.isArray(r.egress[k]) ? listOf(r.egress[k]) : 'absent')
    parts.push(`egress write ${eg('write')}; read ${eg('read')}`)
    return `${showName(r.id)}${r.id === 'limited' ? ' (reserved: the app ignores it)' : BUILTIN_ROLE_IDS.includes(r.id) ? ' (replaces built-in)' : ''}: ${parts.join('; ')}`
  })
}

const sameDir = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino

/** ~havn/havn is still the directory the checks looked at: not a link, same inode. */
function checkSameOld(old, first) {
  let st = null
  try { st = lstatSync(old) } catch { /* gone */ }
  if (!st || st.isSymbolicLink() || !st.isDirectory() || !sameDir(st, first)) {
    throw new Plain(`${old} changed during the move`)
  }
}

/** Sum of the KiB `du -sk` printed, as havn, in bytes. */
async function sizeAsHavn(paths, deps) {
  if (!paths.length) return 0
  const r = await asHavn(['du', '-sk', '--', ...paths], deps, 10 * 60_000)
  if (r.code !== 0) throw new Plain('the old tree could not be measured', r.stderr.slice(0, 200))
  let kib = 0
  for (const line of r.stdout.split('\n')) {
    const m = /^(\d+)\s/.exec(line)
    if (m) kib += Number(m[1])
  }
  return kib * 1024
}

/** Free bytes on the filesystem holding `path`. */
function freeBytes(path) {
  const s = statfsSync(path)
  return Number(s.bavail) * Number(s.bsize)
}

/**
 * Move a box on the old layout to /opt/havn. Returns { already: true, last }
 * on a box already moved; otherwise { version, from, oldTree }. On any
 * failure after the first change it undoes what it did, step by step, and
 * throws with `err.undo` = { oldUp, notes, complete }. The update path unit
 * is turned on only after the lock is let go, so a request it finds starts an
 * update that can run.
 */
export async function move(depsIn) {
  const deps = resolveDeps(depsIn)
  const release = takeLock(deps)
  if (!release) throw new Plain(MOVE_BUSY)
  let r
  try {
    r = await moveLocked(deps)
  } finally {
    release()
  }
  if (!r.already) {
    const e = await deps.run('systemctl', ['enable', '--now', 'havn-update.path'], { env: baseEnv(), timeoutMs: 60_000 })
    if (e.code !== 0) {
      const say = deps.out ?? ((line) => deps.log(line))
      say(`Warning: the update path unit could not be turned on; /update will not work until: systemctl enable --now havn-update.path (${e.stderr.slice(0, 200)})`)
    }
  }
  return r
}

async function moveLocked(deps) {
  const P = deps.paths
  const say = deps.out ?? ((line) => deps.log(line))
  const old = P.homeLink

  // ---- Checks. Nothing is changed until they all pass. ----
  let ost = null
  try { ost = lstatSync(old) } catch { /* none */ }
  if (ost && ost.isSymbolicLink()) {
    const to = readlinkSync(old)
    if (to === P.root && readVersion(P.root)) {
      const last = moveRecords(P, false)[0]?.rec
      return {
        already: true,
        last: last ? { state: last.undone ? 'undone' : last.finished ? 'finished' : 'unfinished', at: last.finishedAt ?? last.at, dropped: Array.isArray(last.dropped) ? last.dropped : [] } : null,
      }
    }
    throw new Plain(`${old} is already a link, but not to a finished ${P.root}`, safeShow(to))
  }
  if (!ost || !ost.isDirectory()) throw new Plain(`there is no old install at ${old}`)
  const havn = deps.lookup(APP_USER)
  if (ost.uid !== havn.uid) throw new Plain(`${old} does not belong to havn`)
  if (exists(P.root)) {
    const rst = lstatSync(P.root)
    if (!rst.isDirectory() || rst.isSymbolicLink()) throw new Plain(`${P.root} is not a directory`)
    const present = readdirSync(P.root)
    if (present.length) {
      throw new Plain(`${P.root} is not empty. If an earlier move stopped part way, run sudo havn-move-to-opt --undo first`, present.slice(0, 3).map(showName).join(', '))
    }
  }
  const oldUnit = currentContent(join(P.units, 'havn.service'))
  if (oldUnit === null) throw new Plain('this box has no havn.service; it is not a hosted box')
  const risky = riskyDropIns(P)
  if (risky.length) throw new Plain(`drop-ins that point into the old tree (or are not plain files); move or fix them first: ${risky.join(', ')}`)
  if (exists(join(P.units, 'havn.service.d', 'egress.conf')) && !exists(join(P.units, 'havn-tools-guard.service'))) {
    throw new Plain('the egress fence here is from an older release; run npm run enable-egress for this box first')
  }

  const readEnv = () => readOldFile(join(old, '.env'), MAX_OLD_ENV_BYTES, 'the old .env is not a plain file of havn\'s', havn.uid)
  const firstEnv = readEnv()
  if (firstEnv === null) {
    throw new Plain('this box has no settings (.env) yet, so it has not been set up; finish setup first, or recreate it from the new cloud-init')
  }
  const lossy = (env) => {
    if (env.unsafe.length) {
      throw new Plain(`These settings have characters the new layout can't carry safely: ${env.unsafe.join(', ')}. Fix them in ${join(old, '.env')} and run the move again.`)
    }
  }
  lossy(carryEnv(firstEnv))

  // roles.json is havn-writable on the old layout: shown, saved, installed only when asked (R26).
  let roles = null
  let rolesWhy = ''
  try {
    roles = readOldFile(join(old, 'roles.json'), MAX_ROLES_BYTES, 'roles.json is not a plain file of havn\'s', havn.uid)
    if (roles !== null) checkRoles(roles)
  } catch (err) {
    roles = null
    rolesWhy = err instanceof Plain ? err.message : 'roles.json could not be read'
  }
  if (deps.keepRoles && roles === null) {
    throw new Plain(`--keep-roles was given, but ${rolesWhy || 'the old tree has no roles.json'}. Run the move without --keep-roles, or fix roles.json first.`)
  }

  // The data folders: never a link, and everything in them readable by havn,
  // or its copy would come out short.
  const dataDirs = DATA_DIRS.filter((d) => d !== 'owner')
  const present = []
  for (const d of dataDirs) {
    let st = null
    try { st = lstatSync(join(old, d)) } catch { continue }
    if (st.isSymbolicLink()) throw new Plain(`${d} in the old tree is a link; move or replace it first`)
    present.push(join(old, d))
  }
  const ownerSrc = OWNER_FILES.map((name) => [join(old, name), join(old, 'owner', name)].find((p) => {
    try { return lstatSync(p).isFile() } catch { return false }
  }))
  const toCheck = [...present, ...ownerSrc.filter(Boolean)]
  if (toCheck.length) {
    const f = await asHavn(['find', ...toCheck, '!', '-readable', '-print', '-quit'], deps, 10 * 60_000)
    const first = f.stdout.split('\n')[0]
    if (first) throw new Plain(`havn cannot read ${safeShow(first)}, so it cannot be copied; fix its permissions and run the move again`)
    if (f.code !== 0) throw new Plain('the old data could not be checked', f.stderr.slice(0, 200))
  }

  // The release this tool came with: move builds that one, no other.
  const want = (() => {
    try { return (readNoFollow(P.toolVersion, 64, 'tool version') ?? '').trim() } catch { return '' }
  })()
  if (!PLAIN_VERSION.test(want)) throw new Plain(`${P.toolVersion} is missing; run npm run move-to-opt from your machine, which installs it`)

  const from = (() => {
    try {
      const v = (readOldFile(join(old, 'VERSION'), 64, 'version', havn.uid) ?? '').trim()
      return PLAIN_VERSION.test(v) ? v : 'unknown'
    } catch {
      return 'unknown'
    }
  })()

  ensureDir(P.staging, 0o755, deps)
  ensureDir(P.backups, 0o700, deps)
  const rootWasThere = exists(P.root)
  ensureDir(P.root, 0o755, deps)
  try {
    checkOneDisk(deps)
    // Room for the build, the data copy and the old-tree tarball.
    const dataBytes = await sizeAsHavn(present, deps)
    const treeBytes = await sizeAsHavn([old], deps)
    // The Claude Code session copy lands in ~havn too (v1.92.1).
    const sessions = claudeSessionsToCarry(P)
    const sessionBytes = sessions ? await sizeAsHavn([sessions.from], deps) : 0
    const dev = deps.statDev ?? ((p) => statSync(p).dev)
    const free = deps.statfs ?? freeBytes
    const need = new Map()
    const add = (path, bytes) => {
      const k = dev(path)
      const e = need.get(k) ?? { path, bytes: 0 }
      e.bytes += bytes
      need.set(k, e)
    }
    add(P.root, STAGE_BYTES + dataBytes)
    add(P.appHome, treeBytes + sessionBytes)
    for (const e of need.values()) {
      const have = free(e.path)
      if (have < e.bytes) {
        throw new Plain(`not enough free disk space on the disk holding ${e.path}: the build, the data copy, the old-tree tarball and the session copy need about ${mb(e.bytes)}, and ${mb(have)} is free`)
      }
    }
  } catch (err) {
    if (!rootWasThere) try { rmdirSync(P.root) } catch { /* not empty: leave it */ }
    throw err
  }

  // ---- The record --undo works from, written before the first change. ----
  const ts = deps.now()
  const dir = join(P.backups, `pre-opt-${ts}`)
  mkdirSync(dir, { mode: 0o700 })
  const day = new Date(ts).toISOString().slice(0, 10).replace(/-/g, '')
  const oldName = freeName(P.appHome, `${basename(old)}-pre-opt-${day}`, '.tgz')
  const rec = {
    at: ts,
    from,
    oldName,
    saved: moveTargets(P).map(saveFile),
    newUnits: ROOT_UNITS.filter((u) => !exists(join(P.units, u))),
    dropped: carryEnv(firstEnv).dropped,
    stopped: false,
    finished: false,
    undone: false,
  }
  writeRecord(dir, rec)
  say(`Moving Havn ${from} from ${old} to ${P.root}. Undo record: ${dir}`)

  let staged = null
  try {
    await ensureBuildUser(deps)
    staged = await stage(deps)
    if (staged.version !== want) throw new Plain('A newer release came out while moving. Run the move again.', `${staged.version}, not ${want}`)
    const template = staged.rootFiles.get(UNIT_TEMPLATE)
    if (template === undefined) throw new Plain(`the release has no deploy/${UNIT_TEMPLATE}`)
    const unit = renderHavnUnit(template, unitHost(oldUnit, deps))
    const lost = unitLinesLost(oldUnit, unit)
    if (lost.length) say(`Old havn.service lines the new unit does not have: ${lost.join(' | ')}`)

    // ---- From here havn is down; any failure is undone. ----
    rec.stopped = true
    writeRecord(dir, rec)
    const stop = await deps.run('systemctl', ['stop', SERVICE], { env: baseEnv(), timeoutMs: 120_000 })
    if (stop.code !== 0) throw new Plain('the assistant could not be stopped', stop.stderr.slice(0, 200))

    // Settings, read again now havn is stopped, from the same tree the checks saw.
    checkSameOld(old, ost)
    const envText = readEnv()
    checkSameOld(old, ost)
    if (envText === null) throw new Plain('the old .env went away during the move')
    const env = carryEnv(envText)
    lossy(env)

    // Code from the release: swap into the empty tree (it also makes the owner-file links).
    swap(staged.dir, P.root, join(dir, 'swap'), deps)
    makeDataDirs(P.root, deps)
    symlinkSync(P.envFile, join(P.root, '.env'))

    // havn's data, copied by havn. Links are copied as links, never followed.
    for (const src of present) {
      const d = basename(src)
      await havnStep(['cp', '-a', '--no-dereference', '-T', src, join(P.root, d)], `copying ${d} failed`, deps, 30 * 60_000)
      fixDataMode(join(P.root, d))
    }
    for (let i = 0; i < OWNER_FILES.length; i++) {
      const src = ownerSrc[i]
      if (src) await havnStep(['cp', '-a', '--no-dereference', '-T', src, join(P.root, 'owner', OWNER_FILES[i])], `copying ${OWNER_FILES[i]} failed`, deps)
    }
    await carryClaudeSessions(P, rec, dir, say, deps)
    // Top-level names that are not data, owner files or code stay in the old tree; say which.
    const known = new Set([...DATA_DIRS, ...OWNER_FILES, ...CODE_PATHS, '.env', 'roles.json', '.git', '.gitignore'])
    let left = []
    try { left = readdirSync(old).filter((n) => !known.has(n)) } catch { /* listing is only a note */ }
    if (left.length) say(`Not carried, still in the old tree: ${left.slice(0, 20).map(showName).join(', ')}${left.length > 20 ? ` and ${left.length - 20} more` : ''}`)
    // A request left in the old store must not start an update the moment the path unit is on.
    await havnStep(['rm', '-f', '--', join(P.root, 'store', UPDATE_REQUEST_NAME)], 'clearing the old update request failed', deps)
    installEnvFile(P.envFile, env.content, havn.gid, deps)
    // Already set up: a later store/setup-env must never be imported over these.
    writeImportedMarker(deps)
    // As after an update: skills and CLAUDE.md conventions, as havn, best effort (R24 allows it).
    await postUpdate(P.root, deps)
    say(`Settings carried: ${env.kept}.`)
    if (env.dropped.length) say(`Settings dropped (not allowed on the locked layout): ${env.dropped.join(', ')}`)
    if (env.other) say(`Lines that are not settings, dropped: ${env.other}`)
    for (const u of env.urls) say(`Address carried: ${u.key} -> ${u.host}`)

    if (roles !== null) {
      writeNoFollow(join(dir, 'roles.json'), roles, 0o600)
      say(`roles.json from the old tree (saved root-only in ${dir}):`)
      for (const l of rolesSummary(roles)) say(`  ${l}`)
      if (deps.keepRoles) {
        ensureDir(P.etc, 0o755, deps)
        installRootFile(P.roles, roles, 0o644)
        say(`roles.json installed at ${P.roles} (--keep-roles).`)
      } else {
        say(`Not installed: the box uses the built-in roles. Check the list above and run the move with --keep-roles to keep it, or copy it to ${P.roles} by hand.`)
      }
    } else if (rolesWhy) {
      say(`Warning: ${rolesWhy}; it is left in the old tree and the box uses the built-in roles.`)
    }

    // Root-side files from the checked archive (R22), then the unit and drop-ins.
    ensureDir(P.etc, 0o755, deps)
    await syncRootFiles(staged.rootFiles, deps, true)
    installRootFile(join(P.units, 'havn.service'), unit, 0o644)
    const dropIns = [['havn.service.d', '20-journal.conf', JOURNAL_DROPIN]]
    if (exists(join(P.units, 'havn.service.d', 'egress.conf'))) dropIns.push(['havn.service.d', 'egress.conf', EGRESS_DROPIN])
    if (exists(join(P.units, 'havn-setup.service'))) dropIns.push(['havn-setup.service.d', '20-journal.conf', JOURNAL_DROPIN])
    for (const [d, n, text] of dropIns) {
      mkdirSync(join(P.units, d), { recursive: true, mode: 0o755 })
      installRootFile(join(P.units, d, n), text, 0o644)
    }
    for (const [n, text] of Object.entries(SETUP_UNITS_LOCKED)) {
      if (exists(join(P.units, n))) installRootFile(join(P.units, n), text, 0o644)
    }
    if (exists(P.logrotate)) installRootFile(P.logrotate, LOGROTATE_LOCKED, 0o644)
    await installPtrace(deps)

    // The old tree: a tarball (private to havn, and a failure is only a note:
    // the renamed tree is the real copy), then the tree itself renamed, then
    // ~havn/havn becomes the link. All by havn, in its own home.
    const aside = join(P.appHome, oldName)
    const tgz = `${aside}.tgz`
    // A file havn cannot read (an old root-owned 0600 backup) is left out and named, never fatal.
    const tar = await asHavn(['/bin/sh', '-c', 'umask 077 && exec tar --ignore-failed-read -czf "$1" -C "$2" "$3"', 'sh', tgz, dirname(old), basename(old)], deps, 30 * 60_000)
    const skipped = tarSkipped(tar.stderr)
    if (tar.code === 0 && skipped.length) {
      say(`${skipped.length} file${skipped.length === 1 ? '' : 's'} havn could not read ${skipped.length === 1 ? 'was' : 'were'} left out of the tarball: ${skipped.slice(0, 20).map(showPath).join(', ')}${skipped.length > 20 ? ` and ${skipped.length - 20} more` : ''}. They are still in ${aside}.`)
    }
    if (tar.code !== 0) {
      say(`Note: the tarball of the old tree could not be made (${tar.stderr.slice(0, 200).trim()}); the old tree itself is kept at ${aside}.`)
      await asHavn(['rm', '-f', '--', tgz], deps)
    }
    await havnStep(['mv', '-T', old, aside], 'the old tree could not be set aside', deps)
    await havnStep(['ln', '-sT', P.root, old], `${old} could not be linked to ${P.root}`, deps)

    await systemctl(['daemon-reload'], deps)
    await systemctl(['enable', 'havn-recover.service'], deps)
    if (!(await restartHealthy(deps, HEALTH_NEED_MS, HEALTH_GIVE_UP_MS))) throw new Plain('the moved assistant did not stay up')

    rec.finished = true
    rec.finishedAt = deps.now()
    writeRecord(dir, rec)
    say(`Moved. Havn ${staged.version} runs from ${P.root}. The old tree is kept at ${aside}${tar.code === 0 ? ` (and ${tgz})` : ''}.`)
    return { version: staged.version, from, oldTree: aside }
  } catch (err) {
    deps.log(`move failed: ${err && err.message}`)
    err.undo = await undoFrom(dir, rec, deps)
    throw err
  } finally {
    try {
      await stopBuildProcesses(deps)
      removeStages(P.staging)
    } catch (err) {
      deps.log(`left the stage in place: ${err && err.message}`)
    }
  }
}

/** A data folder back to 0750 after havn's copy set it to the old one's mode. Root's parent, so the name holds still. */
function fixDataMode(path) {
  const fd = openSync(path, FS.O_RDONLY | FS.O_DIRECTORY | FS.O_NOFOLLOW)
  try { fchmodSync(fd, 0o750) } finally { closeSync(fd) }
}

/**
 * Undo the newest move not yet undone, finished or not. Refuses one older
 * than two hours (from when it finished, or started if it never did): the
 * old tree would lose what the assistant has done since.
 */
export async function undoMove(depsIn) {
  const deps = resolveDeps(depsIn)
  const release = takeLock(deps)
  if (!release) throw new Plain('an update is running; try again in a few minutes')
  try {
    const found = moveRecords(deps.paths, true)[0]
    if (!found) throw new Plain('there is no move to undo')
    const { dir, rec } = found
    const since = Number(rec.finished ? rec.finishedAt : rec.at)
    if (!(deps.now() - since <= UNDO_WINDOW_MS)) {
      throw new Plain(`the move is more than two hours old; undoing it now would lose what the assistant did since. Do it by hand from ${dir}`)
    }
    return await undoFrom(dir, rec, deps)
  } finally {
    release()
  }
}

/**
 * Step by step, each in its own try, so one failure never stops the rest:
 * stop havn; give ~havn/havn back to the old tree (as havn); set /opt/havn
 * aside in the root-only backup, but only once ~havn/havn is a real directory
 * again; turn off the units move added; put every saved system file back;
 * daemon-reload; start the old install. The record is marked undone only
 * when every step worked, so --undo can be run again.
 */
async function undoFrom(dir, rec, deps) {
  const P = deps.paths
  const notes = []
  let complete = true
  const step = async (what, fn) => {
    try {
      await fn()
    } catch (err) {
      complete = false
      notes.push(`${what}: ${err && err.message}`)
    }
  }
  const must = (r, what) => { if (r.code !== 0) throw new Error(`${what} exited ${r.code} ${r.stderr.slice(0, 200)}`.trim()) }
  const old = P.homeLink
  const aside = join(P.appHome, String(rec.oldName))

  if (rec.stopped) await step('stopping havn', async () => must(await deps.run('systemctl', ['stop', SERVICE], { env: baseEnv(), timeoutMs: 120_000 }), 'systemctl stop'))

  let realDir = false
  await step(`giving ${old} back to the old tree`, async () => {
    let st = null
    try { st = lstatSync(old) } catch { /* none */ }
    if (st && st.isSymbolicLink() && readlinkSync(old) === P.root) {
      must(await asHavn(['rm', '-f', '--', old], deps), 'rm')
      st = null
    }
    if (!st && exists(aside)) must(await asHavn(['mv', '-T', aside, old], deps), 'mv')
    try { st = lstatSync(old) } catch { st = null }
    realDir = !!st && st.isDirectory() && !st.isSymbolicLink()
    if (!realDir) throw new Error(`${old} is not the old tree again`)
  })

  if (exists(P.root)) {
    if (realDir) {
      await step(`setting ${P.root} aside`, async () => {
        if (readdirSync(P.root).length === 0) rmdirSync(P.root)
        else (deps.rename ?? renameSync)(P.root, join(dir, freeName(dir, 'opt-havn')))
      })
    } else {
      complete = false
      notes.push(`${P.root} is left in place, since ${old} is not the old tree again`)
    }
  }

  // The session folder move copied (the old one was never touched). Only
  // that one name: the record is root's, but it is checked anyway.
  if (rec.claudeSessions && rec.claudeSessions === join(P.appHome, '.claude', 'projects', claudeProjectSlug(P.root))) {
    await step('removing the copied Claude Code sessions', async () => must(await asHavn(['rm', '-rf', '--', rec.claudeSessions], deps), 'rm'))
  }

  for (const u of rec.newUnits ?? []) {
    if (!ROOT_UNITS.includes(u) || !exists(join(P.units, u))) continue
    const args = u.endsWith('.path') ? ['disable', '--now', u] : ['disable', u]
    await step(`systemctl ${args.join(' ')}`, async () => must(await deps.run('systemctl', args, { env: baseEnv(), timeoutMs: 60_000 }), 'systemctl disable'))
  }
  const targets = new Set(moveTargets(P))
  for (const s of rec.saved) {
    // Only names this tool writes: the record is root's, but it is checked anyway.
    if (!targets.has(s.path)) continue
    await step(`putting back ${s.path}`, async () => putBack(s, deps))
  }
  await step('daemon-reload', async () => must(await deps.run('systemctl', ['daemon-reload'], { env: baseEnv(), timeoutMs: 60_000 }), 'daemon-reload'))
  let oldUp = null
  if (rec.stopped) {
    await step('starting the old install', async () => {
      oldUp = await restartHealthy(deps, ROLLBACK_NEED_MS, ROLLBACK_GIVE_UP_MS)
      if (!oldUp) throw new Error('it did not stay up')
    })
  }
  await step('writing the undo record', async () => {
    rec.undone = complete
    rec.undoNotes = notes
    rec.undoneAt = deps.now()
    writeRecord(dir, rec)
  })
  for (const n of notes) deps.log(`undo: ${n}`)
  return { oldUp, notes, complete }
}

const UNDO_AGAIN = 'Undo did not finish. Run sudo havn-move-to-opt --undo again.'

/**
 * `move [--keep-roles]` and `move --undo` as the command line sees them. 0
 * done (or already moved), EXIT_NOT_READY when the release is not published
 * yet (nothing was changed), 1 for anything else. Never prints a setting's
 * value.
 */
export async function moveCli(depsIn, argv = [], out = process.stdout, err = process.stderr) {
  const deps = { ...(depsIn ?? {}) }
  deps.out ??= (line) => out.write(`${line}\n`)
  for (const a of argv) {
    if (a !== '--undo' && a !== '--keep-roles') {
      err.write(`havn-root move: unknown option ${safeShow(a)}\n`)
      return 2
    }
  }
  if (argv.includes('--keep-roles')) deps.keepRoles = true
  const tellUndo = (u, prefix) => {
    for (const n of u.notes) err.write(`${prefix}: undo: ${n}\n`)
    if (!u.complete) err.write(`${prefix}: ${UNDO_AGAIN}\n`)
  }
  if (argv.includes('--undo')) {
    try {
      const u = await undoMove(deps)
      tellUndo(u, 'havn-root move --undo')
      if (!u.complete) return 1
      out.write(u.oldUp === null ? 'Undone: the old install was never stopped and is still running.\n' : 'Undone: the old install is back in place and running.\n')
      return 0
    } catch (e) {
      err.write(`havn-root move --undo: ${e && e.message}\n`)
      if (!(e instanceof Plain)) err.write(`havn-root move --undo: ${UNDO_AGAIN}\n`)
      return 1
    }
  }
  try {
    const r = await move(deps)
    if (r.already) {
      out.write(`${ALREADY_MOVED}\n`)
      const l = r.last
      if (l) {
        out.write(`Last move record: ${l.state}${l.at ? ` (${new Date(Number(l.at)).toISOString()})` : ''}.\n`)
        if (l.dropped.length) out.write(`Settings dropped at the move: ${l.dropped.join(', ')}\n`)
      }
    }
    return 0
  } catch (e) {
    err.write(`havn-root move: ${e && e.message}\n`)
    const u = e && e.undo
    if (u) {
      tellUndo(u, 'havn-root move')
      if (u.complete) {
        if (u.oldUp === null) err.write('havn-root move: the assistant was never stopped and kept running.\n')
        else err.write('havn-root move: put back: the old install is running again.\n')
      }
    }
    if (e instanceof Plain && e.reason === MOVE_BUSY) return EXIT_BUSY
    return e instanceof Plain && e.reason === NOT_READY ? EXIT_NOT_READY : 1
  }
}

// ---------- CLI ----------

/**
 * `provision` as the command line sees it: 0 done, EXIT_NOT_READY when the
 * release is not published yet (cloud-init tries again), 1 for anything else.
 */
export async function provisionCli(deps, out = process.stdout, err = process.stderr) {
  try {
    const r = await provision(deps)
    out.write(`Installed Havn ${r.version} in ${(deps?.paths?.root) ?? LOCKED_ROOT}.\n`)
    return 0
  } catch (e) {
    err.write(`havn-root provision: ${e && e.message}\n`)
    return e instanceof Plain && e.reason === NOT_READY ? EXIT_NOT_READY : 1
  }
}

async function main(argv) {
  process.umask(0o022)
  const cmd = argv[0]
  if (cmd === 'update') {
    await runUpdate()
    return 0
  }
  if (cmd === 'import-env') {
    try {
      if (importEnv() === 'already') process.stdout.write(`${ALREADY_IMPORTED_NOTE}\n`)
      return 0
    } catch (err) {
      process.stderr.write(`havn-root import-env: ${err && err.message}\n`)
      return 1
    }
  }
  if (cmd === 'recover') {
    const r = recover()
    if (r.busy) process.stdout.write('An update is running; nothing to recover.\n')
    else if (r.restored.length) process.stdout.write(`Put back an unfinished update: ${r.restored.join(', ')}\n`)
    return 0
  }
  if (cmd === 'provision') return provisionCli()
  if (cmd === 'env-set') {
    const args = argv.slice(1)
    let text = ''
    try {
      if (!args.length) text = readStdin(MAX_ENV_SET_BYTES)
    } catch (err) {
      process.stderr.write(`havn-root env-set: ${err && err.message}\n`)
      return 1
    }
    return envSetCli(undefined, args, text)
  }
  if (cmd === 'move') {
    // The operator's ssh may drop mid-move: finish (or undo) anyway, and
    // never die on a closed output.
    process.on('SIGHUP', () => {})
    process.stdout.on('error', () => {})
    process.stderr.on('error', () => {})
    return moveCli(undefined, argv.slice(1))
  }
  process.stderr.write('usage: havn-root.mjs update | import-env | recover | provision | move [--keep-roles | --undo] | env-set [KEY=value ...]\n')
  return 2
}

const isMain = (() => {
  try {
    return !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
  } catch {
    return false
  }
})()

if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`havn-root: ${err && err.stack ? err.stack : err}\n`)
      process.exit(1)
    },
  )
}

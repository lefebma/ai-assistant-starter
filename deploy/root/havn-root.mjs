// havn-root: the root half of a locked Havn box (card #308).
//
// Installed root-owned at /usr/local/lib/havn/havn-root.mjs and run as
//   /usr/bin/node /usr/local/lib/havn/havn-root.mjs update | import-env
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
import {
  closeSync, constants as FS, fchmodSync, fchownSync, fstatSync, fsyncSync, lchownSync,
  lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync,
  realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

// ---------- Constants. Copied from src/hosted/layout.ts (this file cannot
// import app code); tests/havn-root.test.ts asserts they stay equal. ----------

export const LOCKED_ROOT = '/opt/havn'
export const HAVN_ENV_FILE = '/etc/havn/havn.env'
export const UPDATE_STATUS_FILE = '/run/havn-update/status.json'
export const UPDATE_REQUEST_NAME = 'update-request.json'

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
const NOFOLLOW_READ = FS.O_RDONLY | FS.O_NOFOLLOW | FS.O_NONBLOCK

export const DEFAULT_PATHS = {
  root: LOCKED_ROOT,
  staging: '/var/lib/havn-update',
  backups: '/var/backups/havn',
  status: UPDATE_STATUS_FILE,
  request: `${LOCKED_ROOT}/store/${UPDATE_REQUEST_NAME}`,
  setupEnv: `${LOCKED_ROOT}/store/setup-env`,
  envFile: HAVN_ENV_FILE,
}

/** A failure with a reason plain enough to show the owner. */
class Plain extends Error {
  constructor(reason, detail) {
    super(detail ? `${reason} (${detail})` : reason)
    this.reason = reason
  }
}

const reasonOf = (err, fallback) => (err instanceof Plain ? err.reason : fallback)

// ---------- Env filtering ----------

/** Keys that change how programs load code or find binaries. */
export const ENV_DENY = [/^NODE_OPTIONS$/, /^LD_/, /^PATH$/, /^HOME$/, /_BIN$/]
const ENV_KEY = /^[A-Z][A-Z0-9_]*$/

/** Keep `KEY=value` lines with a plain key that no deny rule matches. Drop everything else. */
export function filterEnv(text) {
  let out = ''
  for (const raw of String(text).split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq)
    if (!ENV_KEY.test(key)) continue
    if (ENV_DENY.some((r) => r.test(key))) continue
    out += `${line}\n`
  }
  return out
}

/** Existing lines keep their place; a key setup also has takes setup's value; new keys go at the end. */
function mergeEnv(existing, incoming) {
  const add = new Map()
  for (const line of incoming.split('\n')) {
    if (!line) continue
    add.set(line.slice(0, line.indexOf('=')), line)
  }
  const out = []
  const lines = existing.split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  for (const line of lines) {
    const eq = line.indexOf('=')
    const key = eq > 0 ? line.slice(0, eq) : null
    if (key !== null && add.has(key)) {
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

/** Every symlink under `dir` that is absolute or resolves outside `dir`. Never follows links. */
export function findEscapingLinks(dir) {
  const bad = []
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name)
      const st = lstatSync(p)
      if (st.isSymbolicLink()) {
        const to = readlinkSync(p)
        if (isAbsolute(to) || !inside(dir, resolve(dirname(p), to))) bad.push(p)
      } else if (st.isDirectory()) {
        walk(p)
      }
    }
  }
  walk(dir)
  return bad
}

// ---------- Files root reads and writes ----------

/**
 * Read a small file without following a final symlink. Throws Plain(reason)
 * for a link, a non-regular file, the wrong owner or an oversize file.
 * Returns null when it does not exist.
 */
function readNoFollow(path, maxBytes, reason, ownerUid) {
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

/** Create or truncate `path` without following a final link, write, fsync, set the mode. */
function writeNoFollow(path, content, mode) {
  const fd = openSync(path, FS.O_WRONLY | FS.O_CREAT | FS.O_TRUNC | FS.O_NOFOLLOW, mode)
  try {
    writeSync(fd, content)
    fchmodSync(fd, mode)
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
function fixOwner(path, uid, gid) {
  const st = lstatSync(path)
  if (st.isSymbolicLink()) {
    lchownSync(path, uid, gid)
    return
  }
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
    lookup: lookupIds,
    log: (msg) => process.stderr.write(`havn-root: ${msg}\n`),
    restore,
    ...deps,
    paths: { ...DEFAULT_PATHS, ...(deps.paths ?? {}) },
  }
}

const baseEnv = () => ({ PATH: UNIT_PATH })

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
    text = readNoFollow(path, MAX_REQUEST_BYTES, 'bad request')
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
    throw new Plain('the new release is not ready yet', String(err && err.message))
  }
  if (!res.ok) throw new Plain('the new release is not ready yet', `HTTP ${res.status} for ${url}`)
  const len = Number(res.headers?.get?.('content-length') ?? 0)
  if (len > maxBytes) throw new Plain('the new release is not ready yet', `${url} is too large`)
  let buf
  try {
    buf = Buffer.from(await res.arrayBuffer())
  } catch (err) {
    throw new Plain('the new release is not ready yet', String(err && err.message))
  }
  if (buf.length > maxBytes) throw new Plain('the new release is not ready yet', `${url} is too large`)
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
  mkdirSync(home, { mode: 0o700 })
  deps.chown(home, build.uid, build.gid)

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
  await takeBack(dir, deps)
  return { dir, version }
}

// ---------- Swap and restore ----------

function exists(p) {
  try { lstatSync(p); return true } catch { return false }
}

function writeManifest(backupDir, m) {
  writeNoFollow(join(backupDir, SWAP_MANIFEST), JSON.stringify(m), 0o600)
}

/**
 * Move the staged code into `target`, keeping what it replaces in
 * `backupDir`. Only CODE_PATHS entries are touched: data folders and owner
 * files are never renamed, chowned or read. Also installs the fixed gog shim
 * (bin/gog, 0755) with bin/package.json marking it CommonJS, since the app's
 * package.json says "type": "module" and the shim uses require().
 */
export function swap(stageDir, target, backupDir, depsIn) {
  const deps = { chown: fixOwner, log: () => {}, ...depsIn }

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
  const m = { movedOut: [], movedIn: [] }
  writeManifest(backupDir, m)
  for (const p of CODE_PATHS) {
    const from = join(stageDir, p)
    if (!exists(from)) continue
    const to = join(target, p)
    if (exists(to)) {
      renameSync(to, join(backupDir, p))
      m.movedOut.push(p)
      writeManifest(backupDir, m)
    }
    renameSync(from, to)
    m.movedIn.push(p)
    writeManifest(backupDir, m)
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
  return m
}

/** Undo `swap`: remove what it moved in, put back what it moved out. */
export function restore(target, backupDir, depsIn) {
  const deps = { log: () => {}, ...depsIn }
  let m
  try {
    m = JSON.parse(readFileSync(join(backupDir, SWAP_MANIFEST), 'utf-8'))
  } catch {
    // No manifest: put back whatever the backup holds.
    const held = CODE_PATHS.filter((p) => exists(join(backupDir, p)))
    m = { movedOut: held, movedIn: held }
  }
  for (const p of m.movedIn) {
    if (!CODE_PATHS.includes(p)) continue
    // Root-owned code; rmSync removes a link itself and never follows one.
    rmSync(join(target, p), { recursive: true, force: true })
  }
  for (const p of m.movedOut) {
    if (!CODE_PATHS.includes(p)) continue
    const from = join(backupDir, p)
    if (!exists(from)) continue
    rmSync(join(target, p), { recursive: true, force: true })
    renameSync(from, join(target, p))
  }
  rmSync(backupDir, { recursive: true, force: true })
}

function pruneBackups(dir, keep, deps) {
  let names = []
  try { names = readdirSync(dir) } catch { return }
  const found = names
    .map((n) => ({ n, m: BACKUP_NAME.exec(n) }))
    .filter((e) => e.m)
    .sort((a, b) => Number(b.m[2]) - Number(a.m[2]))
  for (const e of found.slice(keep)) {
    deps.log(`removing old backup ${e.n}`)
    rmSync(join(dir, e.n), { recursive: true, force: true })
  }
}

// ---------- Restart and health ----------

/**
 * Restart havn and wait for 60 s of continuous `active`, polling every 5 s.
 * Not active before the first active reading is start-up; any drop after it
 * is a failure. Gives up at 90 s.
 */
async function restartHealthy(deps) {
  const r = await deps.run('systemctl', ['restart', SERVICE], { env: baseEnv() })
  if (r.code !== 0) return false
  const start = deps.now()
  let since = null
  for (;;) {
    const a = await deps.run('systemctl', ['is-active', SERVICE], { env: baseEnv() })
    const t = deps.now()
    if (a.code === 0 && a.stdout.trim() === 'active') {
      if (since === null) since = t
      if (t - since >= HEALTH_NEED_MS) return true
    } else if (since !== null) {
      return false
    }
    if (t - start >= HEALTH_GIVE_UP_MS) return false
    await deps.sleep(HEALTH_POLL_MS)
  }
}

async function postUpdate(target, deps) {
  const script = join(target, 'dist', 'scripts', 'post-update.js')
  const r = await deps.run('runuser', ['-u', APP_USER, '--', '/usr/bin/env', '-i', `PATH=${UNIT_PATH}`, `HOME=${APP_HOME}`, '/usr/bin/node', script], {
    cwd: target,
    env: baseEnv(),
    timeoutMs: 2 * 60_000,
  })
  // Best effort, as in the old updater: skills and CLAUDE.md conventions. The
  // health check decides whether the release is good.
  if (r.code !== 0) deps.log(`post-update exited ${r.code}: ${r.stderr.slice(-300)}`)
}

// ---------- update ----------

/**
 * Install the latest release, or say why not. Returns the status it wrote,
 * or null when there was no request (a spurious trigger writes nothing).
 */
export async function runUpdate(depsIn) {
  const deps = resolveDeps(depsIn)
  const P = deps.paths
  const req = readRequest(P.request)
  if (req === 'none') return null
  const from = readVersion(P.root)
  const finish = (s) => {
    const st = { ...s, at: deps.now() }
    writeStatus(st, P.status)
    return st
  }
  if (req === 'bad') return finish({ state: 'failed', from, reason: 'bad request' })
  if (!from) return finish({ state: 'failed', from, reason: 'the running version could not be read' })

  let staged
  try {
    staged = await stage(deps)
  } catch (err) {
    deps.log(`stage failed: ${err && err.message}`)
    try { await stopBuildProcesses(deps) } catch { /* best effort */ }
    try { removeStages(P.staging) } catch { /* best effort */ }
    return finish({ state: 'failed', from, reason: reasonOf(err, 'the update could not be prepared') })
  }
  const to = staged.version
  if (compareVersions(to, from) <= 0) {
    removeStages(P.staging)
    return finish({ state: 'current', from })
  }

  writeStatus({ state: 'running', from, to, at: deps.now() }, P.status)
  let final = null
  let swapped = false
  let wentBack = false
  const backupDir = join(P.backups, `v${from}-${deps.now()}`)

  const goBack = async (state, reason) => {
    if (wentBack) return final
    wentBack = true
    try {
      deps.restore(P.root, backupDir, deps)
    } catch (err) {
      deps.log(`restore failed: ${err && err.message}`)
      try { await deps.run('systemctl', ['restart', SERVICE], { env: baseEnv() }) } catch { /* nothing left to try */ }
      return { state: 'failed', from: '', to, reason: 'the new version did not start and going back failed' }
    }
    try { await deps.run('systemctl', ['restart', SERVICE], { env: baseEnv() }) } catch (err) { deps.log(`restart after restore: ${err && err.message}`) }
    return state === 'rolled_back' ? { state, from, to } : { state, from, reason }
  }

  try {
    ensureDir(P.backups, 0o700, deps)
    let inPlace = false
    try {
      swap(staged.dir, P.root, backupDir, deps)
      inPlace = true
    } catch (err) {
      deps.log(`swap failed: ${err && err.message}`)
      const reason = reasonOf(err, 'the new version could not be put in place')
      // Nothing was moved if the backup was never made (a refused link).
      final = exists(backupDir) ? await goBack('failed', reason) : { state: 'failed', from, reason }
    }
    if (inPlace) {
      swapped = true
      await postUpdate(P.root, deps)
      if (await restartHealthy(deps)) {
        final = { state: 'updated', from, to }
        pruneBackups(P.backups, KEEP_BACKUPS, deps)
      } else {
        final = await goBack('rolled_back')
      }
    }
  } catch (err) {
    deps.log(`update failed after the swap: ${err && err.message}`)
    if (swapped && !wentBack) final = await goBack('rolled_back')
  } finally {
    if (!final) final = { state: 'failed', from, reason: 'the update stopped unexpectedly' }
    final = { ...final, at: deps.now() }
    try { removeStages(P.staging) } catch (err) { deps.log(`could not remove the stage: ${err && err.message}`) }
    writeStatus(final, P.status)
  }
  return final
}

// ---------- import-env ----------

/**
 * Bring setup's env into /etc/havn/havn.env (root:havn 0640), filtered, with
 * setup's values winning, then delete store/setup-env. Returns false when
 * there is nothing to import. A link, a non-regular file, a file havn does
 * not own or an oversize file throws, writes nothing, and the bad entry is
 * still removed (unlink removes a link itself, never its target).
 */
export function importEnv(depsIn) {
  const deps = { chown: fixOwner, lookup: lookupIds, log: () => {}, ...depsIn, paths: { ...DEFAULT_PATHS, ...(depsIn?.paths ?? {}) } }
  const { setupEnv, envFile } = deps.paths
  const parent = dirname(setupEnv)
  try {
    if (lstatSync(parent).isSymbolicLink()) throw new Error(`${parent} is a link; nothing imported`)
  } catch (err) {
    if (err && err.code === 'ENOENT') return false
    throw err
  }
  const havn = deps.lookup(APP_USER)
  let text
  try {
    text = readNoFollow(setupEnv, MAX_SETUP_ENV_BYTES, 'store/setup-env is not a plain file from setup', havn.uid)
  } catch (err) {
    unlinkQuiet(setupEnv)
    throw new Error(`${err.message}; nothing imported`)
  }
  if (text === null) return false

  const incoming = filterEnv(text)
  const existing = readNoFollow(envFile, 1024 * 1024, `${envFile} is not a plain file`) ?? ''
  const merged = mergeEnv(existing, incoming)

  const dir = dirname(envFile)
  mkdirSync(dir, { recursive: true, mode: 0o755 })
  const tmp = join(dir, `.havn.env.${process.pid}.tmp`)
  unlinkQuiet(tmp)
  try {
    writeNoFollow(tmp, merged, 0o640)
    deps.chown(tmp, 0, havn.gid)
    const fd = openSync(tmp, FS.O_RDONLY | FS.O_NOFOLLOW)
    try { fchmodSync(fd, 0o640) } finally { closeSync(fd) }
    renameSync(tmp, envFile)
  } catch (err) {
    unlinkQuiet(tmp)
    throw err
  }
  unlinkSync(setupEnv)
  return true
}

// ---------- CLI ----------

async function main(argv) {
  process.umask(0o022)
  const cmd = argv[0]
  if (cmd === 'update') {
    await runUpdate()
    return 0
  }
  if (cmd === 'import-env') {
    try {
      importEnv()
      return 0
    } catch (err) {
      process.stderr.write(`havn-root import-env: ${err && err.message}\n`)
      return 1
    }
  }
  if (cmd === 'move' || cmd === 'provision') {
    process.stderr.write(`havn-root ${cmd}: not in this version yet\n`)
    return 2
  }
  process.stderr.write('usage: havn-root.mjs update | import-env | move\n')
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

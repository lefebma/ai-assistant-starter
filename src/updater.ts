/**
 * Update system for AI Assistant instances.
 *
 * Two install kinds update differently; src/update/plan.ts owns the rules and
 * the reasoning. Source installs fetch the repo and rebuild. Bundle installs
 * swap in a published release payload, because they have no TypeScript
 * toolchain and frequently no system npm at all.
 *
 * Everything here is I/O over those decisions. Downloads use global fetch and
 * extraction uses tar, both of which exist on macOS, Linux, and Windows 10+.
 * The old curl+unzip pair did not: Windows ships neither unzip nor a way to
 * get one, so /update could not even reach its first step there.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, cpSync, rmSync, readdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { logger } from './logger.js'
import { PROJECT_ROOT } from './env.js'
import { onLockedLayout } from './hosted/layout.js'
import { syncAlwaysOnSkills } from './skills/sync.js'
import { ensurePlaywrightMcp } from './setup/mcp-config.js'
import {
  detectInstallKind,
  bundleAssetName,
  pickReleaseAsset,
  planUpdate,
  BUNDLE_PAYLOAD_PATHS,
  PRESERVED_PATHS,
  SOURCE_ENGINE_PATHS,
  SOURCE_INSTALL_ARGS,
  type InstallEnvironment,
  type InstallKind,
} from './update/plan.js'
import { carryOver, moveAside, moveInto, restoreBackup } from './update/swap.js'
import { ensureFileMarkerSection, ensureRequestSection } from './update/conventions.js'
import { pruneBackups } from './update/backups.js'


/**
 * Register the Playwright browser tools after a payload swap.
 *
 * Same role as syncAlwaysOnSkills above: reconcile owner-facing config that the
 * payload itself must not carry. .mcp.json is in neither PRESERVED_PATHS nor
 * BUNDLE_PAYLOAD_PATHS, so an update leaves it alone, which would strand every
 * install predating browser automation until its owner re-ran setup by hand.
 * Merging (never replacing) keeps a hand-edited entry intact, and a failure
 * here costs browser tools, not the update.
 */
function syncPlaywrightMcp(): void {
  try {
    const { outcome } = ensurePlaywrightMcp(PROJECT_ROOT, process.execPath)
    if (outcome === 'created' || outcome === 'added') {
      logger.info({ outcome }, 'Registered Playwright browser tools in .mcp.json')
    } else if (outcome === 'unparsable') {
      logger.warn('.mcp.json is not valid JSON; left untouched, browser tools not registered')
    }
  } catch (err) {
    logger.warn({ err }, 'Could not register browser tools; continuing update')
  }
}

/**
 * Teach an existing install the [[file:]] convention and the /request hint.
 *
 * Also run at startup (src/index.ts): an update is applied by the updater of
 * the version being replaced, which does not know a section added by the new
 * one, so without the startup call the new section arrives one update late.
 *
 * CLAUDE.md is in PRESERVED_PATHS, so the template's copy of this section
 * only ever reaches a fresh install. Without this, sending a file works on
 * every box and the assistant on an older one has no idea it can.
 */
export function syncReplyConventions(): void {
  try {
    const path = resolve(PROJECT_ROOT, 'CLAUDE.md')
    if (!existsSync(path)) return
    const before = readFileSync(path, 'utf-8')
    const withFile = ensureFileMarkerSection(before)
    const after = ensureRequestSection(withFile ?? before) ?? withFile
    if (!after) return
    writeFileSync(path, after)
    if (withFile) logger.info('Documented the [[file:]] marker in CLAUDE.md')
    if (after !== withFile) logger.info('Documented /request in CLAUDE.md')
  } catch (err) {
    logger.warn({ err }, 'Could not document the file marker; continuing update')
  }
}

/**
 * The owner-facing reconciliation a source update ends with: install any new
 * always-on skills bundled in templates/ (existing user skills are never
 * overwritten), register the browser tools for installs that predate them,
 * and teach CLAUDE.md the reply conventions. Each step logs and carries on.
 *
 * Shared by applySourceUpdate and scripts/post-update.ts, which root runs as
 * havn after it installs a release on a locked box (deploy/root/havn-root.mjs).
 * There (`locked`) .mcp.json is root-owned code the release rendered in the
 * stage, so it is not touched.
 */
export function runPostUpdateSync(locked: boolean = false): void {
  try {
    const syncResult = syncAlwaysOnSkills()
    if (syncResult.installed.length > 0) {
      logger.info({ installed: syncResult.installed }, 'Installed new always-on skills')
    }
    if (syncResult.errors.length > 0) {
      logger.warn({ errors: syncResult.errors }, 'Some always-on skills failed to install')
    }
  } catch (syncErr) {
    logger.warn({ syncErr }, 'Always-on skill sync failed; continuing update')
  }
  if (!locked) syncPlaywrightMcp()
  syncReplyConventions()
}

const GITHUB_REPO = 'lefebma/ai-assistant-starter'
const GITHUB_RAW = `https://raw.githubusercontent.com/${GITHUB_REPO}`
const GITHUB_RAW_BASE = `${GITHUB_RAW}/main`
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/

/**
 * Seams for the release checks. On the locked layout (card #308) root installs
 * the latest GitHub release, so the version and notes offered come from that
 * release's tag; everywhere else they come from main, as before.
 */
export interface ReleaseSourceDeps {
  locked?: boolean
  fetch?: typeof fetch
}

/**
 * The latest release's tag (checked to be a plain vX.Y.Z before it goes in a URL)
 * and when GitHub published it, as epoch ms (null when absent or unparsable).
 */
export async function latestReleaseInfo(f: typeof fetch = fetch): Promise<{ tag: string; publishedAt: number | null }> {
  const resp = await f(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
    headers: githubHeaders({ Accept: 'application/vnd.github+json' }),
  })
  if (!resp.ok) throw new Error(`GitHub returned ${resp.status}`)
  const body = (await resp.json()) as { tag_name?: unknown; published_at?: unknown }
  const tag = body.tag_name
  if (typeof tag !== 'string' || !RELEASE_TAG.test(tag)) throw new Error('the latest release has no plain version tag')
  const parsed = typeof body.published_at === 'string' ? Date.parse(body.published_at) : NaN
  return { tag, publishedAt: Number.isFinite(parsed) ? parsed : null }
}

/** The latest release's tag, checked to be a plain vX.Y.Z before it goes in a URL. */
async function latestReleaseTag(f: typeof fetch): Promise<string> {
  return (await latestReleaseInfo(f)).tag
}
const GITHUB_TARBALL_URL = `https://github.com/${GITHUB_REPO}/archive/refs/heads/main.tar.gz`

const PLAIN_VERSION = /^\d+\.\d+\.\d+$/

/**
 * The source archive of one release tag. Used by overnight auto-install, which
 * must put exactly the approved release live: main often carries merged,
 * unreleased work under the old VERSION. Throws on anything but a plain X.Y.Z.
 */
export function sourceArchiveUrl(version: string): string {
  const v = version.replace(/^v/, '')
  if (!PLAIN_VERSION.test(v) || !RELEASE_TAG.test(`v${v}`)) throw new Error(`not a release version: ${version}`)
  return `https://github.com/${GITHUB_REPO}/archive/refs/tags/v${v}.tar.gz`
}

/** The one directory an archive unpacked to (GitHub names it after the repo and ref). */
export function findExtractedRoot(tempDir: string): string {
  const dirs = readdirSync(tempDir, { withFileTypes: true }).filter((e) => e.isDirectory())
  if (dirs.length !== 1) throw new Error('Extracted directory not found')
  return join(tempDir, dirs[0]!.name)
}

/** Throws unless the unpacked tree's VERSION is exactly the approved one. */
export function checkExtractedVersion(dir: string, version: string): void {
  let got = ''
  try {
    got = readFileSync(join(dir, 'VERSION'), 'utf-8').trim()
  } catch {
    got = '(none)'
  }
  const want = version.replace(/^v/, '')
  if (got !== want) throw new Error(`the downloaded release says ${got}, not ${want}`)
}

/** Auth headers, only when GITHUB_TOKEN is set (a private fork). The public repo needs none. */
function githubHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = process.env.GITHUB_TOKEN
  if (!token) return extra
  return { Authorization: `Bearer ${token}`, ...extra }
}

import { extractChangelogSection } from './update/changelog.js'

// Files a source update replaces live in src/update/plan.ts (SOURCE_ENGINE_PATHS)
// next to the bundle list, where the tests can see both.
const ENGINE_PATHS = SOURCE_ENGINE_PATHS

export interface UpdateStatus {
  currentVersion: string
  latestVersion: string | null
  updateAvailable: boolean
  checkedAt: number // epoch ms
  error?: string
}

export interface UpdateResult {
  success: boolean
  fromVersion: string
  toVersion: string
  message: string
}

// ── Version helpers ──

export function getCurrentVersion(): string {
  try {
    return readFileSync(resolve(PROJECT_ROOT, 'VERSION'), 'utf-8').trim()
  } catch {
    return '0.0.0'
  }
}

/**
 * The version whose code is actually executing.
 *
 * getCurrentVersion() reads the VERSION file, and an applied update rewrites
 * that file while the old process keeps running: /update says so ("Restart the
 * service to activate"), but every later /version then reports the new number
 * from a process still running the old code. On havn-test that gap read as
 * "v1.19.0" for two days while 1.18.0 was serving, and the version report was
 * the thing that made a missing skill look like a broken skill.
 *
 * Captured at module load, which is process start: nothing can rewrite VERSION
 * before this line runs.
 */
const BOOT_VERSION = getCurrentVersion()

export function getBootVersion(): string {
  return BOOT_VERSION
}

/** An update is on disk but not yet running. readVersion is injected in tests. */
export function restartPending(readVersion: () => string = getCurrentVersion): boolean {
  return readVersion() !== BOOT_VERSION
}

function parseVersion(v: string): [number, number, number] {
  const parts = v.split('.').map(Number)
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
}

function isNewer(remote: string, local: string): boolean {
  const [rMaj, rMin, rPatch] = parseVersion(remote)
  const [lMaj, lMin, lPatch] = parseVersion(local)
  if (rMaj !== lMaj) return rMaj > lMaj
  if (rMin !== lMin) return rMin > lMin
  return rPatch > lPatch
}

// ── Cache ──
// Store last check result so morning briefings don't hit GitHub every time
const STATUS_FILE = resolve(PROJECT_ROOT, 'store', 'update-status.json')

function loadCachedStatus(): UpdateStatus | null {
  try {
    return JSON.parse(readFileSync(STATUS_FILE, 'utf-8'))
  } catch {
    return null
  }
}

function saveCachedStatus(status: UpdateStatus): void {
  try {
    mkdirSync(dirname(STATUS_FILE), { recursive: true })
    writeFileSync(STATUS_FILE, JSON.stringify(status, null, 2))
  } catch (err) {
    logger.error({ err }, 'Failed to save update status cache')
  }
}

// ── Check for updates ──

export async function checkForUpdate(
  useCache = false,
  deps: ReleaseSourceDeps & { save?: (s: UpdateStatus) => void } = {},
): Promise<UpdateStatus> {
  const currentVersion = getCurrentVersion()
  const f = deps.fetch ?? fetch
  const save = deps.save ?? saveCachedStatus

  // Return cached result if fresh (< 4 hours) and caller allows it
  if (useCache) {
    const cached = loadCachedStatus()
    if (cached && Date.now() - cached.checkedAt < 4 * 60 * 60 * 1000) {
      return { ...cached, currentVersion }
    }
  }

  try {
    // Locked: what root will install, the latest release, never main.
    const base = (deps.locked ?? onLockedLayout()) ? `${GITHUB_RAW}/${await latestReleaseTag(f)}` : GITHUB_RAW_BASE
    const resp = await f(`${base}/VERSION`, {
      headers: githubHeaders(),
    })
    if (!resp.ok) {
      throw new Error(`GitHub returned ${resp.status}`)
    }
    const latestVersion = (await resp.text()).trim()

    const status: UpdateStatus = {
      currentVersion,
      latestVersion,
      updateAvailable: isNewer(latestVersion, currentVersion),
      checkedAt: Date.now(),
    }
    save(status)
    return status
  } catch (err) {
    const status: UpdateStatus = {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      checkedAt: Date.now(),
      error: err instanceof Error ? err.message : String(err),
    }
    save(status)
    return status
  }
}

// ── Install inspection ──

function currentEnvironment(): InstallEnvironment {
  return {
    hasCompiledApp: existsSync(resolve(PROJECT_ROOT, 'dist', 'src', 'index.js')),
    hasDependencies: existsSync(resolve(PROJECT_ROOT, 'node_modules')),
    hasBuildToolchain: existsSync(resolve(PROJECT_ROOT, 'node_modules', 'typescript')),
  }
}

/** Release asset for this platform, or null when none has been published. */
async function resolveBundleAsset(version: string): Promise<string | null> {
  try {
    const resp = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/tags/v${version}`, {
      headers: githubHeaders({ Accept: 'application/vnd.github+json' }),
    })
    if (!resp.ok) return null
    const release = (await resp.json()) as { assets?: { name: string; browser_download_url: string }[] }
    return pickReleaseAsset(release.assets ?? [], bundleAssetName(version, process.platform, process.arch))
  } catch (err) {
    logger.warn({ err }, 'Could not look up release assets')
    return null
  }
}

// ── Transport ──

async function download(url: string, dest: string): Promise<void> {
  const resp = await fetch(url, {
    redirect: 'follow',
    headers: githubHeaders({ Accept: 'application/octet-stream' }),
  })
  if (!resp.ok) throw new Error(`Download failed (${resp.status}) for ${url}`)
  writeFileSync(dest, Buffer.from(await resp.arrayBuffer()))
}

function extractTarGz(archive: string, into: string): void {
  execFileSync('tar', ['-xzf', archive, '-C', into], { timeout: 120_000 })
}

/**
 * Which stage of the swap an update died in. Rollback needs to know: after a
 * failed apply the target paths hold disposable new payload; after a failed
 * stash they hold the remains of the old install (src/update/swap.ts).
 */
type SwapPhase = 'fetch' | 'stash' | 'apply'

// ── Apply update ──

/**
 * Without options: the manual /update apply path, unchanged. With `version`
 * (overnight auto-install only): exactly that release and nothing else. The
 * source install takes the tag's archive, the bundle install that tag's
 * asset, and either fails with nothing swapped when the unpacked VERSION is
 * not the approved one.
 */
export interface PinnedUpdateOptions {
  version?: string
  /** Tests only: where the download is unpacked (default store/update-temp). */
  workDir?: string
  /** Tests only: the install kind, instead of detecting it from the tree. */
  kind?: InstallKind
}

export async function applyUpdate(opts: PinnedUpdateOptions = {}): Promise<UpdateResult> {
  if (opts.version !== undefined) return applyPinnedUpdate(opts.version, opts)
  const currentVersion = getCurrentVersion()
  const status = await checkForUpdate(false)
  const kind = detectInstallKind(currentEnvironment())

  const assetUrl =
    kind === 'bundle' && status.updateAvailable && status.latestVersion
      ? await resolveBundleAsset(status.latestVersion)
      : null

  const plan = planUpdate({
    kind,
    currentVersion,
    latestVersion: status.latestVersion,
    updateAvailable: status.updateAvailable,
    assetUrl,
    error: status.error,
  })

  if (plan.action === 'none') {
    return {
      success: false,
      fromVersion: currentVersion,
      toVersion: status.latestVersion ?? currentVersion,
      message: plan.message,
    }
  }

  const targetVersion = status.latestVersion as string

  return plan.action === 'replace-bundle'
    ? applyBundleUpdate(currentVersion, targetVersion, assetUrl as string)
    : applySourceUpdate(currentVersion, targetVersion)
}

async function applyPinnedUpdate(version: string, opts: PinnedUpdateOptions): Promise<UpdateResult> {
  const currentVersion = getCurrentVersion()
  const target = version.replace(/^v/, '')
  const fail = (message: string): UpdateResult => ({ success: false, fromVersion: currentVersion, toVersion: target, message })
  let url: string
  try {
    url = sourceArchiveUrl(target)
  } catch (err) {
    return fail(`Update refused: ${err instanceof Error ? err.message : String(err)}.`)
  }
  if (target === currentVersion) return fail(`Already on ${currentVersion}.`)
  if ((opts.kind ?? detectInstallKind(currentEnvironment())) === 'bundle') {
    // resolveBundleAsset looks the release up by its tag, so the asset is pinned too.
    const assetUrl = await resolveBundleAsset(target)
    if (!assetUrl) return fail(`No installer package is published for ${target} on this platform. Nothing was changed.`)
    return applyBundleUpdate(currentVersion, target, assetUrl, true, opts.workDir)
  }
  return applySourceUpdate(currentVersion, target, url, opts.workDir)
}

/**
 * Bundle path: fetch the published payload and swap it in. No npm, no tsc, no
 * compile step — the payload is already built against the pinned runtime.
 */
async function applyBundleUpdate(
  currentVersion: string,
  targetVersion: string,
  assetUrl: string,
  /** Auto-install: refuse a payload whose VERSION is not targetVersion. */
  pinned = false,
  workDir?: string,
): Promise<UpdateResult> {
  const backupDir = resolve(PROJECT_ROOT, 'store', `backup-v${currentVersion}-${Date.now()}`)
  const tempDir = workDir ?? resolve(PROJECT_ROOT, 'store', 'update-temp')
  let phase: SwapPhase = 'fetch'

  try {
    logger.info({ targetVersion, assetUrl }, 'Downloading release payload')
    rmSync(tempDir, { recursive: true, force: true })
    mkdirSync(tempDir, { recursive: true })

    const archivePath = resolve(tempDir, 'payload.tar.gz')
    await download(assetUrl, archivePath)
    extractTarGz(archivePath, tempDir)

    // build-installer archives the staging root, so the app payload lands in app/.
    const payloadDir = resolve(tempDir, 'app')
    if (!existsSync(payloadDir)) {
      throw new Error('Release payload has no app/ directory')
    }
    if (pinned) checkExtractedVersion(payloadDir, targetVersion)

    // Rename, never delete: this process still has native addons mapped from
    // node_modules, and Windows refuses to unlink those (issue #27).
    logger.info({ backupDir }, 'Moving current payload aside')
    phase = 'stash'
    moveAside(PROJECT_ROOT, backupDir, BUNDLE_PAYLOAD_PATHS)

    logger.info('Moving release payload into place')
    phase = 'apply'
    moveInto(payloadDir, PROJECT_ROOT, BUNDLE_PAYLOAD_PATHS)

    try {
      const syncResult = syncAlwaysOnSkills()
      if (syncResult.installed.length > 0) {
        logger.info({ installed: syncResult.installed }, 'Installed new always-on skills')
      }
    } catch (syncErr) {
      logger.warn({ syncErr }, 'Always-on skill sync failed; continuing update')
    }

    syncPlaywrightMcp()
    syncReplyConventions()

    rmSync(tempDir, { recursive: true, force: true })
    saveCachedStatus({
      currentVersion: targetVersion,
      latestVersion: targetVersion,
      updateAvailable: false,
      checkedAt: Date.now(),
    })

    // Only now, with the swap done and the new version recorded. Pruning any
    // earlier could delete the directory a rollback is about to read from.
    pruneBackups(resolve(PROJECT_ROOT, 'store'))

    logger.info({ from: currentVersion, to: targetVersion }, 'Bundle update applied')
    return {
      success: true,
      fromVersion: currentVersion,
      toVersion: targetVersion,
      message: `Updated from ${currentVersion} to ${targetVersion}. Restart to activate.`,
    }
  } catch (err) {
    logger.error({ err, phase }, 'Bundle update failed, rolling back')
    try {
      if (phase !== 'fetch' && existsSync(backupDir)) {
        restoreBackup(PROJECT_ROOT, backupDir, BUNDLE_PAYLOAD_PATHS, { clearTargets: phase === 'apply' })
      }
    } catch (rollbackErr) {
      logger.error({ rollbackErr }, 'Rollback also failed')
    }
    try { rmSync(tempDir, { recursive: true, force: true }) } catch {}

    return {
      success: false,
      fromVersion: currentVersion,
      toVersion: targetVersion,
      message: `Update failed: ${err instanceof Error ? err.message : String(err)}. Rolled back to ${currentVersion}.`,
    }
  }
}

/** Source path: fetch the repo, replace engine files, reinstall and rebuild. */
async function applySourceUpdate(
  currentVersion: string,
  targetVersion: string,
  /** Auto-install: this release tag's archive, checked to hold targetVersion. Absent: main, as before. */
  pinnedUrl?: string,
  workDir?: string,
): Promise<UpdateResult> {
  const backupDir = resolve(PROJECT_ROOT, 'store', `backup-v${currentVersion}-${Date.now()}`)
  const tempDir = workDir ?? resolve(PROJECT_ROOT, 'store', 'update-temp')
  let phase: SwapPhase = 'fetch'

  try {
    // 2. Download and extract the source tarball
    logger.info({ targetVersion }, 'Downloading update')
    rmSync(tempDir, { recursive: true, force: true })
    mkdirSync(tempDir, { recursive: true })

    const archivePath = resolve(tempDir, 'update.tar.gz')
    await download(pinnedUrl ?? GITHUB_TARBALL_URL, archivePath)
    extractTarGz(archivePath, tempDir)

    // A tag archive unpacks to ai-assistant-starter-<version>; main to ai-assistant-starter-main.
    const extractedDir = pinnedUrl ? findExtractedRoot(tempDir) : resolve(tempDir, 'ai-assistant-starter-main')

    if (!existsSync(extractedDir)) {
      throw new Error('Extracted directory not found')
    }
    // Still in the fetch phase: a mismatch fails with nothing moved.
    if (pinnedUrl) checkExtractedVersion(extractedDir, targetVersion)

    // 4. Move current engine files aside (same rename-based swap as the
    // bundle path; engine files are not memory-mapped, but one mechanism
    // beats two)
    logger.info({ backupDir }, 'Moving current engine files aside')
    phase = 'stash'
    moveAside(PROJECT_ROOT, backupDir, ENGINE_PATHS)

    // 5. Move engine files in from the update (skip preserved paths)
    logger.info('Applying update files')
    phase = 'apply'
    moveInto(extractedDir, PROJECT_ROOT, ENGINE_PATHS)
    // docs/ is engine, but a box may keep its own files there: keep them
    carryOver(backupDir, PROJECT_ROOT, 'docs')

    // 6. Copy any new top-level files that aren't preserved
    // (e.g., new config files, README updates)
    const topLevelExtras = ['README.md', '.gitignore']
    for (const f of topLevelExtras) {
      const src = resolve(extractedDir, f)
      if (existsSync(src)) {
        cpSync(src, resolve(PROJECT_ROOT, f))
      }
    }

    // 6b/6c. New always-on skills, browser tools, CLAUDE.md conventions.
    runPostUpdateSync()

    // 7. Reinstall against the lockfile that came with the update. Dev
    //    dependencies included: the build step needs tsc.
    logger.info('Installing dependencies')
    execFileSync('npm', SOURCE_INSTALL_ARGS, {
      cwd: PROJECT_ROOT,
      timeout: 120_000,
      stdio: 'pipe',
    })

    // 8. Rebuild TypeScript
    logger.info('Rebuilding TypeScript')
    execFileSync('npm', ['run', 'build'], {
      cwd: PROJECT_ROOT,
      timeout: 60_000,
      stdio: 'pipe',
    })

    // 9. Cleanup temp
    rmSync(tempDir, { recursive: true, force: true })

    // 10. Clear cached status
    const newStatus: UpdateStatus = {
      currentVersion: targetVersion,
      latestVersion: targetVersion,
      updateAvailable: false,
      checkedAt: Date.now(),
    }
    saveCachedStatus(newStatus)

    // Same rule as the bundle path: after the swap succeeded, never in the
    // rollback, and never before the backup has stopped being needed.
    pruneBackups(resolve(PROJECT_ROOT, 'store'))

    logger.info({ from: currentVersion, to: targetVersion }, 'Update applied successfully')

    return {
      success: true,
      fromVersion: currentVersion,
      toVersion: targetVersion,
      message: `Updated from ${currentVersion} to ${targetVersion}. Restart the service to activate.`,
    }
  } catch (err) {
    // Attempt rollback
    logger.error({ err, phase }, 'Update failed, attempting rollback')
    try {
      if (phase !== 'fetch' && existsSync(backupDir)) {
        restoreBackup(PROJECT_ROOT, backupDir, ENGINE_PATHS, { clearTargets: phase === 'apply' })
        // Rebuild after rollback
        execFileSync('npm', SOURCE_INSTALL_ARGS, { cwd: PROJECT_ROOT, timeout: 120_000, stdio: 'pipe' })
        execFileSync('npm', ['run', 'build'], { cwd: PROJECT_ROOT, timeout: 60_000, stdio: 'pipe' })
      }
    } catch (rollbackErr) {
      logger.error({ rollbackErr }, 'Rollback also failed')
    }

    // Cleanup temp
    try { rmSync(tempDir, { recursive: true, force: true }) } catch {}

    return {
      success: false,
      fromVersion: currentVersion,
      toVersion: targetVersion,
      message: `Update failed: ${err instanceof Error ? err.message : String(err)}. Rolled back to ${currentVersion}.`,
    }
  }
}

// ── Changelog ──

/**
 * Release notes for the version being offered. CHANGELOG.md on main (on the
 * locked layout, at the release tag) first
 * (the entry for exactly that version, never the Unreleased heading), then
 * the GitHub release body for the tag. Null when neither has anything, which
 * the caller must treat as "no notes", not as a blank to fill.
 */
/**
 * The whole CHANGELOG.md at a release's tag, for the manual-update gate, which
 * reads every release in the span from it. Null on any failure: no release-body
 * fallback here, since a body is not where the marker is kept.
 */
export async function getChangelogText(version: string, deps: Pick<ReleaseSourceDeps, 'fetch'> = {}): Promise<string | null> {
  const f = deps.fetch ?? fetch
  const v = version.replace(/^v/, '')
  if (!RELEASE_TAG.test(`v${v}`)) return null
  try {
    const resp = await f(`${GITHUB_RAW}/v${v}/CHANGELOG.md`, { headers: githubHeaders() })
    return resp.ok ? await resp.text() : null
  } catch {
    return null
  }
}

export async function getChangelog(version: string, deps: ReleaseSourceDeps = {}): Promise<string | null> {
  const f = deps.fetch ?? fetch
  const v = version.replace(/^v/, '')
  // Locked: the notes of the release root installs, from its tag.
  const base = (deps.locked ?? onLockedLayout()) && RELEASE_TAG.test(`v${v}`) ? `${GITHUB_RAW}/v${v}` : GITHUB_RAW_BASE
  try {
    const resp = await f(`${base}/CHANGELOG.md`, {
      headers: githubHeaders(),
    })
    if (resp.ok) {
      const section = extractChangelogSection(await resp.text(), version)
      if (section) return section
    }
  } catch {
    // fall through to the release body
  }
  try {
    const resp = await f(`https://api.github.com/repos/${GITHUB_REPO}/releases/tags/v${v}`, {
      headers: githubHeaders({ Accept: 'application/vnd.github+json' }),
    })
    if (!resp.ok) return null
    const release = (await resp.json()) as { body?: string }
    const body = release.body?.trim()
    return body ? body : null
  } catch {
    return null
  }
}

// ── Morning briefing helper ──

export async function getUpdateBriefing(): Promise<string | null> {
  const status = await checkForUpdate(true) // use cache
  if (status.updateAvailable && status.latestVersion) {
    return `Update available: v${status.currentVersion} -> v${status.latestVersion}. Run /update to install.`
  }
  return null
}

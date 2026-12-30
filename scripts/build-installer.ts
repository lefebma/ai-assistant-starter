/**
 * Build a self-contained install bundle for the CURRENT platform (per-OS
 * artifacts come from the CI matrix, each runner building its own).
 *
 * Bundle layout (tar.gz):
 *   install.mjs          zero-dep installer (run with any Node >= 18)
 *   app/                 dist/ + templates/ + docs/ + production node_modules
 *   runtime/             pinned Node runtime (omitted with --no-runtime)
 *   app/tools/winsw/     pinned winsw (Windows builds only)
 *
 * Usage (run compiled): node dist/scripts/build-installer.js [--no-runtime] [--out <dir>]
 *   --no-runtime: skip the Node/winsw downloads (CI smoke uses system node)
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync, readFileSync, renameSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { PROJECT_ROOT } from '../src/env.js'
import {
  NODE_BUNDLE_VERSION,
  WINSW,
  downloadVerified,
  fetchNodeShasums,
  nodeDistName,
  parseShasums,
} from '../src/installer/node-dist.js'
import { setupLauncherFiles, installLauncherFiles, resolveAppName, APP_NAME_FILE } from '../src/service/launcher.js'
import { readEnvFile } from '../src/env.js'

const NO_RUNTIME = process.argv.includes('--no-runtime')
const outIdx = process.argv.indexOf('--out')
const OUT = resolve(PROJECT_ROOT, outIdx !== -1 ? process.argv[outIdx + 1] : 'dist-installer')

// Keep in lockstep with BUNDLE_PAYLOAD_PATHS in src/update/plan.ts: a path the
// updater swaps but the installer never stages is a path no bundle can deliver.
const APP_FILES = ['dist', 'templates', 'public', 'docs', 'package.json', 'package-lock.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'VERSION', '.env.example']

async function main(): Promise<void> {
  if (!existsSync(resolve(PROJECT_ROOT, 'dist', 'src', 'index.js'))) {
    console.error('dist/ missing - run npm run build first')
    process.exit(1)
  }

  const staging = join(OUT, 'staging')
  rmSync(staging, { recursive: true, force: true })
  const app = join(staging, 'app')
  mkdirSync(app, { recursive: true })

  console.log('staging app payload...')
  for (const f of APP_FILES) {
    const src = resolve(PROJECT_ROOT, f)
    if (existsSync(src)) cpSync(src, join(app, f), { recursive: true })
  }

  // Setup launcher, written into the app payload so it lands at the root of
  // the installed folder. Without it a signed .pkg leaves the customer with an
  // installed assistant and no way to configure it that does not start with
  // opening a terminal.
  // APP_NAME falls back to .env before the built-in default. CI sets the
  // environment variable; a local build previously had nothing, so the same
  // commit produced "Setup Havn.command" in CI and "Setup AI Assistant.command"
  // on the maintainer's machine, discoverable only by listing the staging
  // directory. Putting APP_NAME in .env makes the two agree without branding
  // this starter, which is generic and public.
  const appName = resolveAppName(process.env.APP_NAME, readEnvFile(['APP_NAME'])['APP_NAME'])
  console.log(`product name: ${appName}`)
  for (const f of setupLauncherFiles(process.platform, { appName })) {
    // The macOS launcher is an .app, so its files sit in nested folders.
    mkdirSync(dirname(join(app, f.path)), { recursive: true })
    writeFileSync(join(app, f.path), crlfForCmd(f.path, f.content), f.executable ? { mode: 0o755 } : undefined)
  }
  // Stamp the name so the restart launcher, which is generated at install time
  // rather than build time, agrees with the setup launcher generated here.
  writeFileSync(join(app, APP_NAME_FILE), `${appName}\n`)

  console.log('installing production dependencies (npm ci --omit=dev)...')
  execFileSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], {
    cwd: app,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })

  if (!NO_RUNTIME) {
    const version = NODE_BUNDLE_VERSION
    const distName = nodeDistName(process.platform, process.arch, version)
    console.log(`downloading pinned runtime ${distName} (verified against SHASUMS256.txt)...`)
    const shasums = await fetchNodeShasums(version)
    const archive = await downloadVerified(`https://nodejs.org/dist/v${version}/${distName}`, parseShasums(shasums, distName))
    const tmpArchive = join(tmpdir(), distName)
    writeFileSync(tmpArchive, archive)
    execFileSync('tar', ['-xf', tmpArchive, '-C', staging])
    rmSync(tmpArchive, { force: true })
    const extracted = readdirSync(staging).find((d) => d.startsWith(`node-v${version}-`))
    if (!extracted) throw new Error('extracted node runtime directory not found')
    renameSync(join(staging, extracted), join(staging, 'runtime'))
    console.log('runtime bundled')

    if (process.platform === 'win32') {
      console.log(`downloading winsw v${WINSW.version} (pinned sha256)...`)
      const winsw = await downloadVerified(WINSW.url, WINSW.sha256)
      const winswDir = join(app, 'tools', 'winsw')
      mkdirSync(winswDir, { recursive: true })
      writeFileSync(join(winswDir, 'ai-assistant-service.exe'), winsw)
      console.log('winsw bundled')
    }
  } else {
    console.log('--no-runtime: skipping Node/winsw downloads')
  }

  cpSync(resolve(PROJECT_ROOT, 'scripts', 'install-payload.mjs'), join(staging, 'install.mjs'))
  // Windows: "Install <App>.cmd" at the bundle root, beside install.mjs and
  // runtime\, so the owner double-clicks instead of typing a command (#123).
  for (const f of installLauncherFiles(process.platform, { appName })) {
    writeFileSync(join(staging, f.path), crlfForCmd(f.path, f.content))
  }

  const version = readFileSync(resolve(PROJECT_ROOT, 'VERSION'), 'utf-8').trim()
  // The tarball name is what the updater looks for (bundleAssetName), so it
  // stays as it is on every platform.
  const artifact = join(OUT, `ai-assistant-v${version}-${process.platform}-${process.arch}.tar.gz`)
  console.log('archiving...')
  execFileSync('tar', ['-czf', artifact, '-C', staging, '.'])
  console.log(`\nbundle: ${artifact}`)

  if (process.platform === 'win32' && !NO_RUNTIME) {
    // Explorer's Extract All still stops at 260 characters. The longest payload
    // path is about 140 today; past this a long user name or a "(1)" folder
    // from a second download could break the extract, so the build stops here.
    const longest = longestPath(staging)
    if (longest.length > 170) throw new Error(`payload path too long for Explorer (${longest.length} chars): ${longest}`)

    // The download a person is handed. Explorer opens a .zip on every Windows
    // version; it opens .tar.gz only on recent Windows 11. Windows' own tar
    // (bsdtar) writes zip with -a; Git's GNU tar may be first on PATH and
    // cannot, so it is named by path. Top-level names, not ".", so no entry
    // starts with "./".
    const tarExe = 'C:\\Windows\\System32\\tar.exe'
    const zip = join(OUT, `${appSlug(appName)}-v${version}-windows-${process.arch}.zip`)
    execFileSync(tarExe, ['-a', '-c', '-f', zip, '-C', staging, ...readdirSync(staging)])
    console.log(`zip:    ${zip}`)
  }
  console.log(`staging kept at ${staging} (used by the CI smoke test)`)
}

// cmd reads batch files line by line; CRLF is what it expects, and LF only
// works until a label or goto appears.
function crlfForCmd(path: string, content: string): string {
  return path.endsWith('.cmd') ? content.replace(/\r?\n/g, '\r\n') : content
}

function longestPath(root: string, rel = ''): string {
  let longest = rel
  for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}\\${e.name}` : e.name
    const l = e.isDirectory() ? longestPath(root, p) : p
    if (l.length > longest.length) longest = l
  }
  return longest
}

function appSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'assistant'
}

main().catch((err) => {
  console.error(String(err))
  process.exit(1)
})

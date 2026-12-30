#!/usr/bin/env node
// Installer entry point shipped at the root of the install bundle.
// Zero dependencies; runs with the bundled runtime or any Node >= 18.
//
//   node install.mjs [--dir <target>] [--run-setup | --open-setup]
//
// Copies the app payload (and bundled runtime, when present) into the
// target directory, then prints — or with --run-setup, launches — the
// setup wizard using the bundled runtime.
//
// --open-setup is what "Install <App>.cmd" passes on Windows (card #123): it
// runs the double-click setup launcher the payload carries, which opens the
// web setup in the browser. A folder that already holds an install is left
// as it is (the assistant updates itself, and its running files cannot be
// copied over), and setup is opened there instead.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const dirIdx = process.argv.indexOf('--dir')
const target = resolve(dirIdx !== -1 ? process.argv[dirIdx + 1] : join(homedir(), 'ai-assistant'))

const OPEN_SETUP = process.argv.includes('--open-setup')
// Written as the very last step of a copy. A copy is several hundred MB and
// thousands of files, and a person may close the window partway: without the
// marker a re-run would see VERSION and dist, skip copying, and leave a
// broken install for good. An install from before the marker counts when it
// is complete and set up (it has its runtime and a .env).
const MARKER = '.install-complete'
const bundledNode =
  process.platform === 'win32' ? join(target, 'runtime', 'node.exe') : join(target, 'runtime', 'bin', 'node')
const bundleHasRuntime = existsSync(join(here, 'runtime'))
// The marker is only trusted while the pieces setup needs are still there, so
// an extract that skipped a file, or a runtime removed later, gets repaired by
// running Install again instead of failing the same way for good.
function installUsable() {
  return (
    existsSync(join(target, 'VERSION')) &&
    existsSync(join(target, 'dist', 'scripts', 'setup-web.js')) &&
    (!bundleHasRuntime || existsSync(bundledNode)) &&
    (process.platform !== 'win32' || findSetupLauncher(target) !== null)
  )
}
const alreadyInstalled =
  installUsable() && (existsSync(join(target, MARKER)) || existsSync(join(target, '.env')))

let nodeBin = process.execPath // fallback: whatever ran this script

function plainCopyError(err) {
  const code = err && err.code
  if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') return 'a file there is in use or locked'
  if (code === 'ENOSPC') return 'there is not enough free disk space'
  if (code === 'EEXIST' || code === 'ENOTDIR') return 'something that is not a folder already has that name'
  return code || String(err)
}

if (OPEN_SETUP && alreadyInstalled) {
  console.log(`Already installed in ${target}. Opening setup there.`)
  if (existsSync(bundledNode)) nodeBin = bundledNode
} else {
  console.log(`Installing to ${target} ...`)
  if (OPEN_SETUP) console.log('This takes a few minutes. Keep this window open until it finishes.')
  try {
    mkdirSync(target, { recursive: true })
    rmSync(join(target, MARKER), { force: true })
    cpSync(join(here, 'app'), target, { recursive: true })
    if (bundleHasRuntime) {
      cpSync(join(here, 'runtime'), join(target, 'runtime'), { recursive: true })
      nodeBin = bundledNode
      console.log('Bundled Node runtime installed (your system Node is not used).')
    }
    if (installUsable()) writeFileSync(join(target, MARKER), `${new Date().toISOString()}\n`)
  } catch (err) {
    console.error(`\nCould not copy the files into ${target}: ${plainCopyError(err)}.`)
    console.error('If the assistant is already installed there and running, it updates itself; there is no need to install it again.')
    process.exit(1)
  }
  // Extract All marks every file as downloaded and the copy keeps the mark, so
  // each later double-click of a launcher here would raise Windows' "run a
  // file from the internet?" warning. The files were checked when the
  // download itself was opened; clear the mark only on the setup launcher this
  // bundle delivered, never on anything else already in the folder.
  if (process.platform === 'win32') {
    for (const f of readdirSync(join(here, 'app'))) {
      if (/^Setup .+\.cmd$/.test(f)) {
        try {
          unlinkSync(join(target, `${f}:Zone.Identifier`))
        } catch {
          // not marked, or the file system has no alternate streams
        }
      }
    }
  }
}

// Find the setup launcher the build already wrote into the payload rather than
// reconstructing its name here. The build owns the product name and the
// per-platform extension; matching what is actually on disk cannot drift from
// it. Falls back to the raw commands if the payload predates the launcher.
function findSetupLauncher(dir) {
  try {
    return (
      readdirSync(dir).find((f) => /^Setup .+\.(app|cmd|command)$/.test(f) || /^setup-.+\.sh$/.test(f)) ?? null
    )
  } catch {
    return null
  }
}

const launcher = findSetupLauncher(target)

// Windows double-click path: hand over to "Setup <App>.cmd" in this same
// console, which opens the browser and reports a busy port or an install that
// is already set up, each with its own message and pause. Exit 2 tells
// "Install <App>.cmd" that setup has already said what happened, so it adds
// nothing; 1 stays "could not install".
if (OPEN_SETUP && launcher && process.platform === 'win32' && launcher.endsWith('.cmd')) {
  // cmd /s /c strips the outer pair of quotes and runs the rest as written,
  // so a profile path with spaces, parentheses or & survives. Named by path:
  // Windows looks in the current folder (the install folder) before PATH.
  const cmdExe = existsSync('C:\\Windows\\System32\\cmd.exe') ? 'C:\\Windows\\System32\\cmd.exe' : 'cmd.exe'
  const r = spawnSync(cmdExe, ['/d', '/s', '/c', `""${join(target, launcher)}""`], {
    cwd: target,
    stdio: 'inherit',
    windowsVerbatimArguments: true,
  })
  if (r.error || r.status === null) {
    console.error(`\nInstalled, but setup could not be opened: ${r.error ? r.error.message : 'it was stopped'}.`)
    console.error(`Open ${target} and double-click ${launcher} to continue.`)
    process.exit(1)
  }
  // Setup's own codes: 0 the page is open; 3 already set up; 4 port busy;
  // 1 could not start. Each non-zero one already showed its message.
  process.exit(r.status === 0 ? 0 : 2)
}

if (OPEN_SETUP && process.platform === 'win32' && !launcher) {
  // Not reachable with a bundle built from this code. Say so plainly rather
  // than let the Install window claim setup is open.
  console.error(`\nInstalled, but no setup launcher was found in ${target}.`)
  process.exit(1)
}

if (launcher) {
  // The whole point of the bundle is that the owner never needs a terminal.
  // Printing three commands and staying silent about the double-click file
  // sitting in the folder we just created sends a non-technical user looking
  // for a shell they were promised they would not need.
  console.log(`
Installed to ${target}

  Next step: open that folder and double-click

      ${launcher}

${/\.(app|cmd)$/.test(launcher)
  ? `  Setup opens in your web browser and starts the assistant when you finish.`
  : `  That is the whole setup. It will ask a few questions and offer to start
  the assistant in the background.`}

  If you would rather stay in a terminal:
    Set up:            "${nodeBin}" dist/scripts/setup.js
    Set up in browser: "${nodeBin}" dist/scripts/setup-web.js
    Verify:            "${nodeBin}" dist/src/index.js --selftest --live
    Run as a service:  "${nodeBin}" dist/scripts/service.js install
`)
} else {
  console.log(`
Installed. Next steps (run from ${target}):

  1. Set up:            "${nodeBin}" dist/scripts/setup.js
  2. Verify:            "${nodeBin}" dist/src/index.js --selftest --live
  3. Run as a service:  "${nodeBin}" dist/scripts/service.js install
`)
}

if (process.argv.includes('--run-setup')) {
  const result = spawnSync(nodeBin, [join(target, 'dist', 'scripts', 'setup.js')], {
    cwd: target,
    stdio: 'inherit',
  })
  process.exit(result.status ?? 0)
}

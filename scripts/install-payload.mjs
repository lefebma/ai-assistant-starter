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
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const dirIdx = process.argv.indexOf('--dir')
const target = resolve(dirIdx !== -1 ? process.argv[dirIdx + 1] : join(homedir(), 'ai-assistant'))

const OPEN_SETUP = process.argv.includes('--open-setup')
const alreadyInstalled = existsSync(join(target, 'VERSION')) && existsSync(join(target, 'dist'))

let nodeBin = process.execPath // fallback: whatever ran this script
const bundledNode =
  process.platform === 'win32' ? join(target, 'runtime', 'node.exe') : join(target, 'runtime', 'bin', 'node')

if (OPEN_SETUP && alreadyInstalled) {
  console.log(`Already installed in ${target}. Opening setup there.`)
  if (existsSync(bundledNode)) nodeBin = bundledNode
} else {
  console.log(`Installing to ${target} ...`)
  try {
    mkdirSync(target, { recursive: true })
    cpSync(join(here, 'app'), target, { recursive: true })
    if (existsSync(join(here, 'runtime'))) {
      cpSync(join(here, 'runtime'), join(target, 'runtime'), { recursive: true })
      nodeBin = bundledNode
      console.log('Bundled Node runtime installed (your system Node is not used).')
    }
  } catch (err) {
    console.error(`\nCould not copy the files into ${target}: ${err && err.code ? err.code : err}`)
    console.error('If the assistant is already installed there and running, it updates itself; there is no need to install it again.')
    process.exit(1)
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
// is already set up. Its own messages and pauses cover every outcome, so its
// exit code is not ours: only a failure to install is.
if (OPEN_SETUP && launcher && process.platform === 'win32' && launcher.endsWith('.cmd')) {
  // cmd /s /c strips the outer pair of quotes and runs the rest as written,
  // so a profile path with spaces or parentheses survives.
  spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${join(target, launcher)}""`], {
    cwd: target,
    stdio: 'inherit',
    windowsVerbatimArguments: true,
  })
  process.exit(0)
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

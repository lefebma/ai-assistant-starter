/**
 * Preload for every unfenced Node process that runs app code as havn on the
 * locked layout (card #308): havn.service, the web setup unit, the setup link
 * command and post-update. Loaded with `node --import <this file>`, which Node
 * runs to completion before the entry point's own imports load.
 *
 * Node's CommonJS resolver adds $HOME/.node_modules and $HOME/.node_libraries
 * to the lookup path of every bare require (Module._initPaths, run at startup
 * from HOME). HOME is /home/havn, which anything running as havn can write,
 * fenced tools included. One optional require at boot (node-fetch's
 * `require('encoding')`, not installed) would then load and run whatever a
 * tool planted in /home/havn/.node_modules, inside the unfenced bot. HOME has
 * to stay (the app keeps ~/.claude and friends there), so this rebuilds the
 * lookup paths with HOME hidden, and keeps them that way if anything calls
 * _initPaths again. If a path under HOME or /home survives, it throws, so the
 * process refuses to start rather than run with it.
 *
 * No imports but node:module, so nothing outside this file loads first.
 */
import { createRequire } from 'node:module'

interface ModuleInternals {
  _initPaths: () => void
  _resolveLookupPaths: (request: string, parent: unknown) => string[] | null
  globalPaths: string[]
}

const Module = createRequire(import.meta.url)('node:module') as ModuleInternals
const original = Module._initPaths

function underHome(p: string, home: string | undefined): boolean {
  const inside = (dir: string) => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`)
  return inside('/home') || (home !== undefined && home !== '' && home !== '/' && inside(home))
}

function rebuild(): void {
  const home = process.env.HOME
  delete process.env.HOME
  try {
    original.call(Module)
  } finally {
    if (home !== undefined) process.env.HOME = home
  }
  Module.globalPaths = Module.globalPaths.filter((p) => !underHome(p, home))
  // With no parent paths this is Node's own module-path list, the one every
  // bare require ends with. globalPaths above is only a copy of it.
  const live = Module._resolveLookupPaths('x', null) ?? []
  const left = live.filter((p) => underHome(p, home))
  if (left.length) throw new Error(`refusing to start: Node would load code from ${left.join(', ')}`)
}

Module._initPaths = rebuild
rebuild()

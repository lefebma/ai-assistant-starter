/**
 * Render .mcp.json into a staged release: node dist/scripts/render-mcp.js <stageDir> <installRoot>
 *
 * Run by deploy/root/havn-root.mjs as havn-build after the build. The entry
 * points at <installRoot>, where the code will live after the swap, not at
 * the staging folder. Writes nothing outside <stageDir>.
 */
import { writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { renderPlaywrightMcp } from '../src/setup/mcp-config.js'

const [stageDir, installRoot] = process.argv.slice(2)
if (!stageDir || !installRoot || !isAbsolute(stageDir) || !isAbsolute(installRoot)) {
  process.stderr.write('usage: render-mcp.js <stageDir> <installRoot> (both absolute)\n')
  process.exit(2)
}
writeFileSync(join(stageDir, '.mcp.json'), renderPlaywrightMcp(installRoot, process.execPath), { mode: 0o644 })

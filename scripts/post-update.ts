/**
 * After root installs a release on a locked box, it runs this as havn
 * (deploy/root/havn-root.mjs): the same skills and CLAUDE.md steps a source
 * update ends with. .mcp.json is left alone there: it is root-owned and came
 * ready-made in the release (scripts/render-mcp.ts). Each step logs and
 * carries on, so this never fails an update; root's health check decides that.
 */
import { onLockedLayout } from '../src/hosted/layout.js'
import { runPostUpdateSync } from '../src/updater.js'

runPostUpdateSync(onLockedLayout())

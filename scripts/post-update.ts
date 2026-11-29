/**
 * After root installs a release on a locked box, it runs this as havn
 * (deploy/root/havn-root.mjs): the same skills, browser tools and CLAUDE.md
 * steps a source update ends with. Each step logs and carries on, so this
 * never fails an update; root's health check decides that.
 */
import { runPostUpdateSync } from '../src/updater.js'

runPostUpdateSync()

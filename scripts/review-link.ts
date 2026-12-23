/**
 * The App Review sign-in link, for the operator (docs/WEB-UI.md):
 *   node dist/scripts/review-link.js create HOSTNAME [--days N] | status | revoke
 * Behaviour lives in src/review-link-cli.ts.
 */
process.env.LOG_DEST = 'stderr'
const { initDatabase } = await import('../src/db.js')
const { run } = await import('../src/review-link-cli.js')
try {
  initDatabase()
  process.stdout.write(run(process.argv.slice(2)), () => process.exit(0))
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`, () => process.exit(2))
}

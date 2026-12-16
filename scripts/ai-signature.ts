/**
 * ai-signature: run by skills that send mail or Slack posts outside this process.
 *   node dist/scripts/ai-signature.js apply --account you@x.com --to them@y.com < body.txt
 * stdout is the body to send. Behaviour lives in src/ai-signature-cli.ts.
 */
process.env.LOG_DEST = 'stderr'
const { run } = await import('../src/ai-signature-cli.js')
try {
  process.stdout.write(run(process.argv.slice(2)), () => process.exit(0))
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`, () => process.exit(2))
}

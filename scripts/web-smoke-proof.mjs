#!/usr/bin/env node
/**
 * Proof bundle for the web app smoke suite.
 *
 *   node scripts/web-smoke-proof.mjs [--out <dir>] [--runs <n>]
 *
 * Runs tests/web-smoke (real Chromium, local build, stub model, temp data),
 * saves a screenshot per scenario plus the raw JSON results under the output
 * directory (default artifacts/web-smoke/<timestamp>), and writes summary.md,
 * ready to paste as a PR comment. With --runs N the suite runs N times and the
 * summary reports the flake rate. Exit code is 0 only if every run is green.
 *
 * First time on a machine: npx playwright install chromium
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const out = resolve(opt('--out', join(root, 'artifacts', 'web-smoke', stamp)))
const runs = Math.max(1, Number(opt('--runs', '1')) || 1)
mkdirSync(out, { recursive: true })

const vitestBin = join(root, 'node_modules', 'vitest', 'vitest.mjs')
const results = []
for (let n = 1; n <= runs; n++) {
  const dir = join(out, `run-${n}`)
  mkdirSync(dir, { recursive: true })
  const jsonFile = join(dir, 'results.json')
  const started = Date.now()
  const r = spawnSync(
    process.execPath,
    [vitestBin, 'run', '-c', 'vitest.web-smoke.config.ts', '--reporter=json', `--outputFile=${jsonFile}`],
    { cwd: root, env: { ...process.env, SMOKE_ARTIFACTS: dir }, encoding: 'utf8' }
  )
  let tests = []
  if (existsSync(jsonFile)) {
    const j = JSON.parse(readFileSync(jsonFile, 'utf8'))
    tests = j.testResults.flatMap((f) =>
      f.assertionResults.map((a) => ({ name: a.title, status: a.status, ms: Math.round(a.duration ?? 0), msg: (a.failureMessages ?? [])[0] }))
    )
  } else {
    tests = [{ name: '(suite did not start)', status: 'failed', ms: 0, msg: (r.stderr || r.stdout || '').slice(0, 600) }]
  }
  results.push({ n, tests, seconds: Math.round((Date.now() - started) / 100) / 10, shots: readdirSync(dir).filter((f) => f.endsWith('.png')) })
  const failed = tests.filter((t) => t.status !== 'passed').length
  console.log(`run ${n}/${runs}: ${tests.length - failed}/${tests.length} passed in ${results.at(-1).seconds}s`)
}

const names = [...new Set(results.flatMap((r) => r.tests.map((t) => t.name)))]
const perTest = names.map((name) => {
  const rows = results.map((r) => r.tests.find((t) => t.name === name)).filter(Boolean)
  const failed = rows.filter((t) => t.status !== 'passed')
  return { name, failed: failed.length, total: rows.length, firstFailure: failed[0]?.msg?.split('\n')[0] ?? '' }
})
const failedRuns = results.filter((r) => r.tests.some((t) => t.status !== 'passed')).length
const allGreen = failedRuns === 0

const lines = []
lines.push(`### Web app smoke suite: ${allGreen ? 'PASS' : 'FAIL'}`)
lines.push('')
lines.push(`Local build, real Chromium, stub model, temp data dir, random loopback port. ${runs} run${runs > 1 ? 's' : ''}.`)
lines.push('')
if (runs > 1) {
  lines.push(`**Flake rate:** ${failedRuns}/${runs} runs had at least one failure (${((failedRuns / runs) * 100).toFixed(0)}%). Total test executions: ${perTest.reduce((a, t) => a + t.total, 0)}, failed: ${perTest.reduce((a, t) => a + t.failed, 0)}.`)
  lines.push('')
}
lines.push('| Scenario | Result |')
lines.push('|---|---|')
for (const t of perTest) {
  lines.push(`| ${t.name} | ${t.failed === 0 ? `pass (${t.total}/${t.total})` : `**FAIL ${t.failed}/${t.total}** ${t.firstFailure.slice(0, 120)}`} |`)
}
lines.push('')
const shots = results[0]?.shots ?? []
if (shots.length) {
  lines.push(`Screenshots (run 1): ${shots.length}, saved under \`${out}/run-1/\`:`)
  for (const s of shots) lines.push(`- ${s}`)
}
lines.push('')
lines.push('Not stubbed or not covered: see docs/web-smoke.md.')
writeFileSync(join(out, 'summary.md'), lines.join('\n') + '\n')
console.log(`\nsummary: ${join(out, 'summary.md')}`)
process.exit(allGreen ? 0 : 1)

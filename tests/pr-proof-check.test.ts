import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkPrProof, REQUIRED_ITEMS } from '../scripts/pr-proof.mjs'

const TEMPLATE = readFileSync(resolve(__dirname, '../.github/pull_request_template.md'), 'utf-8')

/** The template with the given lines ticked. */
function filled(opts: { door?: 'two' | 'one' | 'both' | 'none'; which?: string; tickAll?: boolean } = {}): string {
  const door = opts.door ?? 'two'
  let body = TEMPLATE
  if (door === 'two' || door === 'both') body = body.replace('- [ ] Two-way door', '- [x] Two-way door')
  if (door === 'one' || door === 'both') body = body.replace('- [ ] One-way door', '- [x] One-way door')
  if (opts.which !== undefined) body = body.replace(/Which one:\s*$/m, `Which one: ${opts.which}`)
  if (opts.tickAll !== false) {
    const [head, proof] = body.split('## Proof bundle')
    body = `${head}## Proof bundle${proof.replace(/- \[ \]/g, '- [x]')}`
  }
  return body
}

describe('PR proof bundle check', () => {
  it('passes the template filled in for a two-way door', () => {
    expect(checkPrProof(filled(), [])).toEqual({ ok: true, problems: [] })
  })

  it('fails an empty or missing description and points at the template', () => {
    for (const body of ['', null, undefined, '   \n']) {
      const r = checkPrProof(body as string, [])
      expect(r.ok).toBe(false)
      expect(r.problems.join(' ')).toMatch(/template/i)
    }
  })

  it('fails the untouched template: no door picked, nothing proven', () => {
    const r = checkPrProof(TEMPLATE, [])
    expect(r.ok).toBe(false)
    expect(r.problems.join('\n')).toMatch(/door/i)
    expect(r.problems.join('\n')).toMatch(/proof bundle/i)
  })

  it('needs exactly one door', () => {
    expect(checkPrProof(filled({ door: 'none' }), []).ok).toBe(false)
    expect(checkPrProof(filled({ door: 'both' }), []).ok).toBe(false)
  })

  it('fails when a proof line is unticked, naming it', () => {
    const body = filled().replace('- [x] Fresh-context review', '- [ ] Fresh-context review')
    const r = checkPrProof(body, [])
    expect(r.ok).toBe(false)
    expect(r.problems.join('\n')).toContain('Fresh-context review')
  })

  it('accepts an unticked proof line that says N/A with a reason', () => {
    const body = filled().replace(/^- \[x\] Second-model opinion.*$/m, '- [ ] Second-model opinion: N/A, copy change only')
    expect(body).toContain('N/A, copy change only')
    expect(checkPrProof(body, []).ok).toBe(true)
  })

  it('does not accept a bare N/A with no reason', () => {
    const body = filled().replace(/^- \[x\] Used it like a real user.*$/m, '- [ ] N/A')
    expect(body).toContain('- [ ] N/A')
    expect(checkPrProof(body, []).ok).toBe(false)
  })

  it('a one-way door needs the door named and the marc-approved label', () => {
    const noWhich = checkPrProof(filled({ door: 'one' }), ['marc-approved'])
    expect(noWhich.ok).toBe(false)
    expect(noWhich.problems.join('\n')).toMatch(/which one/i)

    const noLabel = checkPrProof(filled({ door: 'one', which: 'sign-in relay' }), [])
    expect(noLabel.ok).toBe(false)
    expect(noLabel.problems.join('\n')).toContain('marc-approved')

    expect(checkPrProof(filled({ door: 'one', which: 'sign-in relay' }), ['marc-approved']).ok).toBe(true)
  })

  it('a two-way door never needs the label', () => {
    expect(checkPrProof(filled(), []).ok).toBe(true)
  })

  it('ignores HTML comments, so template guidance cannot count as a tick', () => {
    const body = `${filled({ door: 'none' })}\n<!-- - [x] Two-way door -->`
    expect(checkPrProof(body, []).ok).toBe(false)
  })

  it('reads CRLF bodies, as GitHub sends them from the web editor', () => {
    expect(checkPrProof(filled().replace(/\n/g, '\r\n'), []).ok).toBe(true)
  })

  it('needs every item of the template, not just any checked line', () => {
    const stems = [...TEMPLATE.matchAll(/^- \[ \] (.+)$/gm)].map((m) => m[1]).filter((l) => !/door/i.test(l))
    expect(stems.length).toBeGreaterThanOrEqual(7)
    const body = `## Door\n\n- [x] Two-way door\n\n## Proof bundle\n\n- [x] done\n`
    const r = checkPrProof(body, [])
    expect(r.ok).toBe(false)
    expect(r.problems.join('\n')).toMatch(/missing/i)
    // Deleting one template line is caught, naming it.
    const without = filled().replace(/^- \[x\] CI green.*\n/m, '')
    const r2 = checkPrProof(without, [])
    expect(r2.ok).toBe(false)
    expect(r2.problems.join('\n')).toMatch(/CI green/)
  })

  it('every required item names text that really is in the template', () => {
    for (const stem of REQUIRED_ITEMS) expect(TEMPLATE.toLowerCase(), stem).toContain(stem.toLowerCase())
  })

  it('does not count ticks inside code fences or an unclosed comment', () => {
    const fenced = '```\n## Door\n\n- [x] Two-way door\n```\n\n' + filled({ door: 'none' })
    expect(checkPrProof(fenced, []).ok).toBe(false)
    const unclosed = `${filled({ door: 'none' })}\n<!-- never closed\n- [x] Two-way door`
    expect(checkPrProof(unclosed, []).ok).toBe(false)
  })

  it('an indented heading still ends a section', () => {
    const body = filled().replace('## Proof bundle', '   ## Proof bundle')
    expect(checkPrProof(body, []).ok).toBe(true)
  })

  it('N/A needs to lead the line and carry a real reason', () => {
    const weak = ['N/A ok.', 'N/A n/a', 'Run N/A tests and verify', 'N/A']
    for (const label of weak) {
      const body = filled().replace(/^- \[x\] Second-model opinion.*$/m, `- [ ] ${label}`)
      expect(checkPrProof(body, []).ok, label).toBe(false)
    }
    const good = filled().replace(/^- \[x\] Second-model opinion.*$/m, '- [ ] Second-model opinion: N/A, copy-only change')
    expect(checkPrProof(good, []).ok).toBe(true)
  })

  it('the workflow runs from the base branch (pull_request_target), reads the checker from the base sha and keeps the body out of the shell', () => {
    const wf = readFileSync(resolve(__dirname, '../.github/workflows/proof-bundle.yml'), 'utf-8')
    expect(wf).toContain('pull_request_target:')
    expect(wf).not.toMatch(/^\s*pull_request:/m)
    expect(wf).toContain('github.event.pull_request.base.sha')
    expect(wf).toMatch(/PR_BODY:\s*\$\{\{ github\.event\.pull_request\.body \}\}/)
    const run = wf.slice(wf.indexOf('run: |'))
    expect(run).not.toContain('${{')
    expect(wf).toContain('name: proof bundle')
    // Never checks out the PR's own code.
    expect(wf).not.toContain('pull_request.head')
    // No quiet skip when the checker is missing.
    expect(wf).not.toMatch(/Skipping/i)
    expect(wf).toContain("github.event.pull_request.user.login != 'dependabot[bot]'")
  })
})

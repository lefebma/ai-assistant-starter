import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkPrProof, REQUIRED_ITEMS } from '../scripts/pr-proof.mjs'

// Windows checkouts give the template CRLF line endings. The checker handles both; the fixtures want one.
const TEMPLATE = readFileSync(resolve(__dirname, '../.github/pull_request_template.md'), 'utf-8').replace(/\r\n/g, '\n')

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

  it('accepts ": N/A, why" after template lines that already contain a colon', () => {
    // The failure message says to keep the line's text and add ": N/A, and why". Two template
    // lines carry a colon of their own; the check used to look only at the first colon.
    for (const stem of ['Used it like a real user', 'Umi port']) {
      const line = TEMPLATE.split('\n').find((l) => l.includes(stem))!
      expect(line, stem).toMatch(/:.*$/)
      const body = filled().replace(new RegExp(`^- \\[x\\] ${stem}.*$`, 'm'), `${line}: N/A, nothing here changes`)
      expect(body).toContain(`${line.replace('- [ ] ', '')}: N/A, nothing here changes`)
      expect(checkPrProof(body, []).ok, stem).toBe(true)
    }
  })

  it('still wants a reason after a later ": N/A"', () => {
    const body = filled().replace(/^- \[x\] Umi port.*$/m, '- [ ] Umi port: opened or not needed (say why): N/A')
    expect(checkPrProof(body, []).ok).toBe(false)
  })

  it('a two-way line that mentions one-way is still just two-way', () => {
    const body = filled().replace('- [x] Two-way door: rolls back', '- [x] Two-way door (not a one-way door): rolls back')
    expect(body).toContain('not a one-way door')
    expect(checkPrProof(body, []).ok).toBe(true)
  })

  it('strips a fence that is indented under a list item', () => {
    const pasted = '\n    ```\n    - [ ] pasted output, not a checklist line\n    ```\n'
    const body = filled().replace('## Proof bundle', `## Proof bundle${pasted}`)
    expect(checkPrProof(body, []).ok).toBe(true)
  })

  it('says so when a comment is never closed, instead of claiming sections are missing', () => {
    const r = checkPrProof(`${filled()}\n\nnote <!-- oops`, [])
    expect(r.ok).toBe(false)
    expect(r.problems.join('\n')).toMatch(/never closed/i)
  })

  it('accepts heading spacing and closing hashes', () => {
    expect(checkPrProof(filled().replace('## Door', '##  Door ##'), []).ok).toBe(true)
  })

  it('tells the author how to mark a line N/A without deleting its text', () => {
    const body = filled().replace(/^- \[x\] Second-model opinion.*$/m, '- [ ] N/A: not a bug fix')
    const r = checkPrProof(body, [])
    expect(r.ok).toBe(false)
    expect(r.problems.join('\n')).toMatch(/keep every line/i)
  })

  it('the workflow runs from the base branch, voids approval in a job that cannot be cancelled, and keeps the body out of the shell', () => {
    const wf = readFileSync(resolve(__dirname, '../.github/workflows/proof-bundle.yml'), 'utf-8')
    expect(wf).toContain('pull_request_target:')
    expect(wf).not.toMatch(/^\s*pull_request:/m)
    expect(wf).toContain('github.event.pull_request.base.sha')
    expect(wf).not.toContain('PR_BODY')
    const runs = wf.split('\n').filter((l) => /^\s+run:/.test(l))
    for (const r of runs) expect(r).not.toContain('${{')
    expect(wf).toContain('name: proof bundle')
    expect(wf).not.toContain('pull_request.head')
    expect(wf).not.toMatch(/Skipping/i)
    expect(wf).toContain("github.event.pull_request.user.login != 'dependabot[bot]'")
    expect(wf).toContain('persist-credentials: false')
    // The voiding job has its own concurrency group that never cancels, and the check waits for it.
    expect(wf).toMatch(/void-approval:[\s\S]*cancel-in-progress: false/)
    expect(wf).toMatch(/needs:\s*void-approval/)
    // No workflow-level cancel-in-progress that could drop the voiding step.
    expect(wf.slice(0, wf.indexOf('jobs:'))).not.toContain('cancel-in-progress: true')
  })
})

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkPrProof } from '../scripts/pr-proof.mjs'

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

  it('the workflow reads the checker from the base branch and passes the body through env', () => {
    const wf = readFileSync(resolve(__dirname, '../.github/workflows/proof-bundle.yml'), 'utf-8')
    expect(wf).toContain('github.event.pull_request.base.sha')
    expect(wf).toMatch(/PR_BODY:\s*\$\{\{ github\.event\.pull_request\.body \}\}/)
    // Never interpolated into the shell script itself.
    const run = wf.slice(wf.indexOf('run: |'))
    expect(run).not.toContain('${{')
    expect(wf).toContain('name: proof bundle')
  })
})

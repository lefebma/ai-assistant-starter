// The proof-before-merge check for pull requests: reads the description the PR
// template produces and fails when the door is not classified or the proof
// bundle is not ticked. Plain JavaScript on purpose: the workflow runs it
// straight from a checkout, with no install and no build.
//
// Rules, in the order they are reported:
//   1. The description is not empty and still has the template's sections.
//   2. Exactly one door is ticked, two-way or one-way.
//   3. A one-way door names which one, and the PR carries the marc-approved
//      label, which only Marc adds.
//   4. Every line under "Proof bundle" is ticked, or unticked with "N/A" and a
//      reason after it.

export const APPROVAL_LABEL = 'marc-approved'

const TICKED = /^\s*[-*]\s*\[[xX]\]\s*/
const UNTICKED = /^\s*[-*]\s*\[ \]\s*/

function stripComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, '')
}

/** The lines under a "## <heading>" up to the next "## ". */
function section(lines, heading) {
  const start = lines.findIndex((l) => l.trim().toLowerCase() === `## ${heading}`.toLowerCase())
  if (start === -1) return null
  const out = []
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) break
    out.push(lines[i])
  }
  return out
}

/**
 * @param {string | null | undefined} body the PR description
 * @param {string[]} labels the PR's label names
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function checkPrProof(body, labels) {
  const text = stripComments(String(body ?? '')).replace(/\r\n?/g, '\n')
  if (!text.trim()) {
    return { ok: false, problems: ['The description is empty. Open the PR from the template (.github/pull_request_template.md): door classification and proof bundle.'] }
  }
  const lines = text.split('\n')
  const problems = []

  const door = section(lines, 'Door')
  if (!door) {
    problems.push('No "## Door" section. Classify the change as a two-way or one-way door.')
  } else {
    const two = door.filter((l) => TICKED.test(l) && /two-way door/i.test(l))
    const one = door.filter((l) => TICKED.test(l) && /one-way door/i.test(l))
    if (two.length + one.length === 0) problems.push('Door: tick exactly one of "Two-way door" or "One-way door".')
    else if (two.length + one.length > 1) problems.push('Door: both doors are ticked. Pick one.')
    else if (one.length === 1) {
      const which = (one[0].split(/which one:/i)[1] ?? '').trim()
      if (!which) problems.push('Door: a one-way door must say which one ("Which one: ...").')
      if (!labels.includes(APPROVAL_LABEL)) {
        problems.push(`Door: a one-way door needs Marc's approval. The ${APPROVAL_LABEL} label is added by Marc, never by the agent that built the change.`)
      }
    }
  }

  const proof = section(lines, 'Proof bundle')
  if (!proof) {
    problems.push('No "## Proof bundle" section.')
  } else {
    const items = proof.filter((l) => TICKED.test(l) || UNTICKED.test(l))
    if (items.length === 0) problems.push('Proof bundle: the checklist is missing.')
    for (const l of items) {
      if (TICKED.test(l)) continue
      const label = l.replace(UNTICKED, '').trim()
      // "N/A" must come with a reason: N/A alone, or N/A and punctuation, is not one.
      const na = /\bN\/A\b[\s:,.;()-]*(.*)$/i.exec(label)
      if (na && na[1].trim().length >= 3) continue
      problems.push(`Proof bundle: not ticked: ${label.slice(0, 90)}${label.length > 90 ? '...' : ''} (tick it, or write N/A and why)`)
    }
  }

  return { ok: problems.length === 0, problems }
}

async function main() {
  const labels = JSON.parse(process.env.PR_LABELS || '[]')
  const { ok, problems } = checkPrProof(process.env.PR_BODY, labels)
  if (ok) {
    console.log('Proof bundle check passed.')
    return
  }
  for (const p of problems) console.log(`::error::${p}`)
  console.log('')
  console.log('Fix the PR description (the check re-runs when it is edited).')
  process.exitCode = 1
}

import { fileURLToPath } from 'node:url'
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main()

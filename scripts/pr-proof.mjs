// The proof-before-merge check for pull requests: reads the description the PR
// template produces and fails when the door is not classified or the proof
// bundle is not ticked. Plain JavaScript on purpose: the workflow runs it
// straight from a checkout, with no install and no build.
//
// Rules, in the order they are reported:
//   1. The description is not empty and still has the template's sections.
//   2. Exactly one door is ticked, two-way or one-way.
//   3. A one-way door names which one, and the PR carries the marc-approved
//      label. Marc approves by saying go (in chat or here); the label records
//      that go, and only a go from Marc puts it there.
//   4. Every line under "Proof bundle" is ticked, or unticked with "N/A" and a
//      reason after it.

export const APPROVAL_LABEL = 'marc-approved'

/**
 * Text every PR's proof bundle must contain, one line each. The template's
 * wording is the source: a test fails when a stem here is not in the template,
 * so the two cannot drift apart. Deleting a line from the description to dodge
 * it is caught here.
 */
export const REQUIRED_ITEMS = [
  'Typecheck, build and the full unit suite',
  'Used it like a real user',
  'Fresh-context review',
  'Second-model opinion',
  'CI green',
  'A reported bug has a test that failed first',
  'Umi port',
]

const TICKED = /^\s*[-*]\s*\[[xX]\]\s*/
const UNTICKED = /^\s*[-*]\s*\[ \]\s*/

/** Comments (closed or not) and fenced code are not content: nothing in them counts as a tick. */
function stripInert(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!--[\s\S]*$/, '')
    .replace(/^[ \t]*(```|~~~)[\s\S]*?(^[ \t]*\1.*$|(?![\s\S]))/gm, '')
}

/** "##  Door ##" and "## Door" are the same heading. */
function headingName(line) {
  const m = /^\s{0,3}##\s+(.*?)\s*#*\s*$/.exec(line)
  return m ? m[1].trim().toLowerCase() : null
}

/** The lines under a "## <heading>" up to the next "## ". */
function section(lines, heading) {
  const start = lines.findIndex((l) => headingName(l) === heading.toLowerCase())
  if (start === -1) return null
  const out = []
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s{0,3}##\s/.test(lines[i])) break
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
  const raw = String(body ?? '').replace(/\r\n?/g, '\n')
  const text = stripInert(raw)
  if (/<!--/.test(raw.replace(/<!--[\s\S]*?-->/g, ''))) {
    return { ok: false, problems: ['An HTML comment ("<!--") is never closed, so the rest of the description is ignored. Close it with "-->" or remove it.'] }
  }
  if (!text.trim()) {
    return { ok: false, problems: ['The description is empty. Open the PR from the template (.github/pull_request_template.md): door classification and proof bundle.'] }
  }
  const lines = text.split('\n')
  const problems = []

  const door = section(lines, 'Door')
  if (!door) {
    problems.push('No "## Door" section. Classify the change as a two-way or one-way door.')
  } else {
    // By the line's leading words, so "Two-way door (not a one-way door)" is one door, not two.
    const lead = (l) => l.replace(TICKED, '').trim().toLowerCase()
    const two = door.filter((l) => TICKED.test(l) && lead(l).startsWith('two-way door'))
    const one = door.filter((l) => TICKED.test(l) && lead(l).startsWith('one-way door'))
    if (two.length + one.length === 0) problems.push('Door: tick exactly one of "Two-way door" or "One-way door".')
    else if (two.length + one.length > 1) problems.push('Door: both doors are ticked. Pick one.')
    else if (one.length === 1) {
      const which = (one[0].split(/which one:/i)[1] ?? '').trim()
      if (!which) problems.push('Door: a one-way door must say which one ("Which one: ...").')
      if (!labels.includes(APPROVAL_LABEL)) {
        problems.push(`Door: a one-way door needs Marc's approval. Ask Marc; once he says go, add the ${APPROVAL_LABEL} label (never without his go).`)
      }
    }
  }

  const proof = section(lines, 'Proof bundle')
  if (!proof) {
    problems.push('No "## Proof bundle" section.')
  } else {
    const items = proof.filter((l) => TICKED.test(l) || UNTICKED.test(l))
    if (items.length === 0) problems.push('Proof bundle: the checklist is missing.')
    for (const stem of REQUIRED_ITEMS) {
      if (!items.some((l) => l.toLowerCase().includes(stem.toLowerCase()))) {
        problems.push(`Proof bundle: missing the line "${stem}". Keep every line of the template; to skip one, leave its text and add ": N/A, and why" after it.`)
      }
    }
    for (const l of items) {
      if (TICKED.test(l)) continue
      const label = l.replace(UNTICKED, '').replace(/^\*\*|\*\*$/g, '').trim()
      // N/A must lead the line and say why: "N/A" alone, "N/A n/a" or a line that only
      // mentions N/A somewhere in the middle is not an answer.
      const na = /^N\/A\b[\s:,.;()-]*(.*)$/i.exec(label)
      const reason = na ? na[1].trim() : ''
      if (na && reason.length >= 8 && !/^n\/a\b/i.test(reason) && /[a-z]{3}/i.test(reason)) continue
      // The item's own text can come first, with N/A after a colon. Not only the first colon:
      // template lines such as "Umi port: opened or not needed (say why)" carry one of their own.
      const after = /^(.{3,}?):\s*N\/A\b[\s:,.;()-]*(.*)$/i.exec(label)
      const r2 = after ? after[2].trim() : ''
      if (after && r2.length >= 8 && !/^n\/a\b/i.test(r2) && /[a-z]{3}/i.test(r2)) continue
      problems.push(`Proof bundle: not ticked: ${label.slice(0, 90)}${label.length > 90 ? '...' : ''} (tick it, or write N/A and why)`)
    }
  }

  return { ok: problems.length === 0, problems }
}

/**
 * The PR as it is now. The event payload is a snapshot: re-running an old run
 * would judge an old description, so in Actions the PR is read live and a
 * failed read fails the check.
 */
async function currentPr() {
  const { GH_TOKEN, PR_REPO, PR_NUMBER } = process.env
  if (!GH_TOKEN || !PR_REPO || !PR_NUMBER) {
    // Local use: the description and labels straight from the environment.
    return { body: process.env.PR_BODY, labels: JSON.parse(process.env.PR_LABELS || '[]') }
  }
  try {
    const res = await fetch(`https://api.github.com/repos/${PR_REPO}/pulls/${PR_NUMBER}`, {
      headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const pr = await res.json()
    return { body: pr.body, labels: (pr.labels ?? []).map((l) => l.name) }
  } catch (err) {
    // Fail closed: judging a stale snapshot could pass a PR that no longer qualifies.
    console.log(`::error::Could not read the pull request from GitHub (${err.message}). Re-run this check.`)
    process.exit(1)
  }
}

async function main() {
  const pr = await currentPr()
  const { ok, problems } = checkPrProof(pr.body, pr.labels)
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

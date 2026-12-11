/**
 * Pick the changelog entry for a specific version.
 *
 * The update check used to return the first `## ` section of CHANGELOG.md,
 * which is `## Unreleased`. Right after a release that section is empty, and
 * an empty changelog handed to the model got filled in from memory: a box on
 * 1.21.0 described 1.22.0 with features from 1.18 to 1.20. The entry for the
 * version being offered is the only one that answers "what's in it".
 */

const HEADING = /^## (\S+)(?:\s+-\s+(\S+))?\s*$/

/** The body of the `## <version>` entry, or null when absent or empty. */
export function extractChangelogSection(text: string, version: string): string | null {
  const want = version.replace(/^v/, '')
  const lines = text.split(/\r?\n/)
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    const m = HEADING.exec(lines[i])
    if (!m) continue
    if (start >= 0) return finish(lines.slice(start, i))
    if (m[1].replace(/^v/, '') === want) start = i
  }
  return start >= 0 ? finish(lines.slice(start)) : null
}

function finish(section: string[]): string | null {
  const body = section.slice(1).join('\n').trim()
  if (!body) return null
  return `${section[0].trim()}\n\n${body}`
}

/**
 * True when a line of the section starts with "manual update", ignoring case,
 * a leading list marker and emphasis (`- **Manual update:**`, `__Manual update__`).
 * A mention mid-sentence does not count.
 */
export function isManualRelease(section: string | null): boolean {
  if (!section) return false
  return section.split(/\r?\n/).some((line) => /^manual update/i.test(line.replace(/^[\s\-*_]+/, '')))
}

/** Top-level `-` or `*` bullets of a section, trimmed, emphasis kept, at most `max`. */
export function userFacingBullets(section: string | null, max: number): string[] {
  if (!section) return []
  const out: string[] = []
  for (const line of section.split(/\r?\n/)) {
    const m = /^[-*]\s+(\S.*)$/.exec(line)
    if (!m) continue
    out.push(m[1].trim())
    if (out.length >= max) break
  }
  return out
}

const VERSION_HEADING = /^## v?(\d+)\.(\d+)\.(\d+)\s*(?:-\s+\S+)?\s*$/
const parts = (v: string): number[] => v.replace(/^v/, '').split('.').map((n) => Number(n))

/** Negative, zero or positive, like a sort comparator, for X.Y.Z versions. */
export function compareVersions(a: string, b: string): number {
  const x = parts(a)
  const y = parts(b)
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}

/** Release headings in CHANGELOG text with from < v <= to, newest first. Falls back to the target alone. */
export function versionsBetween(changelogText: string, from: string, to: string): string[] {
  const found: string[] = []
  for (const line of changelogText.split(/\r?\n/)) {
    const m = VERSION_HEADING.exec(line)
    if (!m) continue
    const v = `${m[1]}.${m[2]}.${m[3]}`
    if (compareVersions(v, from) > 0 && compareVersions(v, to) <= 0) found.push(v)
  }
  if (!found.includes(to)) found.push(to)
  return found.sort((a, b) => compareVersions(b, a))
}

/**
 * The manual-update gate across a jump of several releases: true when ANY
 * release after `from` up to and including `to` is marked manual, since the
 * install skips over it too. null when that cannot be known: no text, or a
 * release in the span with no (or an empty) section, the target included.
 */
export function manualInSpan(changelogText: string | null, from: string, to: string): boolean | null {
  if (!changelogText) return null
  let manual = false
  for (const v of versionsBetween(changelogText, from, to)) {
    const section = extractChangelogSection(changelogText, v)
    if (section === null) return null
    if (isManualRelease(section)) manual = true
  }
  return manual
}

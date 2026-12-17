/**
 * Compares an installed skill file with the template it was made from.
 *
 * Setup and sync fill {{PLACEHOLDERS}} as they copy, so an untouched file never
 * equals its template. matchTemplate() answers "is this text exactly that
 * template with values filled in, and nothing else changed?" and returns the
 * values, so a newer template can be filled with the same ones.
 *
 * When it cannot tell, it says no: a file wrongly called edited keeps old
 * wording, a file wrongly called unedited loses the owner's work.
 */

export type Bindings = Record<string, string>

export interface MatchContext {
  /** Names the owner may have been written as. */
  ownerNames: string[]
  /** What setup was told, by placeholder. Right whatever it looks like. */
  known: Record<string, string[]>
  /** True for a folder that exists on this machine. */
  isFolder: (path: string) => boolean
  /** True when a path found in the file points at this install. */
  isThisInstall: (path: string) => boolean
}

/**
 * What a value of each kind looks like. The next version may use it in places
 * this one did not (a mailbox in every command, say), so a note typed after it
 * has to read as an edit, not as part of the value. Used for installs with no
 * saved setup answers to compare with. An unknown placeholder gets OTHER.
 */
const SHAPES: Record<string, RegExp> = {
  // Or an Outlook mailbox by its token label (src/skills/mail.ts).
  EMAIL_ADDRESS: /^([\w.+'-]+@[\w-]+(\.[\w-]+)+|[A-Z0-9]+(_[A-Z0-9]+)+)$/,
  WP_SITE_URL: /^[^\s"'`()<>;|&$]+$/,
  WP_USERNAME: /^[\w.@ -]+$/,
  TEMP_UNIT: /^(celsius|fahrenheit)$/,
  // The three lines weatherHome() in src/setup/plan.ts writes.
  WEATHER_HOME:
    /^(The owner's city is not known yet\. [^\n]*--city \\"<city>\\"|Home is [^\n]+ \(latitude [\d.-]+, longitude [\d.-]+\)\. Use these when no other place is named\.|Home is [^\n]+\. Its coordinates are not saved: look it up as for any other place\.)$/,
}
const OTHER = /^[\w ,./:+-]+$/

const PLACEHOLDER = /\{\{([A-Z_]+)\}\}/g

/** A Windows checkout may hold the same text with CRLF. */
export function normalizeEol(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

/**
 * The values `template` was filled with to make `text`, or null when the two
 * differ anywhere else. Walks left to right, so it is linear and never
 * backtracks.
 *
 * Values are checked, never taken as found. The owner's name, their bio and
 * the install path must be the ones this install knows; the rest must be what
 * setup was told, or look like what it writes there. A placeholder setup left as it was, or
 * blanked because it had no answer, also counts as untouched.
 */
export function matchTemplate(template: string, text: string, ctx: MatchContext): Bindings | null {
  // split() with one capture group: literal, name, literal, name, ..., literal
  const parts = normalizeEol(template).split(PLACEHOLDER)
  const t = normalizeEol(text)
  if (!t.startsWith(parts[0])) return null

  const found: Bindings = {}
  let pos = parts[0].length
  for (let i = 1; i < parts.length; i += 2) {
    const name = parts[i]
    const next = parts[i + 1]
    const last = i + 2 >= parts.length
    const fits = (value: string): boolean => {
      if (!t.startsWith(value, pos)) return false
      const rest = pos + value.length
      return last ? t.slice(rest) === next : t.startsWith(next, rest)
    }

    const unfilled = `{{${name}}}`
    if (fits(unfilled)) {
      pos += unfilled.length + next.length
      continue
    }

    let value: string | undefined
    if (name === 'OWNER_NAME') {
      // Names hold spaces and are followed by ordinary words, so a name is
      // recognised, never guessed from where it ends.
      value = [...ctx.ownerNames, ''].find(fits)
    } else {
      value = [...(ctx.known[name] ?? []).map(normalizeEol).filter(Boolean), ''].find(fits)
      if (value === undefined && name !== 'OWNER_BIO') {
        const end = last ? t.length - next.length : next === '' ? -1 : t.indexOf(next, pos)
        if (end < pos) return null
        value = t.slice(pos, end)
        const right =
          name === 'PROJECT_PATH' ? ctx.isThisInstall(value)
          : name === 'OBSIDIAN_VAULT_PATH' ? ctx.isFolder(value)
          : (SHAPES[name] ?? OTHER).test(value)
        if (!right || !fits(value)) return null
      }
    }
    if (value === undefined) return null

    if (name !== 'OWNER_NAME' && name !== 'PROJECT_PATH') {
      // One address in one place and another elsewhere is an edit.
      if (found[name] !== undefined && found[name] !== value) return null
      found[name] = value
    }
    pos += value.length + next.length
  }
  return pos === t.length ? found : null
}

/** Fill a template, or null when it needs a value nobody has. */
export function fillTemplate(template: string, values: Bindings): string | null {
  let missing = false
  const out = template.replace(PLACEHOLDER, (_, name: string) => {
    const value = values[name]
    if (value === undefined) missing = true
    return value ?? ''
  })
  return missing ? null : out
}

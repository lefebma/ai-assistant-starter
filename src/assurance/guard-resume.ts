/**
 * /guard resume (card #318). In enforce mode a chat that collects enough
 * strikes is restricted (read-only commands) or stopped (nothing runs), and
 * before this there was no owner command to lift it: only a new chat or a
 * restart. This lists what is held, with what it last tried, and lifts one
 * chat or all of them. It never lifts anything blind: with no argument it only
 * lists. Owner chat only (the caller checks).
 */
import { localStamp, localTime, type GuardEntry } from './tool-guard.js'

export type HeldChat = { session: string; mode: 'restricted' | 'stopped'; strikes: number; lastAt?: number }

export type GuardResumeDeps = {
  held: () => HeldChat[]
  resume: (session: string) => boolean
  /** This session's most recent guard log entries, oldest first. */
  recent: (session: string) => GuardEntry[]
  /** A plain name for the conversation, e.g. web chat "Invoices". */
  describe: (session: string) => string
  /** The install's timezone; times are shown in it (card #318). */
  timeZone?: string
}

const SHORT = 8
const short = (session: string) => session.slice(0, SHORT)

const MODE_TEXT = {
  stopped: 'stopped (nothing runs)',
  restricted: 'restricted (read-only commands only)',
} as const

function listing(held: HeldChat[], deps: GuardResumeDeps): string {
  const lines = [`${held.length === 1 ? 'One chat is' : `${held.length} chats are`} held by the tool guard:`]
  for (const h of [...held].sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))) {
    lines.push('', `${short(h.session)}  ${deps.describe(h.session)}`, `  ${MODE_TEXT[h.mode]}, ${h.strikes} strike${h.strikes === 1 ? '' : 's'}, last at ${h.lastAt ? localStamp(h.lastAt, deps.timeZone) : 'an unknown time'}`)
    const recent = deps.recent(h.session).filter(e => e.rule !== 'owner-resume').slice(-3)
    if (recent.length) {
      lines.push('  What it tried last:')
      for (const e of recent) lines.push(`    ${localTime(e.at, deps.timeZone)} [${e.rule}] ${e.command.slice(0, 90)}`)
    }
  }
  lines.push('', `If those look like ordinary work, send /guard resume ${short(held[0].session)} (or another id), or /guard resume all. Resuming clears that chat's strikes.`)
  return lines.join('\n')
}

export function guardResumeCommand(arg: string, deps: GuardResumeDeps): string {
  const held = deps.held()
  if (!held.length) return 'No chat is held by the tool guard. Nothing to resume.'
  const want = arg.trim().toLowerCase()
  if (!want) return listing(held, deps)
  if (want === 'all') {
    const done = held.filter(h => deps.resume(h.session))
    return `Resumed ${done.length} chat${done.length === 1 ? '' : 's'}: ${done.map(h => deps.describe(h.session)).join(', ')}. Their strikes are cleared.`
  }
  const matches = held.filter(h => h.session.toLowerCase().startsWith(want))
  if (!matches.length) return `No held chat starts with ${want}. Send /guard resume to see the list.`
  if (matches.length > 1) return `${want} matches more than one held chat. Use more of the id; send /guard resume to see the list.`
  const h = matches[0]
  return deps.resume(h.session)
    ? `Resumed ${deps.describe(h.session)}. Its strikes are cleared and it can run commands again.`
    : `${deps.describe(h.session)} was not held any more. Nothing to do.`
}

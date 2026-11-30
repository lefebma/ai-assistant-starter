/**
 * A stored session Claude Code cannot find (v1.92.1).
 *
 * Claude Code keeps sessions under ~/.claude/projects/<slug of the working
 * directory>. When the directory changes (a hosted box moved to /opt/havn)
 * or the folder is gone, resuming fails with "No conversation found with
 * session ID". The claude runtime then runs the turn once on a fresh
 * session and marks the result `sessionLost`; callers use sessionToStore to
 * replace or drop the id they kept.
 */

/**
 * The CLI's exact form, at the end of the text: the SDK throws
 * "Claude Code returned an error result: No conversation found with session
 * ID: <id>", and the error result carries the same words.
 */
const MISSING = /(?:^|: )No conversation found with session ID: (\S+)\s*$/

/**
 * True only for Claude Code's error that the session we asked it to resume
 * (`resumed`) does not exist: the id in the message must be that one, so
 * the words quoted elsewhere in an error never count.
 */
export function isMissingSession(err: unknown, resumed: string | undefined): boolean {
  if (!resumed) return false
  const text = typeof err === 'string' ? err : String((err as { message?: unknown } | null)?.message ?? err)
  const m = MISSING.exec(text.trim())
  return m !== null && m[1] === resumed
}

/**
 * The session id a caller stores after a turn: the new one when the turn
 * has one, null to drop a stale id the runtime could not resume, or
 * undefined to leave what is stored.
 */
export function sessionToStore(result: { newSessionId?: string; sessionLost?: boolean }): string | null | undefined {
  if (result.newSessionId) return result.newSessionId
  return result.sessionLost ? null : undefined
}

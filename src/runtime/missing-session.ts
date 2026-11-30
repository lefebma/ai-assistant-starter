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

const MISSING = /No conversation found with session ID/i

/** True for Claude Code's error when the session to resume does not exist. */
export function isMissingSession(err: unknown): boolean {
  const text = typeof err === 'string' ? err : String((err as { message?: unknown } | null)?.message ?? err)
  return MISSING.test(text)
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

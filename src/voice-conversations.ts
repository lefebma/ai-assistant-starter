/**
 * The Claude session each voice-completion conversation resumes, in memory.
 * Kept in its own module so the bot can drop a chat's entries when the owner
 * lowers its access (card #293) without importing the HTTP server.
 */
export const conversationSessions = new Map<string, string>()

/** Voice completions running now, by chat, so lowering the chat can stop them (card #293). */
const running = new Map<string, Set<AbortController>>()

/** Note a running voice completion for a chat; returns what to call when it ends. */
export function trackVoiceRun(chatId: string | null, controller: AbortController): () => void {
  if (!chatId) return () => {}
  const set = running.get(chatId) ?? new Set<AbortController>()
  set.add(controller)
  running.set(chatId, set)
  return () => { set.delete(controller); if (set.size === 0) running.delete(chatId) }
}

/** Stop every voice completion a chat has running. */
export function abortVoiceRuns(chatId: string): number {
  const set = running.get(chatId)
  if (!set) return 0
  for (const c of set) c.abort()
  return set.size
}

/** Drop every conversation a chat's voice link started (keys are `voice:<chat>:<client>`). */
export function forgetVoiceConversations(chatId: string): number {
  const prefix = `voice:${chatId}:`
  let n = 0
  for (const key of [...conversationSessions.keys()]) {
    if (key.startsWith(prefix)) { conversationSessions.delete(key); n++ }
  }
  return n
}

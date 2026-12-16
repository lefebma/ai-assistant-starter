/**
 * The Claude session each voice-completion conversation resumes, in memory.
 * Kept in its own module so the bot can drop a chat's entries when the owner
 * lowers its access (card #293) without importing the HTTP server.
 */
export const conversationSessions = new Map<string, string>()

/** Drop every conversation a chat's voice link started (keys are `voice:<chat>:<client>`). */
export function forgetVoiceConversations(chatId: string): number {
  const prefix = `voice:${chatId}:`
  let n = 0
  for (const key of [...conversationSessions.keys()]) {
    if (key.startsWith(prefix)) { conversationSessions.delete(key); n++ }
  }
  return n
}

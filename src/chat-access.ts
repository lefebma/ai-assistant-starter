/**
 * What a chat may make the assistant do (card #293).
 *
 * /authorize used to grant a chat everything or nothing: every authorized
 * group ran with the owner's tools (files, shell, mail, calendar, MCP
 * servers). It now grants a level. The owner's chat is always full. Any other
 * chat is limited unless the owner raised it with `/authorize level <id> full`.
 *
 * Limited is a role (LIMITED_ROLE), not a list of forbidden folders: with a
 * shell, a folder rule is one `python -c` away from being walked around, so a
 * limited chat gets a tool set with no shell, no file tools and no MCP.
 *
 * Everything fails closed. A chat that is not in the table, or whose stored
 * level is not exactly 'full', is limited.
 */
import { PRIMARY_CHAT_ID } from './config.js'
import { getAuthorizedChatLevel } from './db.js'
import { LIMITED_ROLE } from './assurance/roles.js'
import type { RunScope } from './runtime/types.js'

export type AccessLevel = 'full' | 'limited'

export function chatAccessLevel(chatId: string): AccessLevel {
  if (PRIMARY_CHAT_ID !== '' && chatId === PRIMARY_CHAT_ID) return 'full'
  try {
    return getAuthorizedChatLevel(chatId) === 'full' ? 'full' : 'limited'
  } catch {
    return 'limited'
  }
}

export function isLimitedChat(chatId: string): boolean {
  return chatAccessLevel(chatId) === 'limited'
}

/**
 * The scope a turn for this chat must run under. A limited chat is always put
 * under the limited role, replacing any role its scheduled task asked for (the
 * task's id is kept, so a refusal can still name it). Other chats keep the
 * scope they were given. No chat means the owner's own surfaces (cockpit,
 * owner voice) and is left as it was.
 */
export function scopeForChatAccess(chatId: string | undefined, scope: RunScope | undefined): RunScope | undefined {
  if (!chatId || !isLimitedChat(chatId)) return scope
  return { role: LIMITED_ROLE.id, ...(scope?.taskId ? { taskId: scope.taskId } : {}) }
}

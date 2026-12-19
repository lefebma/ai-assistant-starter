import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { STORE_DIR } from '../config.js'

/**
 * Environment for a Claude CLI turn that carries someone else's words (an
 * email under triage, a chat without full access).
 *
 * The CLI replaces an @path in the prompt with that file's contents, or a
 * folder listing, before the model runs. No tool list, permission mode or
 * settings option stops it. It also adds the project's auto-memory on its own.
 * Both are only switched off through the environment (ADO #164).
 */
export function outsideTextEnv(base: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  return { ...base, CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
}

/**
 * The same for a limited chat (card #293), which must not learn who owns the
 * assistant either: the CLI adds the signed-in account's email address to
 * every turn, read from its config folder, with no switch for it. With a token
 * in the environment that folder is not needed to sign in, so the chat gets an
 * empty one of its own. Installs that signed in with `claude` keep theirs, or
 * they could not answer at all; there LIMITED_SYSTEM_PROMPT says not to share it.
 */
export function limitedChatEnv(base: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const env = outsideTextEnv(base)
  if (!env.CLAUDE_CODE_OAUTH_TOKEN) return env
  const dir = join(STORE_DIR, 'limited-chat-claude')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return { ...env, CLAUDE_CONFIG_DIR: dir }
}

/** The CLI trims a prompt and answers a leading /command itself, even with slash commands disabled, so one never comes first. */
export function limitedPrompt(text: string): string {
  return /^\s*\//.test(text) ? 'Message: ' + text.trim() : text
}

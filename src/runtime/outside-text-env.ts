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

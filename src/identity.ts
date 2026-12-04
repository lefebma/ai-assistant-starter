import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PROJECT_ROOT } from './env.js'
import { extractOwnerName } from './skills/sync.js'

/**
 * Who this install is: the owner's name and the assistant's name.
 * ASSISTANT_NAME / OWNER_NAME in the environment win; otherwise the
 * assistant name comes from PERSONALITY.md ("Your name is X") and the owner
 * from CLAUDE.md via the same helper the skill installer uses.
 */
export function identity(root: string = PROJECT_ROOT): { owner: string; assistant: string } {
  const owner = process.env.OWNER_NAME?.trim() || extractOwnerName()
  let assistant = process.env.ASSISTANT_NAME?.trim() || ''
  if (!assistant) {
    try {
      const p = readFileSync(resolve(root, 'PERSONALITY.md'), 'utf-8')
      const m = p.match(/Your name is ([A-Za-z][A-Za-z0-9 _-]*)/)
      if (m && m[1]) assistant = m[1].trim()
    } catch {
      // no PERSONALITY.md
    }
  }
  return { owner, assistant: assistant || 'Assistant' }
}

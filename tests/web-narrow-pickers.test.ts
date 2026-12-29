/**
 * Found in the Havn iPhone app: on a phone the Model and Effort pickers sit in
 * one row, and a long model name ("Claude Sonnet (default)") kept its full
 * width, pushing the Effort picker past the right edge of the screen. The model
 * picker now shrinks and truncates, Effort keeps its width, and small phones
 * drop the indent under the title to give the names more room.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app')
const css = readFileSync(join(APP, 'app.css'), 'utf-8').replace(/\r\n/g, '\n')

function block(query: string): string {
  const start = css.indexOf(query)
  expect(start, `${query} exists`).toBeGreaterThan(-1)
  // The media block ends at the first line that is only a closing brace.
  const end = css.indexOf('\n}\n', start)
  return css.slice(start, end)
}

describe('Model and Effort pickers fit a phone screen', () => {
  const narrow = block('@media (max-width: 899.98px)')

  it('a picker can shrink below its content width, and only the model picker does', () => {
    expect(narrow).toMatch(/\.picker \{[^}]*min-width:\s*0[^}]*flex:\s*0 0 auto/)
    expect(narrow).toMatch(/\.picker:first-child \{[^}]*flex:\s*0 1 auto/)
  })

  it('the select inside shrinks with it and truncates its text', () => {
    expect(narrow).toMatch(/\.picker select \{[^}]*min-width:\s*0[^}]*max-width:\s*100%[^}]*text-overflow:\s*ellipsis/)
  })

  it('small phones drop the indent under the title, after the narrow rules so it wins', () => {
    const small = block('@media (max-width: 480px)')
    expect(small).toMatch(/\.pickers \{\s*padding-left:\s*0;?\s*\}/)
    expect(css.indexOf('@media (max-width: 480px)')).toBeGreaterThan(css.indexOf('@media (max-width: 899.98px)'))
  })
})

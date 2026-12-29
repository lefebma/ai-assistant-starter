/**
 * Found in the Havn iPhone app: on a phone the Model and Effort pickers sit in
 * one row, and a long model name ("Claude Sonnet (default)") kept its full
 * width, pushing the Effort picker past the right edge of the screen. The model
 * picker gives way first, Effort shrinks too when its label is long ("Extra
 * high (not on this model)"), neither below a readable floor, and small phones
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

  it('both pickers can shrink, model five times faster, each down to a floor that still shows a few words', () => {
    expect(narrow).toMatch(/\.picker \{[^}]*flex:\s*0 5 auto[^}]*min-width:\s*8\.5rem/)
    // Whole-number weights: with only Effort left unfrozen, a shrink factor
    // under 1 removes only that fraction of the overflow (seen at 0.2).
    expect(narrow).toMatch(/\.picker \+ \.picker \{\s*flex-shrink:\s*1;?\s*\}/)
  })

  it('the select inside shrinks, the label does not, and WebKit cannot widen the page with clipped text', () => {
    expect(narrow).toMatch(/\.picker \{[^}]*overflow:\s*hidden/)
    expect(narrow).toMatch(/\.picker-label \{\s*flex:\s*none;?\s*\}/)
    expect(narrow).toMatch(/\.picker select \{[^}]*flex:\s*0 1 auto[^}]*min-width:\s*0/)
  })

  it('small phones drop the indent under the title, after the narrow rules so it wins', () => {
    const small = block('@media (max-width: 480px)')
    expect(small).toMatch(/\.pickers \{\s*padding-left:\s*0;?\s*\}/)
    expect(css.indexOf('@media (max-width: 480px)')).toBeGreaterThan(css.indexOf('@media (max-width: 899.98px)'))
  })
})

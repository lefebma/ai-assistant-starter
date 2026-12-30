import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Side safe areas (ADO #229, an iPhone Duo screenshot 2026-12-29): held sideways,
// the open iPhone Duo puts its status band (time, Wi-Fi, call pill) down one side,
// and a sideways iPhone puts the camera there. The chat header ran under it and the
// band covered the Effort picker. The rows you tap now keep clear of whichever side
// the chat column touches.
const css = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app'), 'app.css'), 'utf-8')
const flat = css.replace(/\s+/g, ' ')
const narrow = flat.slice(flat.indexOf('@media (max-width: 899.98px)'), flat.indexOf('@media (max-width: 480px)'))

describe('web app side safe areas', () => {
  it('the chat column takes the right inset only while it touches the right edge', () => {
    expect(flat).toContain('.centre { --edge-l: 0px; --edge-r: env(safe-area-inset-right); }')
    expect(flat).toContain('.shell.files-open .centre { --edge-r: 0px; }')
    expect(flat).toContain('.shell.left-collapsed .centre { --edge-l: env(safe-area-inset-left); }')
  })

  it('on a narrow screen the side panels float, so the chat column touches both edges', () => {
    expect(narrow).toContain('.centre, .shell.files-open .centre { --edge-l: env(safe-area-inset-left); --edge-r: env(safe-area-inset-right); }')
  })

  it('the header, messages, composer and file viewer header pad by the edge, wide and narrow', () => {
    // On the open Duo the chat column (about 610pt) is narrower than the 760px message
    // column, so the messages run edge to edge and need the inset too.
    expect(flat).toContain('.messages { flex: 1; overflow-y: auto; padding: 24px calc(16px + var(--edge-r)) 12px calc(16px + var(--edge-l));')
    expect(flat).toMatch(/\.chat-head \{[^}]*padding: 10px calc\(16px \+ var\(--edge-r\)\) 10px calc\(16px \+ var\(--edge-l\)\);/)
    expect(flat).toContain('.composer { padding: 6px calc(16px + var(--edge-r)) calc(12px + env(safe-area-inset-bottom)) calc(16px + var(--edge-l)); }')
    expect(flat).toMatch(/\.preview-head \{[^}]*padding: 10px calc\(16px \+ var\(--edge-r\)\) 10px calc\(16px \+ var\(--edge-l\)\);/)
    expect(narrow).toContain('padding: 8px calc(10px + var(--edge-r)) 8px calc(10px + var(--edge-l));')
    expect(narrow).toContain('.composer { padding-left: calc(10px + var(--edge-l)); padding-right: calc(10px + var(--edge-r)); }')
    expect(narrow).toContain('.messages { padding: 16px calc(12px + var(--edge-r)) 8px calc(12px + var(--edge-l)); }')
  })

  it('a shut files panel keeps no room for the band, so the wide page never runs past the screen', () => {
    // An iPhone Duo screenshot 2026-12-30: in its zero-width grid column the shut files
    // panel still padded itself by the right inset (84pt) plus its 1px border, so the
    // page measured 1036px on a 951px screen and iOS shrank the Home Screen app to 92%,
    // boxed in. The drawer on a narrow screen keeps its inset (outside this rule's media).
    const wide = flat.slice(flat.indexOf('@media (min-width: 900px) { .shell:not(.files-open) .panel-right'))
    expect(wide).toMatch(/^@media \(min-width: 900px\) \{ \.shell:not\(\.files-open\) \.panel-right \{ padding-right: 0; border-left: 0; overflow: hidden; \} \}/)
  })

  it('the update banner and tip card (buttons at the right end) and the file viewer text pad by the edge too', () => {
    expect(flat).toMatch(/\.banner \{[^}]*padding: 9px calc\(16px \+ var\(--edge-r\)\) 9px calc\(16px \+ var\(--edge-l\)\);/)
    expect(flat).toContain('.preview-body { flex: 1; min-height: 0; overflow: auto; padding: 16px calc(16px + var(--edge-r)) 16px calc(16px + var(--edge-l)); }')
    // The tip card sits between the banner and the header, Got it and Not for me at its right end.
    expect(flat).toMatch(/\.tip-card \{[^}]*padding: 8px calc\(16px \+ var\(--edge-r\)\) 8px calc\(16px \+ var\(--edge-l\)\);/)
  })
})

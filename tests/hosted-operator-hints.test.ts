/**
 * Card #308 final review M3: the /voice and /app operator hints. A box still on
 * the old layout cannot run enable-teams (it refuses a tree the assistant can
 * write), so the hint says to move it first.
 */
import { describe, expect, it } from 'vitest'
import { enableTeamsHint } from '../src/hosted/operator-hints.js'

describe('enableTeamsHint', () => {
  it('on the locked layout gives the /opt/havn command', () => {
    expect(enableTeamsHint('--voice', true)).toEqual([
      'Operator: as havn-admin, run',
      '  sudo node /opt/havn/dist/scripts/hosted/enable-teams.js <hostname> --voice',
    ])
  })
  it('on the old layout says to move the box first', () => {
    expect(enableTeamsHint('--web', false)).toEqual([
      'Operator: move the box first (npm run move-to-opt -- <host>), then as havn-admin run',
      '  sudo node /opt/havn/dist/scripts/hosted/enable-teams.js <hostname> --web',
    ])
  })
})

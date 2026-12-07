import { describe, it, expect } from 'vitest'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { claudeProjectDirName, claudeProjectDir } from '../src/infra/claude-project-dir.js'

describe('claudeProjectDirName', () => {
  it('keeps the leading dash Claude Code puts on an absolute path', () => {
    expect(claudeProjectDirName('/opt/havn')).toBe('-opt-havn')
    expect(claudeProjectDirName('/home/havn/havn')).toBe('-home-havn-havn')
  })

  it('turns every non-alphanumeric character into a dash, as Claude Code does', () => {
    expect(claudeProjectDirName('/Users/jo.smith/My Assistant_v2')).toBe('-Users-jo-smith-My-Assistant-v2')
  })

  it('builds the folder under ~/.claude/projects', () => {
    expect(claudeProjectDir('/opt/havn')).toBe(join(homedir(), '.claude', 'projects', '-opt-havn'))
  })
})

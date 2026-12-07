import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * The folder name Claude Code gives a working directory under
 * ~/.claude/projects: every character that is not a letter or digit becomes
 * a dash, so /opt/havn is -opt-havn (the leading dash stays) and
 * /home/havn/havn is -home-havn-havn. Automemory, dreaming and the cockpit
 * usage view all build the path through here, so none of them can drift.
 * (deploy/root/havn-root.mjs keeps its own copy of the rule; change both.)
 */
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/** Absolute path of Claude Code's per-project folder for `cwd`. */
export function claudeProjectDir(cwd: string): string {
  return join(homedir(), '.claude', 'projects', claudeProjectDirName(cwd))
}

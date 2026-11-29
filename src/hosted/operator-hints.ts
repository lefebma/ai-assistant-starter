/**
 * Operator hints the bot prints when a page needs enable-teams. The command is
 * always the root-owned /opt/havn copy; a box still on the old layout must be
 * moved first, since enable-teams refuses a tree the assistant can write.
 */
import { onLockedLayout } from './layout.js'

export function enableTeamsHint(flag: '--voice' | '--web', locked: boolean = onLockedLayout()): string[] {
  return [
    locked
      ? 'Operator: as havn-admin, run'
      : 'Operator: move the box first (npm run move-to-opt -- <host>), then as havn-admin run',
    `  sudo node /opt/havn/dist/scripts/hosted/enable-teams.js <hostname> ${flag}`,
  ]
}

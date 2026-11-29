/**
 * Card #308, Task 11 (release blocker B-T11): on a moved or new box,
 * /home/havn/havn is a link the assistant owns and can repoint. Nothing root
 * runs may go through it. This renders every root-run command and script the
 * repo builds for the locked layout and checks that none names it.
 *
 * Two root steps name it on purpose, and are checked to do no more than look
 * at the link itself (lstat, readlink), never follow, run or write it:
 * cloud-init's link check and move-to-opt's final check. Operator scripts
 * decide the layout from root-owned state only (LAYOUT_PROBE).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as root from '../deploy/root/havn-root.mjs'
import { SETUP as AUDIT_SETUP } from '../scripts/hosted/enable-audit.js'
import { PROVE, setupScript } from '../scripts/hosted/enable-egress.js'
import { CHECK as LOCK_CHECK, LOCK } from '../scripts/hosted/lock-box.js'
import { BOOTSTRAP, CHECK as MOVE_CHECK, UNDO } from '../scripts/hosted/move-to-opt.js'
import { movedEnvScript } from '../scripts/hosted/witness-token.js'
import { LAYOUT_PROBE } from '../scripts/hosted/box-ssh.js'
import { lockedEnvScript } from '../scripts/hosted/maps-token.js'
import { stage1 as splitAdminStage1 } from '../scripts/hosted/split-admin.js'
import { enableSetup, type SetupDeps } from '../scripts/hosted/enable-setup.js'
import { enableTeams, type TeamsDeps } from '../scripts/hosted/enable-teams.js'
import { renderCloudInit } from '../src/deploy/cloud-init.js'
import { enableSetupCommand } from '../src/deploy/provision.js'
import { buildHandoffPath, buildHandoffService, buildSetupUnit } from '../src/deploy/setup-edge.js'
import { LOCKED_ROOT } from '../src/hosted/layout.js'

const REPO = join(__dirname, '..')
const OLD = /\/home\/havn\/havn\b/
const rootStat = () => ({ uid: 0, mode: 0o040755, isSymbolicLink: () => false })

/** What enable-setup and enable-teams run and write as root on the locked layout. */
function scriptOps(): string[] {
  const ops: string[] = []
  const common = {
    uid: () => 0,
    root: LOCKED_ROOT,
    locked: true,
    treeStat: rootStat,
    run: (cmd: string, args: string[]) => { ops.push([cmd, ...args].join(' ')) },
    installed: () => true,
    caddyVersion: () => 'v2.7.6',
    mkdirp: (p: string) => { ops.push(`mkdir ${p}`) },
    write: (p: string, content: string) => { ops.push(`write ${p}\n${content}`) },
    log: () => {},
    error: (m: string) => { throw new Error(m) },
  }
  const setup: SetupDeps = {
    ...common,
    output: (cmd, args, cwd) => { ops.push(`${[cmd, ...args].join(' ')} (cwd ${cwd})`); return 'https://x.example/setup#t=1\n' },
    exists: () => false,
    havnDataDir: (p) => { ops.push(`datadir ${p}`) },
  }
  expect(enableSetup(['box.example'], setup)).toBe(0)
  const teams: TeamsDeps = {
    ...common,
    readFile: (p) => { ops.push(`read ${p}`); return 'TELEGRAM_BOT_TOKEN=1:a\n' },
    envSet: (lines) => { ops.push(`env-set ${lines.map((l) => l.split('=')[0]).join(' ')}`); return true },
    token: () => 'f'.repeat(64),
  }
  expect(enableTeams(['box.example', '--voice', '--web'], teams)).toBe(0)
  return ops
}

/** `sudo ...` lines in the operator docs and the bot's help text. */
function operatorSudoLines(): string[] {
  const files = [
    ...readdirSync(join(REPO, 'docs')).filter((f) => f.endsWith('.md')).map((f) => join(REPO, 'docs', f)),
    join(REPO, 'README.md'),
    join(REPO, 'src', 'bot.ts'),
  ]
  return files.flatMap((f) => readFileSync(f, 'utf-8').split('\n').filter((l) => /\bsudo\b[^\n]*\bnode\b/.test(l)).map((l) => `${f}: ${l.trim()}`))
}

describe('no root command for the locked layout goes through /home/havn/havn', () => {
  const cloudInit = renderCloudInit(
    readFileSync(join(REPO, 'deploy', 'cloud-init.yaml.template'), 'utf-8'),
    readFileSync(join(REPO, 'deploy', 'havn.service.template'), 'utf-8'),
    { hostName: 'havn-testclient', timezone: 'America/Toronto', sshPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleEx0 op@laptop' },
  )

  const rendered: Record<string, string> = {
    'provision: enable-setup over ssh': enableSetupCommand('box.example'),
    'enable-setup and enable-teams, as run': scriptOps().join('\n'),
    'setup units': [buildSetupUnit(LOCKED_ROOT), buildHandoffPath(LOCKED_ROOT), buildHandoffService(LOCKED_ROOT, true)].join('\n'),
    'root tool: units, drop-ins, logrotate': [...Object.values(root.SETUP_UNITS_LOCKED), root.JOURNAL_DROPIN, root.EGRESS_DROPIN, root.LOGROTATE_LOCKED].join('\n'),
    'enable-egress setup': setupScript(null, null),
    'enable-egress --prove': PROVE,
    'lock-box': `${LOCK}\n${LOCK_CHECK}`,
    'enable-audit': AUDIT_SETUP,
    'move-to-opt bootstrap and undo': `${BOOTSTRAP}\n${UNDO}`,
    'witness-token, moved box': movedEnvScript('https://w.example', 'tok'),
    'the layout probe': LAYOUT_PROBE,
    'maps-token, locked box': lockedEnvScript('https://m.example'),
    'split-admin stage 1': splitAdminStage1('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleEx0 op@laptop'),
    'cloud-init root steps, apart from its link check': cloudInit.split('\n').filter((l) => !/^\s*test -L \/home\/havn\/havn \|\|/.test(l)).join('\n'),
    'operator docs and help text: sudo node': operatorSudoLines().join('\n'),
  }

  for (const [name, text] of Object.entries(rendered)) {
    it(name, () => {
      expect(text.length).toBeGreaterThan(0)
      const hits = text.split('\n').filter((l) => OLD.test(l))
      expect(hits, name).toEqual([])
    })
  }

  it('the help text and docs give the /opt/havn command', () => {
    const lines = operatorSudoLines()
    expect(lines.some((l) => l.includes('sudo node /opt/havn/dist/scripts/hosted/enable-teams.js'))).toBe(true)
    expect(lines.some((l) => l.includes('sudo node /opt/havn/dist/scripts/hosted/enable-setup.js'))).toBe(true)
  })

  it('the two steps that name the link only look at it', () => {
    const named = MOVE_CHECK.split('\n').filter((l) => OLD.test(l))
    expect(named.length).toBeGreaterThan(0)
    for (const l of named) expect(l).toMatch(/^(l=\$\(readlink \/home\/havn\/havn 2>\/dev\/null \|\| true\)|if \[ "\$l" = \/opt\/havn \]; then echo "\/home\/havn\/havn: )/)
    const ci = cloudInit.split('\n').filter((l) => OLD.test(l))
    expect(ci.length).toBe(1)
    expect(ci[0]).toMatch(/^\s*test -L \/home\/havn\/havn \|\| \{ echo/)
  })
})

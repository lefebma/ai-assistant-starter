/**
 * Card #308, Task 11 (release blocker B-T11): on a moved or new box,
 * /home/havn/havn is a link the assistant owns and can repoint, and
 * everything under /home/havn is the assistant's. Nothing root runs may go
 * through it, and no root command may name relative code (from a havn-owned
 * cwd it would run havn's files as root).
 *
 * Exhaustive by construction:
 * - every scripts/hosted/*.ts that mentions sudo is either rendered below or
 *   exempt with a reason, so a new root script fails this test until it is
 *   covered;
 * - every `sudo ... node` in a tracked *.md file and in any line of scripts/
 *   and src/deploy/ names absolute root-owned code (/opt/havn/dist/ or
 *   /usr/local/lib/havn/), or is allowlisted with a reason;
 * - every rendered root script is free of /home/havn and ~havn, apart from
 *   the two lines that only look at the link (lstat, readlink).
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as root from '../deploy/root/havn-root.mjs'
import { EGRESSD_PY, EGRESSD_UNIT, JOIN_PY } from '../scripts/hosted/egress-helper.js'
import { PROVE as AUDIT_PROVE, SETUP as AUDIT_SETUP } from '../scripts/hosted/enable-audit.js'
import { PROVE, setupScript } from '../scripts/hosted/enable-egress.js'
import { CHECK as LOCK_CHECK, LOCK } from '../scripts/hosted/lock-box.js'
import { BOOTSTRAP, CHECK as MOVE_CHECK, UNDO } from '../scripts/hosted/move-to-opt.js'
import { bootstrapCommand } from '../scripts/hosted/new-witness.js'
import { movedEnvScript } from '../scripts/hosted/witness-token.js'
import { asHavnArgs, LAYOUT_PROBE } from '../scripts/hosted/box-ssh.js'
import { connectScript, lockedEnvScript } from '../scripts/hosted/maps-token.js'
import { checkScript, relayScript } from '../scripts/hosted/relay-box.js'
import { STAGE3, stage1 as splitAdminStage1 } from '../scripts/hosted/split-admin.js'
import { enableSetup, type SetupDeps } from '../scripts/hosted/enable-setup.js'
import { enableTeams, type TeamsDeps } from '../scripts/hosted/enable-teams.js'
import { DEFAULT_INSTALL_DIR, renderCloudInit } from '../src/deploy/cloud-init.js'
import { enableSetupCommand } from '../src/deploy/provision.js'
import { buildHandoffPath, buildHandoffService, buildSetupUnit } from '../src/deploy/setup-edge.js'
import { LOCKED_ROOT } from '../src/hosted/layout.js'

const REPO = join(__dirname, '..')
/** Any havn-owned path: /home/havn itself or below it (not /home/havn-admin), or ~havn. */
const HAVN_PATH = /\/home\/havn(?![\w-])|~havn(?![\w-])/
const OLD_TREE = /\/home\/havn\/havn\b/
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleEx0 op@laptop'
const rootStat = () => ({ uid: 0, mode: 0o040755, isSymbolicLink: () => false })

/** What enable-setup and enable-teams run as root on the locked layout (written files by path; their content is below). */
function scriptOps(): { ops: string[]; written: string[] } {
  const ops: string[] = []
  const written: string[] = []
  const common = {
    uid: () => 0,
    root: LOCKED_ROOT,
    locked: true,
    treeStat: rootStat,
    run: (cmd: string, args: string[]) => { ops.push([cmd, ...args].join(' ')) },
    installed: () => true,
    caddyVersion: () => 'v2.7.6',
    mkdirp: (p: string) => { ops.push(`mkdir ${p}`) },
    write: (p: string, content: string) => { ops.push(`write ${p}`); written.push(content) },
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
  return { ops, written }
}

const cloudInit = renderCloudInit(
  readFileSync(join(REPO, 'deploy', 'cloud-init.yaml.template'), 'utf-8'),
  readFileSync(join(REPO, 'deploy', 'havn.service.template'), 'utf-8'),
  { hostName: 'havn-testclient', timezone: 'America/Toronto', sshPublicKey: KEY },
)
const ops = scriptOps()

/** Scripts and command lines root runs, for the locked layout, rendered. */
const ROOT_SCRIPTS: Record<string, string> = {
  'provision: enable-setup over ssh': enableSetupCommand('box.example'),
  'enable-setup and enable-teams, as run': ops.ops.join('\n'),
  'enable-egress setup and the egress helper': [setupScript(null, null), EGRESSD_PY, JOIN_PY, EGRESSD_UNIT].join('\n'),
  'enable-egress --prove': PROVE,
  'lock-box': `${LOCK}\n${LOCK_CHECK}`,
  'enable-audit setup': AUDIT_SETUP,
  'move-to-opt bootstrap, check and undo': `${BOOTSTRAP}\n${MOVE_CHECK}\n${UNDO}`,
  'the layout probe': LAYOUT_PROBE,
  'new-witness, fresh box': (['probe', 'stage', 'verify', 'seal'] as const).map(step => bootstrapCommand('havn-alpha', step)).join('\n'),
  'witness-token, locked box': movedEnvScript('https://w.example', 'tok'),
  'maps-token, locked box': lockedEnvScript('https://m.example'),
  'split-admin stages 1 and 3': `${splitAdminStage1(KEY)}\n${STAGE3}`,
}

/**
 * Lines that name the link on purpose, and only look at it. Each is matched
 * whole, so a change to what it does fails the test.
 */
const LINK_LOOKS: RegExp[] = [
  /^l=\$\(readlink \/home\/havn\/havn 2>\/dev\/null \|\| true\)$/,
  /^if \[ "\$l" = \/opt\/havn \]; then echo "\/home\/havn\/havn: links to \/opt\/havn"; else echo "\/home\/havn\/havn: NOT a link to \/opt\/havn"; fi$/,
  // PROVE only tests that these do not exist (C1); the loop body is [ -e ] / [ -L ] and an echo.
  /^for d in \/home\/havn\/\.node_modules \/home\/havn\/\.node_libraries; do$/,
]

/** Units and files root writes that run as havn (User=havn), where havn's home is expected. */
const AS_HAVN_FILES: Record<string, string> = {
  'setup units': [buildSetupUnit(LOCKED_ROOT), buildHandoffPath(LOCKED_ROOT), buildHandoffService(LOCKED_ROOT, true)].join('\n'),
  'root tool: units, drop-ins, logrotate': [...Object.values(root.SETUP_UNITS_LOCKED), root.JOURNAL_DROPIN, root.EGRESS_DROPIN, root.LOGROTATE_LOCKED].join('\n'),
  'files enable-setup and enable-teams write': ops.written.join('\n'),
}

/** Scripts run as havn (never root), from the operator's machine. */
const AS_HAVN_SCRIPTS: Record<string, string> = {
  'box-ssh: the havn login': asHavnArgs('box').join(' '),
  'enable-audit prove (as havn)': AUDIT_PROVE,
  'maps-token vault write (as havn)': connectScript('https://m.example', 'tok'),
  'relay-box vault write and check (as havn)': `${relayScript('https://r.example', 'havn-x', 'k')}\n${checkScript()}`,
}

/** Every scripts/hosted file that mentions sudo, and where it is covered (or why it needs no rendering). */
const HOSTED_SUDO_FILES: Record<string, string> = {
  'box-ssh.ts': 'covered: the havn login and the layout probe',
  'egress-helper.ts': 'covered: helper scripts; sudo appears only in the WRITABLE_TREE message',
  'enable-audit.ts': 'covered: setup (root) and prove (as havn)',
  'enable-egress.ts': 'covered: setup and prove',
  'enable-setup.ts': 'covered: run with recording deps',
  'enable-teams.ts': 'covered: run with recording deps',
  'lock-box.ts': 'covered: lock and check',
  'maps-token.ts': 'covered: locked env script (root) and vault write (as havn)',
  'move-to-opt.ts': 'covered: bootstrap, check, undo',
  'provision.ts': 'exempt: only prints a hint (sudo -u havn -H bash); its root step is src/deploy/provision.ts enableSetupCommand',
  'relay-box.ts': 'covered: vault write and check run as havn; its printed hints are in the sudo node scan',
  'split-admin.ts': 'covered: stages 1 and 3',
  'new-witness.ts': 'covered: all four root-owned bootstrap commands and the rendered cloud-init helper',
  'witness-token.ts': 'covered: locked env script; the old-layout write runs as havn',
}

/** `sudo ... node` that names something other than /opt/havn/dist or /usr/local/lib/havn, and why that is fine. */
const SUDO_NODE_ALLOW: Array<{ match: RegExp; why: string }> = [
  { match: /^CHANGELOG\.md:/, why: 'release history, not instructions' },
  { match: /^docs\/superpowers\//, why: 'plans and specs as written at the time, not instructions' },
  { match: /^docs\/HOSTED-VPS\.md:.*sudo node \/opt\/havn\/node_modules\/playwright-core\/cli\.js install-deps chromium/, why: 'root-owned release code in /opt/havn; residual R23 (first-boot install-deps), for moved boxes only' },
]
/** The same root-owned code as /opt/havn/dist/, spelled through the constant. */
const ABSOLUTE_ROOT_CODE = /sudo\b[^\n]*?\bnode\s+(\/opt\/havn\/dist\/|\$\{(LOCKED_ROOT|DEFAULT_INSTALL_DIR)\}\/dist\/|\/usr\/local\/lib\/havn\/)/
const SUDO_NODE = /\bsudo\b[^\n]*?\bnode\b/
/** `sudo -u havn ...` runs as havn, not root: its relative paths are havn's own. */
const AS_HAVN_SUDO = /\bsudo\s+(?:-\S+\s+)*-u\s+havn\b/

function trackedFiles(pattern: string): string[] {
  return execFileSync('git', ['ls-files', pattern], { cwd: REPO, encoding: 'utf-8' }).split('\n').filter(Boolean)
}
function tsFilesUnder(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const n of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, n.name)
      if (n.isDirectory()) walk(p)
      else if (n.name.endsWith('.ts')) out.push(relative(REPO, p))
    }
  }
  walk(join(REPO, dir))
  return out
}

describe('root commands for the locked layout never touch a havn-owned path', () => {
  it('constants that stand for /opt/havn are /opt/havn', () => {
    expect(LOCKED_ROOT).toBe('/opt/havn')
    expect(DEFAULT_INSTALL_DIR).toBe('/opt/havn')
  })

  for (const [name, text] of Object.entries(ROOT_SCRIPTS)) {
    it(`root: ${name}`, () => {
      expect(text.length).toBeGreaterThan(0)
      const hits = text.split('\n').map((l) => l.trim()).filter((l) => HAVN_PATH.test(l) && !LINK_LOOKS.some((r) => r.test(l)))
      expect(hits, name).toEqual([])
    })
  }

  it('root: cloud-init, apart from its link check', () => {
    const hits = cloudInit.split('\n').map((l) => l.trim()).filter((l) => OLD_TREE.test(l))
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatch(/^test -L \/home\/havn\/havn \|\| \{ echo "havn-provision: \/home\/havn\/havn is not a link to \/opt\/havn"; exit 1; \}$/)
  })

  for (const [name, text] of Object.entries({ ...AS_HAVN_FILES, ...AS_HAVN_SCRIPTS })) {
    it(`as havn: ${name} never names the old tree`, () => {
      expect(text.split('\n').filter((l) => OLD_TREE.test(l)), name).toEqual([])
    })
  }

  it('every scripts/hosted file that uses sudo is covered or exempt with a reason', () => {
    const withSudo = readdirSync(join(REPO, 'scripts', 'hosted'))
      .filter((f) => f.endsWith('.ts') && /\bsudo\b/.test(readFileSync(join(REPO, 'scripts', 'hosted', f), 'utf-8')))
      .sort()
    expect(withSudo).toEqual(Object.keys(HOSTED_SUDO_FILES).sort())
    for (const why of Object.values(HOSTED_SUDO_FILES)) expect(why).toMatch(/^(covered|exempt): \S/)
  })

  it('every `sudo ... node` in docs, scripts and src/deploy names absolute root-owned code', () => {
    const files = [...trackedFiles('*.md'), ...tsFilesUnder('scripts'), ...tsFilesUnder('src/deploy'), 'src/bot.ts']
    expect(files.length).toBeGreaterThan(20)
    const bad: string[] = []
    let seen = 0
    for (const f of files) {
      readFileSync(join(REPO, f), 'utf-8').split('\n').forEach((line, i) => {
        if (!SUDO_NODE.test(line) || AS_HAVN_SUDO.test(line)) return
        seen++
        const at = `${f}:${i + 1}: ${line.trim()}`
        if (ABSOLUTE_ROOT_CODE.test(line) || SUDO_NODE_ALLOW.some((a) => a.match.test(at))) return
        bad.push(at)
      })
    }
    expect(seen).toBeGreaterThan(5)
    expect(bad).toEqual([])
  })

  it('the help text and docs give the /opt/havn commands', () => {
    const all = [...trackedFiles('docs/*.md'), 'src/bot.ts', 'scripts/hosted/relay-box.ts'].map((f) => readFileSync(join(REPO, f), 'utf-8')).join('\n')
    expect(all).toContain('sudo node /opt/havn/dist/scripts/hosted/enable-teams.js')
    expect(all).toContain('sudo node /opt/havn/dist/scripts/hosted/enable-setup.js')
  })

  it('no doc has root change ownership, modes or files under /home/havn', () => {
    const bad: string[] = []
    for (const f of trackedFiles('*.md').filter((x) => !/^CHANGELOG\.md$|^docs\/superpowers\//.test(x))) {
      readFileSync(join(REPO, f), 'utf-8').split('\n').forEach((line, i) => {
        if (/\bsudo\b(?!\s+-u\s+havn)[^\n]*\b(chown|chmod|rm|install|cp|mv|tee|ln|truncate)\b[^\n]*\/home\/havn(?![\w-])/.test(line)) bad.push(`${f}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(bad).toEqual([])
  })
})

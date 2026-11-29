/**
 * Card #308, Task 10: `npm run move-to-opt -- <host>`, the operator side of
 * moving an existing box to /opt/havn. ssh is faked; the bootstrap text is
 * checked as text and with `bash -n`.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BOOTSTRAP, BUSY, CHECK, EXIT_BUSY, UNDO, WRAPPER, WRAPPER_TARGET, bootstrap, moveToOpt, type Ssh } from '../scripts/hosted/move-to-opt.js'
import * as root from '../deploy/root/havn-root.mjs'
import { PROVE } from '../scripts/hosted/enable-egress.js'
import { CHECK as LOCK_CHECK } from '../scripts/hosted/lock-box.js'
import { FETCH_ROOT_TOOL, renderTemplate } from '../src/deploy/cloud-init.js'

const REPO = join(__dirname, '..')

describe('the bootstrap', () => {
  it('downloads the latest release, checks it, and never runs the old tree', () => {
    expect(BOOTSTRAP).toContain('sha256sum -c')
    expect(BOOTSTRAP).toContain('/releases/latest/download/havn-src.tar.gz')
    expect(BOOTSTRAP).not.toContain('/home/havn/havn/dist')
    expect(BOOTSTRAP).not.toMatch(/\/home\/havn\/havn\b/)
  })

  it('fetch_root_tool keeps its variables to itself (M5)', () => {
    expect(FETCH_ROOT_TOOL).toContain('  local boot tool ver\n')
    const r = spawnSync('bash', ['-c', `ver=keep; boot=keep; tool=keep\n${FETCH_ROOT_TOOL.replace(/^TAR=.*$/m, 'TAR=file:///nonexistent')}\nfetch_root_tool; echo "$ver $boot $tool"`], { encoding: 'utf-8' })
    expect(r.stdout.trim().split('\n').pop()).toBe('keep keep keep')
  })

  it('reuses the exact fetch_root_tool that cloud-init runs', () => {
    expect(BOOTSTRAP).toContain(FETCH_ROOT_TOOL)
    const ci = renderTemplate(readFileSync(join(REPO, 'deploy', 'cloud-init.yaml.template'), 'utf-8'), { FETCH_ROOT_TOOL }).text
    const indented = FETCH_ROOT_TOOL.split('\n').map((l) => `      ${l}`).join('\n')
    expect(ci).toContain(indented)
  })

  it('is valid bash, installs a two-line wrapper behind the link and runs it', () => {
    expect(spawnSync('bash', ['-n', '-c', BOOTSTRAP]).status).toBe(0)
    const wrapper = /printf '([^']*)' > /.exec(BOOTSTRAP)![1].replace(/\\n/g, '\n')
    expect(wrapper).toBe('#!/bin/sh\nexec /usr/bin/node /usr/local/lib/havn/havn-root.mjs move "$@"\n')
    expect(wrapper.trimEnd().split('\n')).toHaveLength(2)
    expect(BOOTSTRAP).toContain(`ln -sfn ${WRAPPER_TARGET} ${WRAPPER}`)
    // Run as its own unit, so a dropped ssh cannot stop it; output from its journal.
    // Its own /tmp, and files it makes are not group or world writable (M1).
    expect(BOOTSTRAP).toContain(`systemd-run --unit="$UNIT" --collect --wait --quiet -p StandardOutput=journal -p StandardError=journal -p PrivateTmp=yes -p UMask=0022 ${WRAPPER} || rc=$?`)
    expect(BOOTSTRAP).toContain('journalctl -u "$UNIT" -o cat --no-pager')
    expect(BOOTSTRAP.trimEnd().split('\n').pop()).toBe('exit "$rc"')
    // Always systemd-run (Ubuntu 24.04, systemd 255): no probe, no direct fallback.
    expect(BOOTSTRAP).not.toContain('--help')
    expect(BOOTSTRAP.match(/havn-move-to-opt/g)!.length).toBe(2)
    expect(UNDO).toBe(`sudo -n ${WRAPPER} --undo`)
    // A download that is not ready yet changes nothing and says so.
    expect(BOOTSTRAP).toMatch(/"\$rc" -eq 75 \][^\n]*exit 75/)
  })

  it('the final check needs the service active and the link on /opt/havn', () => {
    expect(spawnSync('bash', ['-n', '-c', CHECK]).status).toBe(0)
    expect(CHECK).toContain('systemctl is-active havn')
    expect(CHECK).toContain('readlink /home/havn/havn')
    expect(CHECK).toContain('/opt/havn')
    expect(CHECK).toContain('systemctl show -p WorkingDirectory --value havn')
    expect(CHECK).toMatch(/\[ "\$a" = active \] && \[ "\$w" = \/opt\/havn \] && \[ "\$l" = \/opt\/havn \] && echo MOVE_OK/)
  })

  it('passes --keep-roles through only when asked', () => {
    expect(BOOTSTRAP).not.toContain('--keep-roles')
    const k = bootstrap({ keepRoles: true })
    expect(k).toContain(`${WRAPPER} --keep-roles || rc=$?`)
    expect(spawnSync('bash', ['-n', '-c', k]).status).toBe(0)
  })
})

type Step = { user: string; command: string; stdin?: string }

/** A fake ssh: each step answers by what it is. */
function fakeSsh(answers: Partial<Record<'sudo' | 'lock' | 'prove' | 'move' | 'check' | 'undo', Array<{ ok: boolean; code?: number; out?: string }>>>) {
  const steps: Step[] = []
  const kind = (command: string, stdin?: string) => {
    if (command === 'sudo -n true') return 'sudo'
    if (command === UNDO) return 'undo'
    if (stdin === PROVE) return 'prove'
    if (stdin === LOCK_CHECK) return 'lock'
    if (stdin === BOOTSTRAP || stdin === bootstrap({ keepRoles: true })) return 'move'
    if (stdin === CHECK) return 'check'
    throw new Error(`unexpected ssh: ${command}`)
  }
  const ssh: Ssh = (user, _host, command, stdin) => {
    steps.push({ user, command, stdin })
    const k = kind(command, stdin)
    const list = answers[k] ?? []
    const a = list.length > 1 ? list.shift()! : (list[0] ?? { ok: true })
    const out = a.out ?? (k === 'check' && a.ok ? 'MOVE_OK\n' : k === 'lock' && a.ok ? 'CHECK_OK\n' : '')
    return { ok: a.ok, code: a.code ?? (a.ok ? 0 : 1), out }
  }
  const kinds = () => steps.map((s) => kind(s.command, s.stdin))
  return { ssh, steps, kinds }
}

const quiet = { log: () => {}, warn: () => {}, write: () => {} }

describe('moveToOpt', () => {
  it('checks sudo, proves egress, moves, proves again and checks the result', () => {
    const f = fakeSsh({})
    expect(moveToOpt('box', f.ssh, quiet)).toBe(0)
    expect(f.kinds()).toEqual(['sudo', 'lock', 'prove', 'move', 'prove', 'check'])
    for (const s of f.steps) expect(s.user).toBe('havn-admin')
    for (const s of f.steps.filter((x) => x.stdin)) expect(s.command).toBe('sudo -n bash -s')
  })

  it('stops before anything when havn-admin cannot sudo', () => {
    const f = fakeSsh({ sudo: [{ ok: false }] })
    const warn: string[] = []
    expect(moveToOpt('box', f.ssh, { ...quiet, warn: (m: string) => { warn.push(m) } })).toBe(1)
    expect(f.kinds()).toEqual(['sudo'])
    expect(warn.join('\n')).toMatch(/cannot sudo.*Nothing was changed/)
  })

  it('does not move a box that lock-box has not locked: the check after the move would fail on sshd (card #308)', () => {
    const f = fakeSsh({ lock: [{ ok: true, out: 'FAIL sshd does not deny havn\n' }] })
    const warn: string[] = []
    expect(moveToOpt('box', f.ssh, { ...quiet, warn: (m: string) => { warn.push(m) } })).toBe(1)
    expect(f.kinds()).toEqual(['sudo', 'lock'])
    expect(warn.join('\n')).toMatch(/npm run lock-box -- box.*Nothing was changed/)
  })

  it('does not move a box whose egress does not hold yet', () => {
    const f = fakeSsh({ prove: [{ ok: false }] })
    expect(moveToOpt('box', f.ssh, quiet)).toBe(1)
    expect(f.kinds()).toEqual(['sudo', 'lock', 'prove'])
  })

  it('a failed move is not proven or undone again (the box put itself back)', () => {
    const f = fakeSsh({ move: [{ ok: false, code: 1 }] })
    expect(moveToOpt('box', f.ssh, quiet)).toBe(1)
    expect(f.kinds()).toEqual(['sudo', 'lock', 'prove', 'move'])
  })

  it('a release that is not ready says to try later', () => {
    const f = fakeSsh({ move: [{ ok: false, code: 75 }] })
    const warn: string[] = []
    expect(moveToOpt('box', f.ssh, { ...quiet, warn: (m: string) => { warn.push(m) } })).toBe(75)
    expect(warn.join('\n')).toMatch(/not ready yet.*Nothing was changed/)
  })

  it('a prove that fails after the move undoes it', () => {
    const f = fakeSsh({ prove: [{ ok: true }, { ok: false }] })
    expect(moveToOpt('box', f.ssh, quiet)).toBe(1)
    expect(f.kinds()).toEqual(['sudo', 'lock', 'prove', 'move', 'prove', 'undo'])
  })

  it('a final check that fails undoes the move', () => {
    const f = fakeSsh({ check: [{ ok: true, out: 'havn: failed\n' }] })
    expect(moveToOpt('box', f.ssh, quiet)).toBe(1)
    expect(f.kinds()).toEqual(['sudo', 'lock', 'prove', 'move', 'prove', 'check', 'undo'])
  })

  it('a rerun that finds the box already moved still proves it', () => {
    const f = fakeSsh({ move: [{ ok: true, out: 'Already moved.\n' }] })
    expect(moveToOpt('box', f.ssh, quiet)).toBe(0)
    expect(f.kinds()).toEqual(['sudo', 'lock', 'prove', 'move', 'prove', 'check'])
  })

  it('an already moved box that fails the prove asks the box to undo; a refusal is said plainly', () => {
    const f = fakeSsh({ move: [{ ok: true, out: 'Already moved.\n' }], prove: [{ ok: true }, { ok: false }], undo: [{ ok: false, code: 1 }] })
    const warn: string[] = []
    expect(moveToOpt('box', f.ssh, { ...quiet, warn: (m: string) => { warn.push(m) } })).toBe(1)
    expect(f.kinds()).toEqual(['sudo', 'lock', 'prove', 'move', 'prove', 'undo'])
    expect(warn.join('\n')).toMatch(/was not put back.*two hours.*still runs from \/opt\/havn/)
  })

  it('a dropped connection says the move may still be running, and never claims a put-back', () => {
    for (const at of ['move', 'prove2', 'check'] as const) {
      const f = fakeSsh(at === 'move' ? { move: [{ ok: false, code: 255 }] } : at === 'prove2' ? { prove: [{ ok: true }, { ok: false, code: 255 }] } : { check: [{ ok: false, code: 255 }] })
      const warn: string[] = []
      expect(moveToOpt('box', f.ssh, { ...quiet, warn: (m: string) => { warn.push(m) } }), at).toBe(1)
      expect(warn.join('\n'), at).toContain('Connection lost. The move may still be running on the box. Run move-to-opt again in a few minutes.')
      expect(warn.join('\n'), at).not.toMatch(/put back|Putting/)
      expect(f.kinds(), at).not.toContain('undo')
    }
  })

  it('a move already running on the box is said as such, never as a put-back', () => {
    expect(EXIT_BUSY).toBe(root.EXIT_BUSY)
    expect(BUSY).toBe(root.MOVE_BUSY)
    const f = fakeSsh({ move: [{ ok: false, code: EXIT_BUSY }] })
    const warn: string[] = []
    expect(moveToOpt('box', f.ssh, { ...quiet, warn: (m: string) => { warn.push(m) } })).toBe(EXIT_BUSY)
    expect(warn.join('\n')).toContain('A move is still running on this box. Wait a few minutes and run move-to-opt again.')
    expect(warn.join('\n')).not.toMatch(/put back/)
    expect(f.kinds()).toEqual(['sudo', 'lock', 'prove', 'move'])
  })

  it('sends --keep-roles to the box when asked', () => {
    const f = fakeSsh({})
    expect(moveToOpt('box', f.ssh, quiet, { keepRoles: true })).toBe(0)
    expect(f.steps.find((s) => s.stdin?.includes('havn-move-to-opt --keep-roles'))).toBeTruthy()
  })

  it('passes the box output through and adds no values of its own', () => {
    const f = fakeSsh({ move: [{ ok: true, out: 'Settings dropped (not allowed on the locked layout): NODE_OPTIONS\n' }] })
    const written: string[] = []
    expect(moveToOpt('box', f.ssh, { ...quiet, write: (s: string) => { written.push(s) } })).toBe(0)
    expect(written.join('')).toContain('NODE_OPTIONS')
  })

  it('is wired as npm run move-to-opt', () => {
    const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf-8'))
    expect(pkg.scripts['move-to-opt']).toBe('tsx scripts/hosted/move-to-opt.ts')
  })
})

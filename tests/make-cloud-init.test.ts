import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_INSTALL_DIR,
  buildVars,
  knownTimezones,
  providerCommands,
  renderCloudInit,
  renderTemplate,
  validateSpec,
  validateSshPublicKey,
  type ClientSpec,
} from '../src/deploy/cloud-init.js'
import { parseArgs, resolveSshKey } from '../scripts/make-cloud-init.js'
import { EXIT_NOT_READY, TARBALL_URL, SHA256_URL } from '../deploy/root/havn-root.mjs'
import { spawnSync } from 'node:child_process'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEPLOY = join(ROOT, 'deploy')

const cloudInitTemplate = readFileSync(join(DEPLOY, 'cloud-init.yaml.template'), 'utf-8')
const unitTemplate = readFileSync(join(DEPLOY, 'havn.service.template'), 'utf-8')

/** A key that passes shape validation without being anyone's real key. */
const FAKE_ED25519 = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleEx0 op@laptop'

const SPEC: ClientSpec = {
  hostName: 'havn-testclient',
  timezone: 'America/Toronto',
  sshPublicKey: FAKE_ED25519,
}

describe('validateSpec', () => {
  it('accepts a complete spec', () => {
    expect(validateSpec(SPEC)).toEqual([])
  })

  it('refuses an unknown timezone', () => {
    const problems = validateSpec({ ...SPEC, timezone: 'Mars/OlympusMons' })
    expect(problems.join('\n')).toContain('Mars/OlympusMons')
  })

  it('checks the timezone against the real IANA list', () => {
    expect(knownTimezones()).toContain('America/Toronto')
    expect(knownTimezones()).toContain('UTC')
  })

  it('refuses a hostname with dots or uppercase', () => {
    expect(validateSpec({ ...SPEC, hostName: 'Havn.Client' }).join('\n')).toContain('hostname')
  })

  it('reports every problem at once, not just the first', () => {
    const problems = validateSpec({ ...SPEC, hostName: '', timezone: '', sshPublicKey: '' })
    expect(problems.length).toBeGreaterThanOrEqual(3)
  })
})

describe('validateSshPublicKey', () => {
  it('accepts ed25519 and rsa public keys, with or without comment', () => {
    expect(validateSshPublicKey(FAKE_ED25519)).toBeNull()
    expect(validateSshPublicKey('ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAB')).toBeNull()
  })

  it('names the mistake when handed a private key', () => {
    const err = validateSshPublicKey('-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----')
    expect(err).toContain('PRIVATE')
  })

  it('rejects things that are not keys at all', () => {
    expect(validateSshPublicKey('not-a-key')).not.toBeNull()
    expect(validateSshPublicKey('')).not.toBeNull()
  })
})

describe('renderTemplate', () => {
  it('substitutes and reports nothing unfilled when all vars are present', () => {
    const { text, unfilled } = renderTemplate('a {{X}} b', { X: '1' })
    expect(text).toBe('a 1 b')
    expect(unfilled).toEqual([])
  })

  it('leaves unknown placeholders in place and reports them', () => {
    const { text, unfilled } = renderTemplate('a {{NOT_A_REAL_VAR}} b', {})
    expect(text).toContain('{{NOT_A_REAL_VAR}}')
    expect(unfilled).toEqual(['NOT_A_REAL_VAR'])
  })

  it('indents multi-line values to the placeholder, preserving YAML blocks', () => {
    const { text } = renderTemplate('    {{UNIT}}', { UNIT: '[Unit]\nDescription=x' })
    expect(text).toBe('    [Unit]\n    Description=x')
  })
})

describe('renderCloudInit', () => {
  const rendered = renderCloudInit(cloudInitTemplate, unitTemplate, SPEC)

  it('fills every placeholder', () => {
    expect(rendered).not.toMatch(/\{\{[A-Z_]+\}\}/)
  })

  it('carries the client identity', () => {
    expect(rendered).toContain('hostname: havn-testclient')
    expect(rendered).toContain('timezone: America/Toronto')
    expect(rendered).toContain(FAKE_ED25519)
  })

  it('denies all inbound traffic by default', () => {
    expect(rendered).toContain('ufw default deny incoming')
    expect(rendered).toContain('ufw default allow outgoing')
    expect(rendered).toContain('ufw --force enable')
  })

  it('allows SSH only when Tailscale is not used', () => {
    expect(rendered).toContain('ufw allow OpenSSH')
    expect(rendered).not.toContain('tailscale up')
  })

  it('closes inbound SSH and joins the tailnet when a Tailscale key is given', () => {
    const ts = renderCloudInit(cloudInitTemplate, unitTemplate, {
      ...SPEC,
      tailscaleAuthKey: 'tskey-test-not-real',
    })
    expect(ts).not.toContain('ufw allow OpenSSH')
    expect(ts).toContain('inbound SSH stays closed')
    expect(ts).toContain('tailscale up --auth-key tskey-test-not-real --ssh --hostname havn-testclient')
    // same stdin hazard as the NodeSource installer: run it from a file
    expect(ts).not.toMatch(/install\.sh\s*\|\s*sh/)
    expect(ts).toContain('sh /tmp/tailscale_install.sh')
  })

  it('embeds the systemd unit, indented as a YAML block, disabled by default', () => {
    expect(rendered).toContain('      [Unit]')
    expect(rendered).toContain('      User=havn')
    // always, never on-failure: voluntary clean exits (watchdog, /update,
    // agent-initiated restarts) must respawn too - pilot finding, card #99.
    expect(rendered).toContain('      Restart=always')
    expect(rendered).toContain('      RestartSec=70')
    expect(rendered).toContain('      StartLimitIntervalSec=0')
    expect(rendered).not.toContain('Restart=on-failure')
    // Registered but never enabled: first-run setup is interactive.
    expect(rendered).toContain('systemctl daemon-reload')
    // (The havn sudoers rule names these verbs; only the provision script matters here.)
    expect(rendered.slice(rendered.indexOf('provision.sh'))).not.toMatch(/^\s*systemctl (enable|start) havn/m)
  })

  it('never puts a git clone or a clone credential in the user-data: boxes install the release (card #308)', () => {
    expect(rendered).not.toContain('x-access-token')
    expect(rendered).not.toMatch(/git clone/)
    expect(rendered).not.toMatch(/runuser -u havn -- git clone/)
    expect(rendered).not.toMatch(/runuser -u havn -- bash -lc '[^']*npm (ci|run build)/)
  })

  it('leaves a ready marker and tells the operator what is next', () => {
    expect(rendered).toContain('/etc/update-motd.d/99-havn')
    expect(rendered).toContain('npm run setup')
    expect(rendered).toContain('havn-root.mjs import-env')
    // havn cannot log in (DenyUsers havn): the way in is havn-admin, then sudo -u havn -H (M2).
    const motd = rendered.slice(rendered.indexOf("<<'MOTD'"), rendered.indexOf('      MOTD\n'))
    expect(motd).toContain('Log in as havn-admin')
    expect(motd).toContain("sudo -u havn -H bash -c 'cd /opt/havn && npm run setup'")
    expect(motd).not.toMatch(/As the havn user/)
  })

  it('runs the NodeSource installer from a file, never piped into bash', () => {
    // `curl | bash -` lets any child that reads stdin (debconf's kernel-upgrade
    // dialog, seen on havn-test 2026-08-22) eat the rest of the script, so bash
    // exits 0 early and apt then installs Ubuntu's Node 18 instead of 22.
    expect(rendered).not.toMatch(/setup_22\.x\s*\|\s*bash/)
    expect(rendered).toContain('curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh')
    expect(rendered).toContain('bash /tmp/nodesource_setup.sh')
    expect(rendered).toContain('export DEBIAN_FRONTEND=noninteractive')
  })

  it('fails provisioning loudly if the installed Node is not 22', () => {
    expect(rendered).toContain("node --version | grep -q '^v22\\.' || { echo \"havn-provision: expected Node 22")
  })

  it('switches to the havn user with runuser, not sudo (root is password-expired on Hetzner images)', () => {
    // The MOTD is for the operator logged in as havn-admin, where sudo is the way in.
    const motd = rendered.slice(rendered.indexOf("<<'MOTD'"), rendered.indexOf('      MOTD\n'))
    expect(rendered.replace(motd, '')).not.toMatch(/sudo -u havn/)
    expect(rendered).toContain("runuser -u havn -- bash -lc 'cd /opt/havn && node node_modules/playwright-core/cli.js install chromium'")
  })

  it('installs the browser the Playwright tools drive, after the release, without making it fatal', () => {
    // Without the system libraries every launch died with "Target page,
    // context or browser has been closed" (havn-test, 2026-09-28).
    const deps = 'node /opt/havn/node_modules/playwright-core/cli.js install-deps chromium'
    const browser = "runuser -u havn -- bash -lc 'cd /opt/havn && node node_modules/playwright-core/cli.js install chromium'"
    expect(rendered).toContain(deps)
    expect(rendered).toContain(browser)
    expect(rendered.indexOf(deps)).toBeGreaterThan(rendered.indexOf('havn-root.mjs provision'))
    // Browser automation is optional; a failed download must not stop the box
    // from reaching the ready marker.
    expect(rendered).toMatch(/install-deps chromium \|\| echo "WARNING/)
    expect(rendered).toMatch(/install chromium' \|\| echo "WARNING/)
  })

  it('gives the box swap before the build, since the image ships with none', () => {
    // 1 to 2 GB of RAM and no swap: the kernel kills a process outright
    // instead of paging. Both pilot boxes were found this way, 2026-09-30.
    expect(rendered).toContain('mkswap /swapfile')
    expect(rendered).toContain('swapon /swapfile')
    // Before the release is built (npm ci in the stage), which is itself a memory spike.
    expect(rendered.indexOf('mkswap /swapfile')).toBeLessThan(rendered.indexOf('node /usr/local/lib/havn/havn-root.mjs provision'))
  })

  it('survives a reboot and leaves an existing swap setup alone', () => {
    expect(rendered).toContain('/swapfile none swap sw 0 0')
    expect(rendered).toContain('vm.swappiness=10')
    // An image that already has swap, or a re-run, must not build a second one.
    expect(rendered).toMatch(/swapon --show=NAME --noheadings \| wc -l\)" -eq 0 \] && \[ ! -e \/swapfile \]/)
    expect(rendered).toMatch(/grep -q '\^\/swapfile ' \/etc\/fstab \|\| echo/)
  })

  it('does not let a swap failure stop provisioning', () => {
    // Same rule as the browser: a box without swap still has to finish and
    // reach the ready marker.
    expect(rendered).toMatch(/\) \|\| echo "WARNING: swap setup failed/)
    expect(rendered).toContain('fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile')
  })

  it('rotates the service logs by copy-truncate, as havn', () => {
    expect(rendered).toContain('- path: /etc/logrotate.d/havn')
    expect(rendered).toContain(`/opt/havn/logs/*.log {`)
    // systemd holds the log open in append mode; a rename would orphan it.
    expect(rendered).toMatch(/^\s+copytruncate$/m)
    // Rotating as root in a folder havn can write would let a planted symlink
    // truncate any file on the box.
    expect(rendered).toMatch(/^\s+su havn havn$/m)
    expect(rendered).toMatch(/^\s+rotate 4$/m)
  })

  it('logs the service to the journal, never to a file root opens in havn-owned logs/ (card #308)', () => {
    // systemd opens append: targets as root and follows symlinks.
    expect(unitTemplate).not.toMatch(/Standard(Output|Error)=append:/)
    expect(unitTemplate).toMatch(/^StandardOutput=journal$/m)
    expect(unitTemplate).toMatch(/^StandardError=journal$/m)
    expect(rendered).not.toMatch(/Standard(Output|Error)=append:/)
  })

  it('gives havn no ssh login, so a key a tool adds is useless (card #308)', () => {
    const r = rendered.replace(/\r\n/g, '\n')
    const users = r.slice(r.indexOf('\nusers:\n'), r.indexOf('package_update:'))
    const havn = users.slice(users.indexOf('- name: havn\n'), users.indexOf('- name: havn-admin'))
    expect(havn).not.toContain('ssh_authorized_keys')
    expect(havn).not.toContain('systemd-journal')
    expect(r).toContain('/etc/ssh/sshd_config.d/11-havn-no-login.conf')
    expect(r).toMatch(/^\s+DenyUsers havn$/m)
  })

  it('keeps unattended-upgrades on', () => {
    expect(rendered).toContain('unattended-upgrades')
    expect(rendered).toContain('APT::Periodic::Unattended-Upgrade "1";')
  })

  it('refuses to render with a missing value rather than emitting a broken file', () => {
    expect(() => renderCloudInit(cloudInitTemplate, unitTemplate, { ...SPEC, sshPublicKey: '' })).toThrow(
      /refusing to render/
    )
    expect(() => renderCloudInit(cloudInitTemplate, unitTemplate, { ...SPEC, gitRef: 'feature-x' })).toThrow(/gitRef/)
  })

  it('refuses when a template placeholder has no value at all', () => {
    expect(() => renderCloudInit('#cloud-config\nx: {{NOT_A_REAL_VAR}}', unitTemplate, SPEC)).toThrow(
      /NOT_A_REAL_VAR/
    )
  })
})

describe('the root-owned layout (card #308)', () => {
  const rendered = renderCloudInit(cloudInitTemplate, unitTemplate, SPEC).replace(/\r\n/g, '\n')
  const unit = renderTemplate(unitTemplate, buildVars(SPEC)).text
  const script = rendered.slice(rendered.indexOf('provision.sh'))

  it('installs into /opt/havn by default', () => {
    expect(DEFAULT_INSTALL_DIR).toBe('/opt/havn')
  })

  it('runs the service from root-owned /opt/havn with fixed settings, each line once', () => {
    const lines = [
      'WorkingDirectory=/opt/havn',
      'ExecStart=/usr/bin/node --import /opt/havn/dist/src/hosted/node-paths.js /opt/havn/dist/src/index.js',
      'EnvironmentFile=/etc/havn/havn.env',
      'Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      'Environment=HOME=/home/havn',
      'Environment=GIT_CONFIG_GLOBAL=/etc/havn/gitconfig',
      'Environment=GIT_CONFIG_NOSYSTEM=1',
      'Environment=HAVN_GOG_REAL=/usr/local/bin/gog',
      'NoNewPrivileges=true',
      'StandardOutput=journal',
      'StandardError=journal',
    ]
    const unitLines = unit.split('\n')
    for (const l of lines) expect(unitLines.filter((u) => u === l), l).toHaveLength(1)
    // The same unit is what lands in the user-data.
    for (const l of lines) expect(rendered).toContain(`      ${l}`)
  })

  it('has no optional env file and nothing left of the old havn-owned tree', () => {
    expect(unit).not.toMatch(/EnvironmentFile=-/)
    expect(unit).not.toMatch(/\/home\/havn\/havn/)
    expect(rendered).not.toMatch(/EnvironmentFile=-/)
    // Never a root command inside havn.service (card #307).
    expect(unit).not.toMatch(/^Exec[A-Za-z]*=[-@:!]*\+/m)
  })

  it('makes the build user before anything is built', () => {
    expect(script).toContain('useradd --system --no-create-home --shell /usr/sbin/nologin havn-build')
    expect(script.indexOf('useradd --system')).toBeLessThan(script.indexOf('havn-root.mjs provision'))
  })

  it('takes the root tool from the checked release, not from a clone', () => {
    const base = TARBALL_URL.slice(0, TARBALL_URL.lastIndexOf('/'))
    expect(base).toContain('/releases/latest/download')
    expect(script).toContain(base)
    expect(SHA256_URL).toBe(`${base}/havn-src.tar.gz.sha256`)
    expect(script).toContain(`TAR=${TARBALL_URL}\n`)
    expect(script).toMatch(/curl -fsSL "\$TAR" -o "\$boot\/havn-src\.tar\.gz"/)
    expect(script).toMatch(/curl -fsSL "\$TAR\.sha256" -o "\$boot\/havn-src\.tar\.gz\.sha256"/)
    expect(script).toContain('sha256sum -c havn-src.tar.gz.sha256')
    // Checked before anything comes out of the archive.
    expect(script.indexOf('sha256sum -c')).toBeLessThan(script.indexOf('tar -xzf "$boot/havn-src.tar.gz"'))
    expect(script).toContain('install -m 0644 -o root -g root')
    expect(script).toContain('/usr/local/lib/havn/havn-root.mjs')
  })

  it('extracts the member the release workflow actually writes', () => {
    const wf = readFileSync(join(ROOT, '.github', 'workflows', 'release-assets.yml'), 'utf-8')
    expect(wf).toContain('--prefix=havn-src/')
    expect(script).toContain('havn-src/deploy/root/havn-root.mjs')
  })

  it('installs Node before the root tool runs, and runs provision once', () => {
    expect(script.indexOf('apt-get install -y nodejs')).toBeLessThan(script.indexOf('node /usr/local/lib/havn/havn-root.mjs provision'))
    expect(script.match(/havn-root\.mjs provision/g)).toHaveLength(1)
  })

  it('checks the update units, the ptrace setting and the home link provision leaves', () => {
    expect(script).toContain('havn-update.path')
    expect(script).toContain('havn-recover.service')
    expect(script).toContain('ptrace_scope = 1')
    // A failed ln as havn is only logged by provision; this makes it fail the box.
    expect(script).toMatch(/^\s*test -L \/home\/havn\/havn \|\| \{ echo [^\n]*; exit 1; \}$/m)
  })

  describe('retry loop', () => {
    const start = script.indexOf('provisioned=no')
    const end = script.indexOf('\n', script.indexOf('[ "$provisioned" = yes ]'))
    const loop = script.slice(start, end)

    it('retries only the not-ready exit code, 5 tries 60 seconds apart', () => {
      expect(start).toBeGreaterThan(-1)
      expect(loop).toContain('for try in 1 2 3 4 5; do')
      expect(loop).toContain('sleep 60')
      expect(loop).toContain(`-ne ${EXIT_NOT_READY} ]`)
      expect(EXIT_NOT_READY).toBe(75)
      expect(script).toMatch(/fetch_root_tool\(\) \{[\s\S]*sha256sum -c havn-src\.tar\.gz\.sha256\) \|\| \{ rm -rf "\$boot"; return 75; \}/)
    })

    /** Runs the rendered loop with the download, provision and sleep stubbed. */
    function runLoop(fetchCodes: number[], provisionCodes: number[]) {
      const stubs = [
        'set -euo pipefail',
        `F=(${fetchCodes.join(' ')}); P=(${provisionCodes.join(' ')}); f=0; p=0; s=0`,
        'fetch_root_tool() { local c=${F[$f]:-0}; f=$((f+1)); return $c; }',
        'node() { local c=${P[$p]:-0}; p=$((p+1)); return $c; }',
        'sleep() { s=$((s+1)); }',
        'trap \'echo "fetch=$f provision=$p sleeps=$s"\' EXIT',
        loop,
      ].join('\n')
      const r = spawnSync('bash', ['-c', stubs], { encoding: 'utf-8' })
      return { code: r.status, out: r.stdout }
    }

    it('gets through after two not-ready answers', () => {
      const r = runLoop([0, 0, 0], [75, 75, 0])
      expect(r.code).toBe(0)
      expect(r.out).toContain('fetch=3 provision=3 sleeps=2')
    })

    it('retries a failed download too', () => {
      const r = runLoop([75, 0], [0])
      expect(r.code).toBe(0)
      expect(r.out).toContain('fetch=2 provision=1 sleeps=1')
    })

    it('stops at once on any other failure', () => {
      const r = runLoop([0], [1])
      expect(r.code).toBe(1)
      expect(r.out).toContain('installing the release failed (exit 1)')
      expect(r.out).toContain('fetch=1 provision=1 sleeps=0')
    })

    it('gives up after five tries without a sixth sleep', () => {
      const r = runLoop([75, 75, 75, 75, 75, 75], [])
      expect(r.code).toBe(1)
      expect(r.out).toContain('still not ready after 5 tries')
      expect(r.out).toContain('fetch=5 provision=0 sleeps=4')
    })
  })

  it('builds nothing as havn and runs no app code from a havn-owned tree', () => {
    expect(script).not.toMatch(/runuser -u havn -- git/)
    // Commands only: the swap comment still names npm ci as a memory spike.
    expect(script).not.toMatch(/^\s*[^#\s][^\n]*npm (ci|run build)/m)
    // Only the link check names the old path; nothing runs from inside it.
    expect(script).not.toMatch(/\/home\/havn\/havn\//)
  })
})

describe('spec options a release install cannot honour', () => {
  it('refuses another install dir, repo or ref instead of ignoring it', () => {
    expect(validateSpec({ ...SPEC, installDir: '/home/havn/havn' }).join('\n')).toContain('installDir')
    expect(validateSpec({ ...SPEC, gitRepo: 'someone/fork' }).join('\n')).toContain('gitRepo')
    expect(validateSpec({ ...SPEC, gitRef: 'feature-x' }).join('\n')).toContain('gitRef')
  })

  it('still accepts the defaults spelled out', () => {
    expect(validateSpec({ ...SPEC, installDir: '/opt/havn', gitRef: 'main' })).toEqual([])
  })
})

describe('buildVars SSH toggle', () => {
  it('is the single source of the ufw decision', () => {
    expect(buildVars(SPEC).UFW_SSH_CMD).toBe('ufw allow OpenSSH')
    expect(buildVars({ ...SPEC, tailscaleAuthKey: 'tskey-x' }).UFW_SSH_CMD).toContain('stays closed')
  })
})

describe('provider commands', () => {
  const out = providerCommands('deploy/rendered/havn-testclient.user-data.yaml', 'havn-testclient')

  it('covers all four providers and references the emitted file', () => {
    for (const needle of ['hcloud server create', 'doctl compute droplet create', 'vultr-cli instance create', 'OVH']) {
      expect(out).toContain(needle)
    }
    expect(out).toContain('deploy/rendered/havn-testclient.user-data.yaml')
  })

  it('points provider auth at env vars instead of inline secrets', () => {
    expect(out).toContain('HCLOUD_TOKEN')
    expect(out).toContain('VULTR_API_KEY')
  })
})

describe('shipped templates', () => {
  it('contain no real-looking secrets', () => {
    const secretShapes =
      /(sk-ant-[A-Za-z0-9_-]{8}|ghp_[A-Za-z0-9]{8}|github_pat_[A-Za-z0-9_]{8}|tskey-(auth|api)-[A-Za-z0-9]{4}|xox[bap]-[0-9]|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{20})/
    for (const name of readdirSync(DEPLOY).filter((n) => n.endsWith('.template'))) {
      const text = readFileSync(join(DEPLOY, name), 'utf-8')
      expect(secretShapes.test(text), `${name} looks like it ships a secret`).toBe(false)
    }
  })

  it('every credential is a placeholder, not a value', () => {
    expect(cloudInitTemplate).toContain('{{SSH_PUBLIC_KEY}}')
  })

  // Pilot findings from the first real Hetzner provision (card #99):

  it('extracts gog by locating the binary, not by naming a tar member', () => {
    // Release tarballs prefix members with ./ (./gog); asking tar for the bare
    // member name aborts the whole provision under set -e.
    expect(cloudInitTemplate).not.toMatch(/tar -xzf \S+ -C \S+ gog\b/)
    expect(cloudInitTemplate).toContain('find /tmp/gogcli-extract -type f -name gog')
  })

  it('gives the service user no general sudo, and root work its own login (card #196)', () => {
    // The assistant's shell runs as havn. Anything it can write (~/.bashrc,
    // ~/.ssh/authorized_keys) must not be a path to root.
    // Normalised: a Windows checkout has CRLF line endings.
    const rendered = renderCloudInit(cloudInitTemplate, unitTemplate, SPEC).replace(/\r\n/g, '\n')
    const users = rendered.slice(rendered.indexOf('\nusers:\n'), rendered.indexOf('package_update:'))
    const havn = users.slice(users.indexOf('- name: havn\n'), users.indexOf('- name: havn-admin'))
    const admin = users.slice(users.indexOf('- name: havn-admin'))
    expect(havn).not.toContain('NOPASSWD:ALL')
    expect(havn).not.toMatch(/groups:.*sudo/)
    expect(havn).toContain('NOPASSWD: /usr/bin/systemctl restart havn')
    // Only fixed systemctl verbs: no status (pager escape), no journalctl, no wildcards.
    expect(havn).not.toMatch(/status|journalctl|\*/)
    expect(admin).toContain('sudo: ALL=(ALL) NOPASSWD:ALL')
    expect(admin).toContain(FAKE_ED25519)
    expect(rendered).toContain('chmod 0750 /home/havn-admin')
  })

  it('creates the append-only audit store the app records to (card #196)', async () => {
    const rendered = renderCloudInit(cloudInitTemplate, unitTemplate, SPEC).replace(/\r\n/g, '\n')
    const { SETUP, DIR } = await import('../scripts/hosted/enable-audit.js')
    const { HOSTED_AUDIT_DIR } = await import('../src/assurance/audit-trail.js')
    expect(DIR).toBe(HOSTED_AUDIT_DIR)
    // The migration script for existing boxes does exactly what cloud-init does.
    expect(SETUP).toContain(`install -d -m 0750 -o havn -g havn ${DIR}`)
    expect(rendered).toContain(`install -d -m 0750 -o havn -g havn ${DIR}`)
    // Both create the audit log and the guard and role logs beside it, append-only (card #237).
    for (const f of ['audit.jsonl', 'tool-guard.jsonl', 'role-log.jsonl']) {
      expect(SETUP).toContain(f)
      expect(rendered).toContain(f)
    }
    expect(rendered).toContain('chattr +a /var/lib/havn-audit/$f')
    expect(SETUP).toContain(`chattr +a ${DIR}/$f`)
  })

  it('clears the service account expiry before the first user switch', () => {
    // Some images leave the cloud-init-created account password-expired;
    // clear it before anything runs as havn.
    const chageAt = cloudInitTemplate.indexOf('chage -d')
    const firstSwitchAt = cloudInitTemplate.indexOf('runuser -u havn')
    expect(chageAt).toBeGreaterThan(-1)
    expect(firstSwitchAt).toBeGreaterThan(-1)
    expect(chageAt).toBeLessThan(firstSwitchAt)
  })
})

describe('CLI shell', () => {
  it('parses flags into a spec, reading the ssh key from a file when given a path', () => {
    const opts = parseArgs(['--name', 'havn-x', '--timezone', 'UTC', '--ssh-key', '/tmp/nonexistent-for-test'])
    expect(opts.hostName).toBe('havn-x')
    expect(opts.timezone).toBe('UTC')
    const key = resolveSshKey(
      '/some/key.pub',
      () => `${FAKE_ED25519}\n`,
      () => true
    )
    expect(key).toBe(FAKE_ED25519)
  })

  it('passes a literal key through untouched', () => {
    expect(
      resolveSshKey(
        FAKE_ED25519,
        () => {
          throw new Error('must not read a file')
        },
        () => {
          throw new Error('must not stat')
        }
      )
    ).toBe(FAKE_ED25519)
  })

  it('rejects unknown flags loudly', () => {
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown option/)
  })
})

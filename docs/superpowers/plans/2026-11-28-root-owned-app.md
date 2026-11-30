# Root-owned App Tree Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a hosted box with the egress fence on, nothing the bot runs, loads or takes settings from outside the fence can be changed by the `havn` user.

**Architecture:** The install moves to a root-owned `/opt/havn`, with havn-owned data folders and an `owner/` folder behind root-owned symlinks. Settings that can run code (`.env`, git and ssh config, the gog shim, `roles.json`) move to root-owned paths. `/update` becomes a request file that a root path unit picks up, so the root update script builds as a separate `havn-build` user and swaps code in as root. Every new behaviour is gated on `onLockedLayout()`, so desktop installs and boxes that have not moved yet behave exactly as today.

**Tech Stack:** TypeScript on Node 22, vitest 2, systemd units, bash for box scripts. No new npm dependencies.

**Spec:** `docs/superpowers/specs/2026-11-28-root-owned-app-design.md`

## Global Constraints

- Desktop and Mac installs: no behaviour change. Every new path is behind `onLockedLayout()`.
- A box on the old layout (`/home/havn/havn`) that updates to this release must keep working, including `/update`, until it is moved.
- No new npm dependencies. The root-side script (`deploy/root/havn-root.mjs`) uses only Node built-ins, because it runs from `/usr/local/lib/havn` with no `node_modules`.
- Root never writes through, follows or `chown -R`s a havn-owned path. Ownership is set on code paths by name.
- Unit `PATH` is exactly `/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`.
- `/etc/havn/havn.env` is `root:havn` mode 0640. `/etc/havn/gitconfig`, `/etc/havn/ssh_config`, `/etc/havn/roles.json` and `/opt/havn/bin/gog` are `root:root` 0644 (gog 0755).
- The env allowlist drops `NODE_OPTIONS`, `LD_*`, `PATH`, `HOME` and every `*_BIN` key.
- Tests stub through default parameters (`run = execFileSync`, `exists = existsSync`), never `vi.mock` of node modules. File tests use `mkdtempSync(tmpdir())` roots.
- User-facing copy: no em dashes, plain words.
- Release: `VERSION` 1.92.0 and a CHANGELOG entry.

## Rulings on the spec

The spec's section 2b was written after sections 2 and 3, and the 1.91.0 quick fix shipped slightly differently. Where they disagree, this plan follows:

- **Journal access:** shipped 1.91.0 wins. `havn` is not in `systemd-journal` and reads its own per-user journal. ssh is blocked with `DenyUsers havn` (in `/etc/ssh/sshd_config.d/11-havn-no-login.conf`), not by moving `AuthorizedKeysFile`. `--prove` checks those.
- **Update status file:** 2b wins. It is `/run/havn-update/status.json` (root-owned, world-readable), not `store/update-status.json`, which stays the bot's update-check cache.
- **Release source:** the root script downloads fixed-name assets from the latest GitHub release (`havn-src.tar.gz` and `havn-src.tar.gz.sha256`), published by a new workflow. Today's updater pulls `main`; the root path never does.
- **Rollback floor:** the root script refuses to install a version lower than the one running. Rollback happens only inside the health window of the run that installed the new version (90 s), back to the version that ran just before.
- **Daily sync:** `scripts/daily-sync.ts` is not scheduled on hosted boxes, so `safeGit()` goes into the workspace sync and join code only.
- **Setup's `.env`:** on the locked layout, finalize writes `store/setup-env` (havn-owned) instead of `.env`. The root hand-off service imports it through the allowlist into `/etc/havn/havn.env` before starting `havn`.
- **Skill and CLAUDE.md sync after an update:** root runs these as `havn` (`runuser -u havn`), from the new root-owned code, so root never writes into havn-owned folders.
- **`/browser start`:** `launchChrome` runs unfenced. On the locked layout it refuses with a plain message, since no stock hosted box has Chrome.
- **`witness-token`:** it writes `.env` as `havn` today. On the locked layout it writes `/etc/havn/havn.env` through `havn-admin` sudo.

## Review Focus

1. **A box on the old layout updates to 1.92.0 through the old updater.** `/update` must still work the old way. Pinned by Task 1's `onLockedLayout` false-path tests and Task 7's "old layout keeps applyUpdate" test.
2. **A workspace repo whose resolved config gains `include.path` pointing at a file that sets `core.fsmonitor`.** Sync refuses it and logs a plain line. Pinned in Task 3.
3. **The release tarball contains a symlink to `/etc/shadow`, or the sha256 does not match.** Nothing is swapped, and the status says why. Pinned in Task 8.
4. **The bot crashes in a loop after an update.** Root rolls back inside 90 s, and once only. Pinned in Task 8.
5. **The owner edits a goal on the web after the move.** The temp file lands in `owner/` and the rename replaces the target, not the symlink. Pinned in Task 2.

## File Structure

| File | Responsibility |
|---|---|
| `src/hosted/layout.ts` (new) | Locked-layout paths and `onLockedLayout()`, `ownerFilePath()` |
| `src/workspace/safe-git.ts` (new) | git and ssh env, `-c` overrides, repo config refusal |
| `src/update/root-request.ts` (new) | Bot side of root updates: write the request, read the status |
| `deploy/root/havn-root.mjs` (new) | Root-side tool: `update`, `import-env`, `move` subcommands. Node built-ins only |
| `deploy/root/havn-update.path`, `deploy/root/havn-update.service` (new) | Units that run `havn-root.mjs update` |
| `deploy/root/gog` (new) | Fixed gog shim source, installed to `/opt/havn/bin/gog` |
| `deploy/root/gitconfig`, `deploy/root/ssh_config` (new) | Root-owned settings for git and ssh |
| `scripts/hosted/move-to-opt.ts` (new) | Operator CLI: `npm run move-to-opt -- <host>` |
| `.github/workflows/release-assets.yml` (new) | Publishes `havn-src.tar.gz` and its sha256 on each release |
| Modified | `src/env.ts`, `src/index.ts`, `src/onboarding/profile.ts`, `src/web/goals.ts`, `src/workspace/io.ts`, `src/connect/instance.ts`, `src/connect/gog-shim.ts`, `src/infra/claude-auth.ts`, `src/selftest.ts`, `src/web/connections.ts`, `src/config.ts`, `src/updater.ts`, `src/bot.ts`, `src/browser.ts`, `src/setup/finalize.ts`, `src/deploy/setup-edge.ts`, `src/deploy/cloud-init.ts`, `deploy/havn.service.template`, `deploy/cloud-init.yaml.template`, `scripts/hosted/enable-setup.ts`, `scripts/hosted/enable-teams.ts`, `scripts/hosted/enable-egress.ts`, `scripts/hosted/witness-token.ts`, `docs/HOSTED-VPS.md`, `CHANGELOG.md`, `VERSION`, `package.json` |

---

### Task 1: Layout helpers

**Files:**
- Create: `src/hosted/layout.ts`
- Test: `tests/hosted-layout.test.ts`

**Interfaces:**
- Produces:
  - `LOCKED_ROOT = '/opt/havn'`, `ETC_DIR = '/etc/havn'`, `HAVN_ENV_FILE = '/etc/havn/havn.env'`, `GITCONFIG_FILE = '/etc/havn/gitconfig'`, `SSH_CONFIG_FILE = '/etc/havn/ssh_config'`, `LOCKED_ROLES_FILE = '/etc/havn/roles.json'`, `LOCKED_GOG = '/opt/havn/bin/gog'`, `UPDATE_STATUS_FILE = '/run/havn-update/status.json'`, `UPDATE_REQUEST_NAME = 'update-request.json'`
  - `DATA_DIRS: readonly string[]` = `['store','logs','workspace','workspaces','projects','skills','decisions','feature-requests','support-requests','certification','owner']`
  - `OWNER_FILES: readonly string[]` = `['PROFILE.md','PERSONALITY.md','CLAUDE.md','seed-jobs.json']`
  - `onLockedLayout(root?: string, stat?: (p: string) => { uid: number }): boolean`: true only when `root === LOCKED_ROOT` and `stat(root).uid === 0`. Default `root = PROJECT_ROOT`, `stat = statSync`. Cached per process when called with defaults. Any stat error is false.
  - `ownerFilePath(path: string, lstat?, readlink?): string`: when `path` is a symlink, returns its resolved target (relative targets resolved against `dirname(path)`); otherwise returns `path`.

- [ ] **Step 1: Write the failing tests**

```ts
it('is locked only at /opt/havn owned by root', () => {
  expect(onLockedLayout('/opt/havn', () => ({ uid: 0 }))).toBe(true)
  expect(onLockedLayout('/opt/havn', () => ({ uid: 1000 }))).toBe(false)
  expect(onLockedLayout('/home/havn/havn', () => ({ uid: 0 }))).toBe(false)
  expect(onLockedLayout('/opt/havn', () => { throw new Error('ENOENT') })).toBe(false)
})
it('resolves an owner symlink to its target and leaves plain files alone', () => {
  // mkdtemp root; root/owner/PROFILE.md real file; root/PROFILE.md -> owner/PROFILE.md
  expect(ownerFilePath(join(root, 'PROFILE.md'))).toBe(join(root, 'owner', 'PROFILE.md'))
  expect(ownerFilePath(join(root, 'owner', 'PROFILE.md'))).toBe(join(root, 'owner', 'PROFILE.md'))
  expect(ownerFilePath(join(root, 'missing.md'))).toBe(join(root, 'missing.md'))
})
```

- [ ] **Step 2: Run** `npx vitest run tests/hosted-layout.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `src/hosted/layout.ts`** with the exports above. Import `PROJECT_ROOT` from `../env.js`.
- [ ] **Step 4: Run the test.** Expected: PASS.
- [ ] **Step 5: Commit** `hosted: locked layout paths and helpers (card #308)`.

### Task 2: Owner files and the timezone

**Files:**
- Modify: `src/web/goals.ts:111-114`, `src/env.ts:29-60`, `src/index.ts` (boot, after the db opens), `src/onboarding/profile.ts:184-245`
- Test: `tests/web-goals.test.ts` (extend), `tests/onboarding-profile.test.ts` (extend), `tests/env-timezone.test.ts` (new or extend the existing timezone test)

**Interfaces:**
- Consumes: `ownerFilePath`, `onLockedLayout` (Task 1).
- Produces:
  - `setTimezoneOverride(tz: string | null): void` in `src/env.ts`. When set, `installTimezone()` returns it first, before `process.env.TIMEZONE`. It clears the cache. `env.ts` must still import nothing from config or db.
  - `TIMEZONE_STATE_KEY = 'timezone'` in `src/onboarding/profile.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
// goals: root/PROFILE.md is a symlink to root/owner/PROFILE.md
await addGoal('Ship it', root)
expect(lstatSync(join(root, 'PROFILE.md')).isSymbolicLink()).toBe(true)
expect(readFileSync(join(root, 'owner', 'PROFILE.md'), 'utf-8')).toContain('Ship it')
expect(readdirSync(join(root, 'owner')).filter(f => f.endsWith('.tmp'))).toEqual([])

// env
setTimezoneOverride('America/Toronto'); expect(installTimezone()).toBe('America/Toronto')
setTimezoneOverride(null); // falls back to the old order

// profile: applyProfile with deps { locked: true, setState } and a changed timezone
expect(setState).toHaveBeenCalledWith('timezone', 'Europe/Paris')
expect(readFileSync(join(root, '.env'), 'utf-8')).not.toContain('Europe/Paris')
// and with locked: false the .env rewrite happens as today
```

- [ ] **Step 2: Run** the three test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `goals.ts`: compute `target = ownerFilePath(profilePath(root))` and write the temp file in `dirname(target)`.
  - `env.ts`: `setTimezoneOverride`.
  - `profile.ts`: `applyProfile` gains `deps.locked` (default `onLockedLayout()`) and `deps.setState` (default `setAppState`). When locked, it stores the zone under `TIMEZONE_STATE_KEY`, calls `setTimezoneOverride`, and skips `writeEnvTimezone`. The restart flag stays as today.
  - `index.ts`: on boot, when `onLockedLayout()`, read `getAppState('timezone')` and call `setTimezoneOverride` before anything schedules.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `hosted: owner files through symlinks, timezone in the store on locked boxes`.

### Task 3: safeGit for workspace sync and join

**Files:**
- Create: `src/workspace/safe-git.ts`
- Modify: `src/workspace/io.ts:39-160`
- Test: `tests/workspace-safe-git.test.ts`

**Interfaces:**
- Consumes: `onLockedLayout`, `GITCONFIG_FILE`, `SSH_CONFIG_FILE` (Task 1), `keyPathFor` (io.ts:14).
- Produces:
  - `GIT_BIN = '/usr/bin/git'`, `SSH_KEYGEN_BIN = '/usr/bin/ssh-keygen'`, `SSH_KEYSCAN_BIN = '/usr/bin/ssh-keyscan'`.
  - `SAFE_GIT_OVERRIDES: readonly string[]`: the `-c` pairs, in this order: `core.hooksPath=/dev/null`, `core.fsmonitor=`, `core.sshCommand=ssh`, `credential.helper=`, `diff.external=`, `core.attributesFile=/dev/null`, `commit.gpgSign=false`, `gpg.program=`, `core.askPass=`. Each pair is passed as `-c` then the value.
  - `knownHostsPath(storeDir: string): string` = `join(storeDir, 'ssh', 'known_hosts')`.
  - `sshCommandFor(keyPath: string, realHost: string, knownHosts: string): string` = `ssh -F /etc/havn/ssh_config -i <keyPath> -o IdentitiesOnly=yes -o HostName=<realHost> -o UserKnownHostsFile=<knownHosts>`. Each path is single-quoted for the shell.
  - `safeGitEnv(base: NodeJS.ProcessEnv, sshCommand?: string): NodeJS.ProcessEnv`: adds `GIT_CONFIG_GLOBAL=/etc/havn/gitconfig`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_TERMINAL_PROMPT=0` and `GIT_SSH_COMMAND` when given. It deletes `GIT_DIR`, `GIT_EXEC_PATH`, `GIT_CONFIG` and `GIT_ASKPASS`.
  - `unsafeRepoConfig(listOutput: string): string | null`: takes `git config --list --show-origin` output and returns the first offending key, or null. Offending keys are `filter.*`, `merge.*.driver`, `diff.*.textconv`, `diff.*.command`, `remote.*.uploadpack`, `remote.*.receivepack` and `url.*.insteadof`/`url.*.pushinsteadof` (case-insensitive). Only lines whose origin is not `command line:` count.

- [ ] **Step 1: Write the failing tests**

```ts
expect(unsafeRepoConfig('file:.git/config\tfilter.x.clean=sh evil\n')).toBe('filter.x.clean')
expect(unsafeRepoConfig('file:/home/havn/inc\tdiff.a.textconv=x\n')).toBe('diff.a.textconv')  // via include.path
expect(unsafeRepoConfig('file:.git/config\tURL.x.insteadOf=git@evil:\n')).toBe('url.x.insteadof')
expect(unsafeRepoConfig('file:.git/config\tremote.origin.url=git@a:b/c.git\n')).toBeNull()
expect(unsafeRepoConfig('command line:\tcore.hooksPath=/dev/null\n')).toBeNull()
expect(SAFE_GIT_OVERRIDES).toContain('core.hooksPath=/dev/null')
const env = safeGitEnv({ GIT_DIR: '/x', PATH: '/bin' }, 'ssh -F /etc/havn/ssh_config')
expect(env.GIT_CONFIG_GLOBAL).toBe('/etc/havn/gitconfig'); expect(env.GIT_DIR).toBeUndefined()
// makeSyncIO(dir, log, { locked: true, run }) where run records calls:
//   the first call is [GIT_BIN, ['config','--list','--show-origin']]; on an offending key, git() returns
//   { ok: false, out: 'Workspace sync refused: this repo sets filter.x.clean, which can run commands.' }
//   and log() got that line; otherwise every call is GIT_BIN with ...['-c', o] for each override, then args
// makeSyncIO(dir, log, { locked: false, run }) runs 'git' exactly as today
```

- [ ] **Step 2: Run** `npx vitest run tests/workspace-safe-git.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `safe-git.ts` and wire it into `io.ts`.**
  - `makeSyncIO` and `makeJoinIO` gain an optional `deps: { locked?: boolean; run?: ExecFn }` (defaults `onLockedLayout()` and `execFileAsync`).
  - When locked, `makeSyncIO`:
    - checks the config once per `makeSyncIO` instance, before the first git call;
    - runs the full-path binaries with the overrides;
    - takes `realHost` from the workspace's recorded repo host (`repoHost`, join.ts:71) and passes `sshCommandFor(keyPathFor(name), realHost, knownHostsPath(STORE_DIR))`.
  - When locked, `makeJoinIO`:
    - writes no `~/.ssh/config` Include and no `havn-workspaces.conf`;
    - reports `sshConfigHas` as true;
    - appends known hosts to `knownHostsPath(STORE_DIR)`;
    - runs `ssh-keygen` and `ssh-keyscan` by full path.
  - Read how `makeSyncIO`'s caller (`src/workspace/service.ts:99`) knows the workspace name and host, and pass them through as a new parameter if needed.
- [ ] **Step 4: Run** the new test, then `npx vitest run tests/workspace` (existing workspace tests). Expected: PASS, and existing tests unchanged.
- [ ] **Step 5: Commit** `hosted: workspace git and ssh take settings from root-owned files`.

### Task 4: gog, roles.json, claude auth status, browser

**Files:**
- Create: `deploy/root/gog`
- Modify: `src/connect/instance.ts:86-96`, `src/connect/gog-shim.ts:33-40`, `src/config.ts:202`, `src/infra/claude-auth.ts`, `src/selftest.ts:66`, `src/web/connections.ts:113`, `src/browser.ts:93`
- Test: `tests/connect-gog-shim.test.ts` (extend), `tests/hosted-locked-settings.test.ts` (new)

**Interfaces:**
- Consumes: Task 1 constants; `inToolsCgroup` (`src/egress/hosted.ts:26`).
- Produces:
  - `shimSource(realGog, nodePath)` keeps its signature. The generated `REAL` becomes `process.env.HAVN_GOG_REAL || <baked>`.
  - `deploy/root/gog` is the same shim with shebang `#!/usr/bin/node` and `REAL = process.env.HAVN_GOG_REAL || '/usr/local/bin/gog'`. A test asserts it equals `shimSource('/usr/local/bin/gog', '/usr/bin/node')` with the same override line, so the two never drift.
  - `rolesFile(locked?: boolean): string` in `config.ts`. Locked returns `LOCKED_ROLES_FILE`; otherwise `resolve(PROJECT_ROOT, 'roles.json')`. `ROLES_FILE` becomes `rolesFile()`.
  - `spawnClaudeFencedAsync: RunCommandAsync` in `claude-auth.ts`: `execFile(...inToolsCgroup(bin, args))` with a 20 s timeout. `credentialStatus` and `runModelCheck` use it when `onLockedLayout()`.
  - `launchChrome` returns `{ ok: false, error: 'The browser is not available on a hosted box.' }` when locked, in the shape its callers already handle.

- [ ] **Step 1: Write the failing tests**

```ts
// setUpGogShim with deps { locked: true, exists: p => p === '/opt/havn/bin/gog', install }:
expect(install).not.toHaveBeenCalled(); expect(resolveGogBin({})).toBe('/opt/havn/bin/gog')
expect(process.env.PATH).toBe(pathBefore)
expect(rolesFile(true)).toBe('/etc/havn/roles.json')
expect(rolesFile(false)).toBe(resolve(PROJECT_ROOT, 'roles.json'))
expect(readFileSync('deploy/root/gog', 'utf-8')).toBe(expectedFixedShim)
// spawnClaudeFencedAsync with EGRESS_CGROUP set calls execFile('/bin/sh', ['-c', ..., join, bin, 'auth', 'status', '--json'])
expect(launchChrome({ locked: true })).resolves.toMatchObject({ ok: false })
```

- [ ] **Step 2: Run** both test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `setUpGogShim` gains injectable `deps`. When locked, it calls `setGogShim(LOCKED_GOG, real)` only if the file exists, never installs, and never touches `PATH`.
  - The real binary for `HAVN_GOG_REAL` comes from the unit's environment (Task 9). It defaults to `/usr/local/bin/gog`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `hosted: fixed gog shim, root roles file, auth check and browser inside the fence`.

### Task 5: Setup writes its .env to the store on the locked layout

**Files:**
- Modify: `src/setup/finalize.ts:48-60`, `src/setup/web/server.ts:214,278`
- Test: `tests/setup-finalize.test.ts` (extend)

**Interfaces:**
- Consumes: `onLockedLayout` (Task 1).
- Produces: `SETUP_ENV_FILE = 'store/setup-env'`. `writeConfiguration` gains `opts.locked` (default `onLockedLayout(projectRoot)`). When locked, it writes the rendered env to `projectRoot/store/setup-env` (mode 0600) and not `.env`. The `.env`-exists checks in `server.ts` also check `store/setup-env` when locked.

- [ ] **Step 1: Write the failing test.** With `locked: true`, `store/setup-env` contains `TIMEZONE=` and `.env` does not exist. With `locked: false`, behaviour is as today.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it and `npx vitest run tests/web-setup-answers.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `hosted: setup leaves its env in the store for root to import`.

### Task 6: Release assets workflow

**Files:**
- Create: `.github/workflows/release-assets.yml`
- Test: `tests/release-assets-workflow.test.ts`

**Interfaces:**
- Produces: on `release: published`, assets `havn-src.tar.gz` and `havn-src.tar.gz.sha256` on that release. The tarball is `git archive --format=tar.gz --prefix=havn-src/ <tag>`. The sha256 file is `sha256sum havn-src.tar.gz` output (`<hex>  havn-src.tar.gz`). Both are uploaded with `gh release upload "$TAG" ... --clobber`. Permissions: `contents: write`.
- Fixed download URLs for later tasks: `https://github.com/lefebma/ai-assistant-starter/releases/latest/download/havn-src.tar.gz` and the same with `.sha256`.

- [ ] **Step 1: Write a test** that parses the YAML text and asserts: the `release` trigger has `types: [published]`, the job has `contents: write`, the job runs `git archive` with `--prefix=havn-src/`, and both asset names appear in the upload step.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Write the workflow.**
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit** `release: publish a source tarball and its sha256 with every release`.

### Task 7: Bot side of /update on the locked layout

**Files:**
- Create: `src/update/root-request.ts`
- Modify: `src/bot.ts:2027-2075` (`/update apply`), `src/index.ts:190-200` (boot notice)
- Test: `tests/update-root-request.test.ts`

**Interfaces:**
- Consumes: `onLockedLayout`, `UPDATE_STATUS_FILE`, `UPDATE_REQUEST_NAME` (Task 1); `rememberRestartNotice`, `pendingRestartNotice`, `clearRestartNotice` (`src/infra/restart.ts`).
- Produces:
  - `requestRootUpdate(storeDir: string, now?: () => number): void` writes `{"want":"latest","at":<ms>}` to `storeDir/update-request.json` via a temp file and rename.
  - `RootUpdateStatus = { state: 'running' | 'updated' | 'failed' | 'rolled_back' | 'current'; from: string; to?: string; reason?: string; at: number }`.
  - `readRootUpdateStatus(path?: string, read?): RootUpdateStatus | null`: null on a missing file or bad JSON.
  - `rootUpdateNotice(s: RootUpdateStatus): string | null`. The copy is exact:
    - `updated`: `Updated to v${to}.`
    - `failed`: `The update did not install: ${reason}. Still on v${from}.`
    - `rolled_back`: `v${to} did not start, so I went back to v${from}.`
    - `current`: `Already on the latest version, v${from}.`
    - `running`: null.

- [ ] **Step 1: Write the failing tests.**
  - The request file content and that no temp file is left behind.
  - Each status maps to the exact copy.
  - A garbage file gives null.
  - In bot.ts `/update apply`:
    - with `locked: true`, `applyUpdate` is not called, `requestRootUpdate` is, and the reply is `Updating now. I'll restart and tell you when it's done.`;
    - with `locked: false`, `applyUpdate` runs as today.
  - Test through the existing `/update` test harness if there is one (`grep -l "update apply" tests/`); otherwise extract the decision into `planUpdateCommand(locked)` and test that.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** In `/update apply` when locked: call `rememberRestartNotice({ chatId, toVersion: latest })`, then `requestRootUpdate`, then reply. At boot when locked: if a restart notice is pending and the status `at` is newer than the notice, send `rootUpdateNotice(status)` instead of `restartNoticeMessage`, then clear. The periodic "update available" ping is unchanged.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `hosted: /update asks root to update on locked boxes`.

### Task 8: The root tool (`havn-root.mjs update` and `import-env`)

**Files:**
- Create: `deploy/root/havn-root.mjs`, `deploy/root/havn-update.path`, `deploy/root/havn-update.service`, `deploy/root/gitconfig`, `deploy/root/ssh_config`
- Test: `tests/havn-root.test.ts`

**Interfaces:**
- Consumes: Task 6 URLs; Task 1 constant values (copied as literals: this file cannot import app code).
- Produces exports, all pure or with injected `deps`:
  - `ENV_DENY = [/^NODE_OPTIONS$/, /^LD_/, /^PATH$/, /^HOME$/, /_BIN$/]` and `filterEnv(text: string): string`. It keeps `KEY=value` lines whose key matches `/^[A-Z][A-Z0-9_]*$/` and no deny rule. It drops comments and everything else.
  - `CODE_PATHS = ['dist','node_modules','src','scripts','public','templates','docs','deploy','package.json','package-lock.json','tsconfig.json','VERSION','.npmrc','.mcp.json','.claude','CHANGELOG.md','README.md','LICENSE','bin']`
  - `compareVersions(a: string, b: string): number`
  - `parseSha256File(text: string): string | null` (64 hex)
  - `findEscapingLinks(dir: string): string[]`: symlinks whose resolved target is outside `dir`, or absolute
  - `stage(deps): Promise<{ dir: string; version: string }>`:
    - downloads both assets to `/var/lib/havn-update/download/`;
    - checks the sha256;
    - extracts to `/var/lib/havn-update/stage-<version>` as `havn-build`;
    - rejects escaping links;
    - runs `npm ci --no-audit --no-fund --onnxruntime-node-install=skip` and `npm run build` as `havn-build` (`runuser -u havn-build --`), with `HOME=/var/lib/havn-update/home`.
  - `swap(stageDir, target, backupDir, deps)`: for each `CODE_PATHS` entry present in the stage, renames `target/<p>` to `backupDir/<p>`, then `stage/<p>` to `target/<p>`. It then sets `root:root` ownership by name on each moved path (`chown -R` inside code paths only) and writes the `bin/gog` and owner symlinks.
  - `restore(target, backupDir, deps)`: the reverse.
  - `writeStatus(s, path = '/run/havn-update/status.json')`: mode 0644, dir 0755.
  - `runUpdate(deps): Promise<RootUpdateStatus>`. The order is:
    1. read and ignore the request (only `want: latest` is valid; anything else is `failed`, reason `bad request`);
    2. stage;
    3. if `compareVersions(staged, running) <= 0`, status `current`, nothing swapped;
    4. write status `running`;
    5. swap into `/opt/havn` with backup `/var/backups/havn/v<running>-<ts>`;
    6. `runuser -u havn -- node /opt/havn/dist/scripts/post-update.js` (skills, CLAUDE.md conventions; extract these three calls from `updater.ts` into that script);
    7. `systemctl restart havn`;
    8. poll `systemctl is-active havn` every 5 s for 90 s, needing 60 s of continuous active;
    9. on failure, restore, restart and set status `rolled_back`;
    10. prune `/var/backups/havn` to 2.
    Any throw before the swap gives `failed` with a plain reason, and nothing changes.
  - `importEnv(deps)`: reads `/opt/havn/store/setup-env` with `O_NOFOLLOW` (refusing a symlink), runs `filterEnv`, merges over the existing `/etc/havn/havn.env` keys, writes it `root:havn` 0640, then deletes `store/setup-env`.
  - CLI: `node havn-root.mjs update | import-env | move` (move is Task 10).
- Units:
  - `havn-update.path`: `PathModified=/opt/havn/store/update-request.json`, `Unit=havn-update.service`.
  - `havn-update.service`: `Type=oneshot`, `ExecStart=/usr/bin/node /usr/local/lib/havn/havn-root.mjs update`, `User=root`.
- `gitconfig`: `[core] hooksPath = /dev/null` plus `[safe] directory = /opt/havn/workspaces/*`.
- `ssh_config`: `Host *` with `StrictHostKeyChecking yes`, `PermitLocalCommand no`, `ForwardAgent no`, `UpdateHostKeys no`.

- [ ] **Step 1: Write the failing tests.** Use `mkdtemp` trees and fake `deps` (`run`, `fetch`, `now`, `sleep`, `chown`):
  - `filterEnv('NODE_OPTIONS=--require x\nTIMEZONE=UTC\nGOG_BIN=/tmp/x\nLD_PRELOAD=y\n# c\n')` returns `'TIMEZONE=UTC\n'`.
  - A sha mismatch gives `failed`, reason `checksum mismatch`, with the target untouched.
  - A stage containing `dist/x -> /etc/shadow` gives `failed`, reason `release contains a link outside itself`.
  - Staged 1.91.1 while running 1.92.0 gives `current`, with no swap.
  - Happy path: the target has the new `VERSION`, the backup has the old, and the status is `updated`.
  - `is-active` failing at 20 s gives a restored target, status `rolled_back`, and exactly one `restore`.
  - `importEnv` with `store/setup-env` as a symlink throws and writes nothing.
  - `swap` never calls `chown` on a `DATA_DIRS` path.
- [ ] **Step 2: Run** `npx vitest run tests/havn-root.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `havn-root.mjs` (ESM, Node built-ins only) and the unit and config files. Add `scripts/post-update.ts`, which calls `syncAlwaysOnSkills`, `syncPlaywrightMcp` and `syncReplyConventions` exactly as `applySourceUpdate` does today.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `hosted: root update and env import tool`.

### Task 9: Unit, cloud-init and setup edge for /opt/havn

**Files:**
- Modify: `deploy/havn.service.template`, `deploy/cloud-init.yaml.template`, `src/deploy/cloud-init.ts:41`, `src/deploy/setup-edge.ts`
- Test: `tests/make-cloud-init.test.ts`, `tests/web-setup-answers.test.ts` (extend)

**Interfaces:**
- Consumes: Task 8 files (cloud-init embeds `havn-root.mjs`, the units, `gitconfig`, `ssh_config` and `gog` with `write_files`, read at render time like the unit template).
- Produces:
  - `DEFAULT_INSTALL_DIR = '/opt/havn'`.
  - Unit lines:
    - `WorkingDirectory=/opt/havn`
    - `ExecStart=/usr/bin/node /opt/havn/dist/src/index.js`
    - `EnvironmentFile=/etc/havn/havn.env` (no `-`)
    - `Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`
    - `Environment=HOME=/home/havn`
    - `Environment=GIT_CONFIG_GLOBAL=/etc/havn/gitconfig`
    - `Environment=GIT_CONFIG_NOSYSTEM=1`
    - `Environment=HAVN_GOG_REAL=/usr/local/bin/gog`
    - Kept: `NoNewPrivileges=true`, `StandardOutput=journal`, `StandardError=journal`.
  - `buildHandoffService()` gains `ExecStartPre=/usr/bin/node /usr/local/lib/havn/havn-root.mjs import-env`.
  - Cloud-init `provision.sh`:
    1. creates the `havn-build` system user (`useradd --system --no-create-home --shell /usr/sbin/nologin havn-build`);
    2. fetches and checks the release tarball, the same way as `stage()`, by running `havn-root.mjs` with a `provision` subcommand that is `stage` plus `swap` into an empty `/opt/havn`;
    3. creates `DATA_DIRS` as `havn:havn` 0750;
    4. creates owner symlinks, `/opt/havn/.env -> /etc/havn/havn.env` and `~havn/havn -> /opt/havn`;
    5. writes `kernel.yama.ptrace_scope = 1` to `/etc/sysctl.d/60-havn-ptrace.conf` and applies it;
    6. enables `havn-update.path`.
    No more `git clone` or build as `havn`.

- [ ] **Step 1: Write the failing tests.**
  - The rendered unit contains each line above, exactly once.
  - The rendered unit does not match `/EnvironmentFile=-/` or `/\/home\/havn\/havn/`.
  - Cloud-init contains `useradd --system`, `havn-build`, `ptrace_scope = 1` and `havn-update.path`, and does not match `/runuser -u havn -- git clone/`.
  - The hand-off service has the `import-env` `ExecStartPre`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Add the `provision` subcommand to `havn-root.mjs` (reusing `stage` and `swap`), plus a test in `tests/havn-root.test.ts`: provision into an empty target creates the data dirs owned by havn and the owner symlinks.
- [ ] **Step 4: Run** `npx vitest run tests/make-cloud-init.test.ts tests/web-setup-answers.test.ts tests/havn-root.test.ts tests/provision.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `hosted: new boxes start in the root-owned layout`.

### Task 10: Moving an existing box

**Files:**
- Modify: `deploy/root/havn-root.mjs` (add `move`)
- Create: `scripts/hosted/move-to-opt.ts`; add `"move-to-opt"` to `package.json` scripts
- Test: `tests/havn-root.test.ts` (extend), `tests/hosted-move-to-opt.test.ts`

**Interfaces:**
- Consumes: `stage`, `swap`, `filterEnv`, `writeStatus` (Task 8).
- Produces:
  - `move(deps)`. The order is:
    1. stage the latest release;
    2. stop `havn`;
    3. create `/opt/havn` (`root:root` 0755);
    4. swap the staged code in;
    5. copy only `DATA_DIRS` (without `owner`) from `/home/havn/havn`, with `cp -a --no-dereference`, keeping the `havn` owner;
    6. move `OWNER_FILES` that exist into `owner/` and make the symlinks;
    7. filter `/home/havn/havn/.env` into `/etc/havn/havn.env`;
    8. move `roles.json` to `/etc/havn/roles.json`, after `JSON.parse` succeeds, root-owned;
    9. install `gitconfig` and `ssh_config`;
    10. write the new unit, rewrite the egress and journal drop-ins and the setup path unit for `/opt/havn`;
    11. tar the old tree to `/home/havn/havn-pre-opt-<YYYYMMDD>.tgz` (as root, written to `/var/backups/havn/` then `chown havn`), then replace `/home/havn/havn` with the symlink;
    12. install the update units, the `havn-build` user and the ptrace sysctl;
    13. `daemon-reload`;
    14. run `enable-egress`'s `PROVE` (copied from the staged release);
    15. if prove fails, put the saved unit files back and start the old tree; otherwise start `havn`.
  - The operator CLI `npm run move-to-opt -- <host>`:
    - checks `havn-admin` sudo (as `lock-box.ts` does);
    - sends a bootstrap over `ssh havn-admin sudo -n bash -s`. The bootstrap downloads the two release assets with `curl -fsSL`, checks the sha256, extracts `deploy/root/havn-root.mjs` to `/usr/local/lib/havn/` (root 0644), links `/usr/local/sbin/havn-move-to-opt` to a two-line wrapper, and runs it;
    - then confirms `systemctl is-active havn` and that `readlink /home/havn/havn` is `/opt/havn`.

- [ ] **Step 1: Write the failing tests.**
  - With a fake old tree (`dist/`, `node_modules/evil.js`, `.env` with `NODE_OPTIONS`, `PROFILE.md`, `roles.json`, `store/x`), `move` yields:
    - target `node_modules` from the stage, not the old tree;
    - `owner/PROFILE.md` present, with `PROFILE.md` a symlink;
    - `havn.env` without `NODE_OPTIONS`;
    - `store/x` copied.
  - Prove failure gives the old unit restored and the old tree started.
  - A bad `roles.json` is left in place with a warning; the move continues with built-in roles.
  - The bootstrap string contains `sha256sum -c` and `/releases/latest/download/havn-src.tar.gz`, and never `/home/havn/havn/dist`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `hosted: move an existing box to /opt/havn in one command`.

### Task 11: Root scripts refuse writable trees, prove, operator scripts

**Files:**
- Modify: `scripts/hosted/enable-setup.ts:41,75,117`, `scripts/hosted/enable-teams.ts:52-89`, `scripts/hosted/enable-egress.ts:159` (`PROVE`), `scripts/hosted/witness-token.ts:26`, `src/deploy/provision.ts:316`, `src/bot.ts:1628,1684` (help text)
- Test: `tests/teams-hosted-scripts.test.ts`, `tests/egress.test.ts`, `tests/hosted-witness-token.test.ts` (extend or create)

**Interfaces:**
- Produces:
  - `assertRootOwnedTree(dir: string, stat?): void` in `scripts/hosted/egress-helper.ts`. When `process.getuid() === 0` and `dir` or `dir/dist` is not uid 0, or is group- or other-writable, it throws `This box still runs from a folder the assistant can write. Run sudo havn-move-to-opt first.`
  - `enable-setup` and `enable-teams` call it first. Their `INSTALL_DIR` becomes `/opt/havn`.
  - `enable-teams` writes `/etc/havn/havn.env` (keeping `root:havn` 0640).
  - `witness-token` sends its env write through `havn-admin` `sudo -n bash -s` to `/etc/havn/havn.env` when the box answers `test -L /home/havn/havn`; otherwise as today.
  - New `PROVE` section, after the existing checks and with the same `inside $H` pattern and `BAD STATE`/`refused` lines:
    - writes to `/opt/havn/dist/src/index.js`, `/opt/havn/node_modules/x`, `/opt/havn/.env`, `/etc/havn/havn.env`, `/opt/havn/bin/gog`, `/etc/havn/gitconfig` and `/opt/havn/PROFILE.md` (with `ln -sfn` on the symlink itself);
    - `mv /opt/havn/dist /opt/havn/d2`;
    - `touch /opt/havn/x`.
    Each must be refused. `echo ok >> /opt/havn/owner/PROFILE.md` must succeed. Then, as root:
    - `kernel.yama.ptrace_scope` is at least 1;
    - `systemctl show havn -p Environment` contains the fixed `PATH`;
    - `StandardOutput` and `StandardError` start with `journal`;
    - `sshd -T -C user=havn,...` contains `denyusers havn` (captured, no pipe, as in 1.91.1);
    - the `EnvironmentFile` owner is root;
    - `WorkingDirectory` is `/opt/havn`.
    The whole section runs only when `/opt/havn/dist` exists, so `--prove` on an unmoved box still passes the old checks and prints `Not moved to /opt/havn yet.`

- [ ] **Step 1: Write the failing tests.**
  - `assertRootOwnedTree` throws for uid 1000, and for mode 0775 at uid 0. It passes for root 0755, and when the caller is not root.
  - `PROVE` contains each path above and `ptrace_scope`, and its `denyusers` check has no `| grep -q`.
  - The `enable-teams` script text targets `/etc/havn/havn.env`.
  - Run the new `PROVE` section through `tests/box-script-fixture.ts` when `CAN_RUN_BOX_SCRIPTS`, otherwise text checks only.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run tests/teams-hosted-scripts.test.ts tests/egress.test.ts tests/egress-approvals.test.ts tests/hosted-witness-token.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `hosted: root scripts refuse writable trees; prove covers the new layout`.

### Task 12: Docs, version, full suite

**Files:**
- Modify: `docs/HOSTED-VPS.md`, `CHANGELOG.md`, `VERSION`
- Test: the full suite

- [ ] **Step 1: Update docs.** `docs/HOSTED-VPS.md` covers:
  - the new layout;
  - where settings live (`/etc/havn`);
  - `sudo havn-move-to-opt` and `npm run move-to-opt -- <host>`;
  - how `/update` works now, and where its status and backups are;
  - how to roll back by hand (`/var/backups/havn`).
  `deploy/` keeps its files; the docs point at them.
- [ ] **Step 2: Bump.** Set `VERSION` to `1.92.0` and add a CHANGELOG entry in the style of 1.91.0: what is closed, and what an operator runs once per box.
- [ ] **Step 3: Run** `npx tsc --noEmit -p . && npm test`. Expected: all green. The only accepted failure is the known Windows-only flake in `tests/web-project-import.test.ts`, and only on Windows CI.
- [ ] **Step 4: Commit** `Root-owned app tree on hosted boxes (v1.92.0, card #308)`.

## After merge (each step needs Marc's OK)

1. Release v1.92.0, then confirm the workflow attached `havn-src.tar.gz` and `.sha256`.
2. Move havn-test with `npm run move-to-opt -- 178.156.205.93`. Then:
   - Marc's tests 1 to 3;
   - `enable-egress --prove`, which must show the new section passing;
   - `/update` from Telegram;
   - a fenced tool trying each path in the spec's table.
3. The other boxes, one at a time, after lock-box.

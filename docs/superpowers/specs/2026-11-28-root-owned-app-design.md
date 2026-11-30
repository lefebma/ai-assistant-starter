# Root-owned app tree on hosted boxes (card #308)

Status: draft for Marc's review, 2026-11-28.

## Why

The egress fence (cards #305-#307) puts every tool the assistant starts into
the `havn-tools` cgroup, and nftables lets only that cgroup through the
filtering proxy. The assistant's own process (the bot, `havn.service`) runs
outside the fence, as the same `havn` user.

So a tool cannot reach the internet directly, but it can write any file the
bot later runs. The tool edits that file, then kills the bot or waits for a
restart. When the bot comes back it runs the tool's code outside the fence,
with full network access and every connected account. That makes the fence
a speed bump, not a wall.

Today the bot runs these `havn`-writable files from outside the fence:

| What | How it runs |
|---|---|
| `dist/`, `node_modules/` | The bot's own code, at every start |
| `.env` | systemd `EnvironmentFile`: `NODE_OPTIONS=--require ...` runs code at the next start |
| `store/connect-bin/gog` | The gog shim. The bot's own Gmail, Calendar and Drive calls go through it (`resolveGogBin`) |
| `~/.gitconfig`, `workspaces/*/.git/config`, `.git/hooks` | Workspace sync runs git outside the fence; hooks, `core.fsmonitor`, `core.sshCommand`, filters and similar keys run commands |
| The updater | `/update` downloads, runs `npm ci` and builds as `havn`, outside the fence |
| `dist/scripts/hosted/*.js` | Root runs `enable-setup` (cloud-init, setup edge) and `enable-teams` (`bot.ts` hand-off) from the `havn`-owned tree. That is also a root escalation today |
| `logs/service.log` | systemd opens `append:` targets as root and follows symlinks. A tool points it at `/etc/sudoers.d/x` and root writes there: root escalation today |
| `~/.ssh/authorized_keys`, `~/.bashrc`, `~/.profile` | `havn` can log in over ssh. A tool adds a key, and the attacker gets an unfenced shell. Fence escape today |
| `~/.ssh/config` | Workspace sync runs ssh outside the fence; `ProxyCommand`, `Match exec` and `LocalCommand` run commands |
| `~/.claude/settings.json` | `claude auth status` runs outside the fence (`selftest.ts`, `web/connections.ts`) and reads it (`apiKeyHelper`, `env`) |
| `PATH` | `store/connect-bin` and `~/.local/bin` are searched; the bot runs `git`, `ssh`, `ssh-keygen` and `gog` by bare name |
| `roles.json` | Not code, but a role's `egress.write` widens the proxy allowlist: fence policy a tool can edit |

Not in scope, because they already run inside the fence: the Claude CLI's
chat turns (`spawnInToolsCgroup`), its hooks and MCP servers, `.claude/` and
`.mcp.json`. `CLAUDE.md` and `skills/` are prompt text that only the fenced
model reads. Rewriting them is prompt injection, not code execution, and the
memory provenance work covers it.

## Goal

On a hosted box with the fence on, nothing the bot runs, loads or takes
settings from outside the fence can be changed by `havn`. A fenced tool can
still damage data (store, projects, uploads), as it can today. It cannot turn
that into code running outside the fence.

Non-goals:
- Desktop and Mac installs. They have no fence and stay as they are.
- Protecting data from the tool. That is the backups' job.
- A second Unix user for tools. This was option 2, rejected 2026-11-28.

Anti-goals:
- A box that can no longer update itself from chat. `/update` must keep
  working for the owner, with no ssh.
- A migration that needs manual work on each box. It is one root command.

## Design

### 1. Layout

The install moves from `/home/havn/havn` to `/opt/havn`, because a folder
inside the `havn`-owned home can always be renamed away and replaced.

- `/opt/havn` and all code are owned by `root:root`, mode 0755 for folders
  and 0644 for files. That covers `dist`, `node_modules`, `src`, `scripts`,
  `public`, `templates`, `docs`, `package*.json`, `VERSION`, `.npmrc`,
  `.mcp.json`, `.claude/` and `deploy/`.
- These data folders stay inside `/opt/havn` but are owned by `havn`:
  `store`, `logs`, `workspace`, `workspaces`, `projects`, `skills`,
  `decisions`, `feature-requests`, `support-requests` and `certification`.
  Their paths do not change, so app code that builds `PROJECT_ROOT/store`
  keeps working.
- Owner files at the top level move into a new `havn`-owned folder,
  `/opt/havn/owner/`. That covers `PROFILE.md`, `PERSONALITY.md`,
  `CLAUDE.md` and `seed-jobs.json`. (`roles.json` goes to `/etc/havn`, see 2.) Each top-level
  name is a root-owned symlink into it.
  - Writers that write in place work unchanged.
  - The one writer that writes a temp file and renames it (`src/web/goals.ts`) writes
    beside the symlink's target instead, through a small `ownerFilePath()`
    helper.
  - My call: a symlink keeps every reader unchanged, at the cost of one
    helper.
- `~/havn` becomes a symlink to `/opt/havn`, so ssh habits and docs keep
  working. Nothing root or the bot runs goes through it: the unit uses
  `/opt/havn`.

### 2. Settings that can run code

- **`.env`** becomes `/etc/havn/havn.env`, owned by `root:havn` with mode 0640.
  - The unit's `EnvironmentFile` points there. `/opt/havn/.env` is a symlink to it, so
    the app's own reader is unchanged.
  - The app's two writers fail: the timezone rewrite in onboarding and setup's
    finalize. On a hosted box,
    the timezone goes to `store/` settings instead. Setup's finalize runs
    before the box is fenced; the root setup step copies the result in.
  - My call: the timezone moves to the store rather than giving `havn` a way
    to write `.env`.
- **The gog shim** moves from `store/connect-bin` to `/opt/havn/bin/gog`,
  root-owned and written by the root step.
  - Its content is fixed. It reads its paths from the environment, not from
    text baked in at run time.
  - The bot no longer writes it on a hosted box. On desktop, behaviour is
    unchanged.
- **Git** runs, for every call the bot makes outside the fence, with:
  - `GIT_CONFIG_GLOBAL=/etc/havn/gitconfig` (root-owned) and `GIT_CONFIG_NOSYSTEM=1`.
  - A fixed set of `-c` overrides that neutralise the keys in a repo's own
    config that can run commands: `core.hooksPath=/dev/null`, `core.fsmonitor=`,
    `core.sshCommand=ssh`, `credential.helper=`, `protocol.allow=never` with
    `https` allowed, and `diff.external=`.
  - One helper, `safeGit()`, used by `src/workspace/io.ts` and daily sync.
- Filters, merge drivers and textconv commands can only be defined in config,
  never in `.gitattributes` alone. Before each run, sync refuses a repo whose
  `.git/config` defines `filter.*`, `merge.*.driver`, `diff.*.textconv` or
  `diff.*.command`, and it says so in the sync log. Sync also passes
  `core.attributesFile=/dev/null`.
- My call: a refusal plus fixed overrides, rather than running sync inside
  the fence. Running it inside the fence would mean putting github.com on
  every box's list.


### 2b. Found by review (2026-11-28)

The first two items below shipped early as 1.91.0 (PR #260, `npm run lock-box`), at Marc's call on 2026-11-28.

- **Logs go to the journal.** Drop `StandardOutput=append:`. The app's log
  reader and `/support` read the journal through `journalctl -u havn`. `havn`
  is in the `systemd-journal` group, which gives read access only.
- **No ssh login for `havn`.** `AuthorizedKeysFile` moves to the root-owned
  `/etc/ssh/authorized_keys/%u`, and `havn` has none. Operators ssh in as
  `havn-admin` and use `sudo -u havn` when needed. The operator scripts
  (`enable-audit` and our own box updates) change accordingly.
- **The unit's environment is fixed.**
  - `PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin` is set in the unit.
  - The hosted build never puts `store/connect-bin` on it, and gog is
    `/opt/havn/bin/gog` by full path.
  - `HOME` stays `/home/havn` for the browser profile, caches and gog
    tokens.
  - Every program the bot runs outside the fence gets settings from root-owned
    files, not `HOME`:
    - git: `GIT_CONFIG_GLOBAL`;
    - ssh: `GIT_SSH_COMMAND='ssh -F /etc/havn/ssh_config'` and `ssh-keygen`'s
      known-hosts path in `store/`;
    - `claude auth status` moves inside the fence.
- **Git, fuller list.**
  - The refusal checks the resolved config (`git config --list --show-origin`),
    so `include.path` and `includeIf` are covered.
  - It adds `commit.gpgSign=false`, `gpg.program=`, `core.askPass=`, `remote.*.uploadpack` and
    `receivepack` refusal, and `url.*.insteadOf` refusal.
  - It drops the `protocol.allow` override, since sync uses ssh.
- **`roles.json` moves to `/etc/havn/roles.json`** (root-owned), because its
  egress lists are fence policy.
- **Root never follows a `havn`-owned path.**
  - Update status goes to `/run/havn-update/status.json`, which root owns and
    `havn` can read.
  - Backups go to `/var/backups/havn`.
  - Ownership is set on the code paths by name, never by `chown -R` over data
    folders.
  - The move takes its code from the downloaded release, never from `~/havn`'s
    `dist/` or `node_modules`. It copies only data folders. It brings `.env` across through an allowlist of keys,
    dropping `NODE_OPTIONS`, `LD_*`, `PATH`, `HOME` and `*_BIN`.
- **Release checks.**
  - The update script checks the tarball against the sha256 published with
    the GitHub release.
  - Staged trees with symlinks that leave the tree are rejected.
  - Rollback never goes below the version the box already ran, so a tool
    cannot force a downgrade by crashing the bot.
- **`--prove` also checks** `kernel.yama.ptrace_scope >= 1` (set by the
  setup step), the unit's `PATH`, no `append:` log targets, `havn` having no
  authorized keys, and the unit's `EnvironmentFile` being root-owned.
- **The setup marker** is `store/setup-finished` (the doc had it wrong).
  `enable-teams` and `enable-setup` run as root from `/opt/havn`, which is safe
  once it is root-owned. `enable-teams`' `.env` writes go to
  `/etc/havn/havn.env`.
- Left for later:
  - `/browser start` (Chrome outside the fence with a `havn`-owned profile:
    a planted extension). The hosted box has no `/browser start` path today
    (verify while building); if it does, it moves into the fence.
  - The privacy model in `store/models` is integrity only.

### 3. Updates through a root step

`/update` keeps its chat flow. Only who does the work changes.

1. The bot writes a request, `{"want": "latest"}`, to `store/update-request.json`.
   A root `havn-update.path` unit watches that file and starts
   `havn-update.service`. This is the same pattern setup already uses for
   `.setup-finished`. sudo is not an option: the unit's `NoNewPrivileges`
   blocks it for the bot as well as for tools.
2. `havn-update.service` is a root oneshot from a root-owned file,
   `/usr/local/lib/havn/update.js`, which is not in the app tree.
   - It downloads the release tarball from the fixed GitHub URL and checks it
     is a well-formed archive.
   - It builds in a staging folder as a separate locked-down user, `havn-build`.
     It has no login, no sudo, and owns only the staging folder. So package install scripts never run as root, and never as `havn`.
   - It swaps the staged code into `/opt/havn` as root, keeping the previous
     version as a backup. It does not run
     `PRESERVED_PATHS` logic over data folders.
   - It reapplies ownership, writes `store/update-status.json` (owned by `havn`) and
     restarts `havn`.
   - If the build fails, nothing is swapped. If the bot fails its health check
     after the restart, it rolls back.
3. The bot reads the status file at start and sends the existing "Updated to
   X" or "Update failed" notice.

The request file is only a trigger. The update script ignores everything in
it except `want: latest`, so a tool that writes it can at worst start an
update to the real latest release, and that already is the owner's choice
from chat.

A tool can write the request file too. The worst it can do is start an
update to the real latest release.

### 4. Root never runs code from the app tree

`enable-setup` and `enable-teams` keep running as root from `node dist/scripts/hosted/*.js`. That is safe once `dist/` is
root-owned. Until a box has moved, they refuse to run as root from a tree
`havn` can write. My call: they refuse rather than warn.

### 5. Proof

`enable-egress --prove` gets a new section. As `havn` inside the tools
cgroup, it tries to:
- write `dist/src/index.js`, `node_modules/x`, `.env`, `/etc/havn/havn.env`,
  `bin/gog`, `/etc/havn/gitconfig` and `PROFILE.md`'s symlink;
- rename `/opt/havn/dist`;
- create `/opt/havn/x`.

Each must fail, and writing `owner/PROFILE.md` must succeed. It also checks the
unit's `EnvironmentFile` and `WorkingDirectory` point into root-owned paths.

### 6. Moving a box

A new root command, `sudo havn-move-to-opt`. Root installs it to
`/usr/local/sbin` from a release tarball it downloads and unpacks itself,
never from the `havn`-owned tree.

It stops `havn` and then:
- copies `~/havn` to `/opt/havn`;
- sets ownership;
- moves the owner files into `owner/` and `.env` to `/etc/havn/havn.env`;
- rewrites the unit, its drop-ins and the setup path unit for `/opt/havn`;
- replaces `~/havn` with the symlink, keeping the old tree as
  `~/havn-pre-opt-<date>.tgz`;
- installs `havn-update` and `havn-build`;
- runs `--prove`, then starts `havn`.

If `--prove` fails, it puts the old unit back and starts the old tree.

New boxes are provisioned straight into this layout by cloud-init.

## Testing

- Unit tests:
  - `ownerFilePath()`;
  - the `safeGit()` overrides and the repo-config refusal;
  - the updater's request path (the bot side);
  - the root update script's staging, swap and rollback, run against a temp
    folder.
- havn-test: move it with the new command. Then:
  - Marc's tests 1-3 pass again;
  - the new `--prove` section passes;
  - `/update` from Telegram updates and restarts;
  - a fenced tool's attempts to write each file in the table above are refused.

## Left to the builder

- Exact staging and backup paths under `/var/lib/havn-update`.
- How many old versions to keep (two, like today).
- Whether `deploy/` docs move into `docs/HOSTED-VPS.md` or stay.

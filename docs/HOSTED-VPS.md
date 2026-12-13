# Hosted Havn: one VPS per client

This is the consultant-side runbook for running a client's Havn on a small
dedicated Ubuntu 24.04 server instead of their laptop. One client, one VPS,
managed by you. The box is provisioned unattended by cloud-init; the only
hands-on part is the interactive first-run setup over SSH.

What the client gets: an assistant that is always on, never sleeps with the
laptop lid, and never competes with their other software. What you get: a
machine you can snapshot, rebuild, and reach without touching their hardware.

## Security posture

- **All traffic is outbound.** Telegram long-polling, the Anthropic API, and
  Google APIs are all outbound HTTPS. Nothing on the internet needs to reach
  this box, so ufw denies **all** inbound traffic.
- **The app's local HTTP port stays closed.** The assistant opens one HTTP
  port (default 3030, voice/cockpit). The firewall never exposes it; with
  Tailscale you can still reach it privately over the tailnet if a client
  wants the voice interface.
- **Teams is the one exception to "nothing inbound."** Microsoft delivers
  Teams messages by HTTPS POST, so a Teams install runs Caddy on 443 (and 80
  for the certificate challenge) proxying exactly one path,
  `/api/teams/*`, to the app. Every request on it must carry a Bot Framework
  token signed for this bot's app id; everything else on 443 is a 404. See
  "Teams instead of Telegram" below.
- **SSH is key-only** (`ssh_pwauth: false`), and exists in one of two modes:
  - **Without Tailscale:** ufw allows inbound SSH (key-only) so you can log in.
  - **With Tailscale:** inbound SSH is closed too: zero open ports. You SSH
    over the tailnet (`tailscale up --ssh` is baked in).
- **One login on the box:** the `havn` user, which owns the install and runs
  the service. The image's default `ubuntu` user is not created.
- **unattended-upgrades** keeps the OS patched without anyone logging in.
- **The tool guard watches what the assistant runs.** Every shell and file
  tool call is checked for reading a secrets file (`.env`, SSH keys, cloud
  credentials), deleting from the root or home directory, uploading files ad
  hoc and piping a downloaded script into a shell. It also catches disguised
  versions: encoded, split across several commands, or retried after a block.
  Repeated attempts reduce privileges and then stop the run for the owner.
  It also checks requests that send or change something (a POST from curl,
  wget, httpie, an inline script or the browser) against the hosts the run
  may write to: for chat, the mail and calendar services, Slack and
  `EGRESS_ALLOW`. Before switching chat to `enforce`, run
  `npm run guard-replay -- --days 30` on the box: it replays the commands in
  the audit log and lists, by host, what enforce would have refused. Add the
  hosts the client uses on purpose to `EGRESS_ALLOW` first.
  `TOOL_GUARD` in `.env` sets the mode: `log` (the default) records what
  *would* have been blocked in `/var/lib/havn-audit/tool-guard.jsonl` (append-only, beside the audit log) and blocks nothing,
  `enforce` blocks, `off` skips it. `/guard report` in the owner's chat
  summarises the log. Run a box in `log` for a week or two, check the report
  shows only real catches, then set `enforce` and restart. It checks command
  text, so it is a strong second line, not a sandbox: the first line is still
  that nothing secret is reachable that doesn't need to be.
  Its rules cover `.env`, ssh and cloud keys, and the assistant's own vault
  (`store/vault`, `vault-cli get`, the keyring entry; card #316). The vault
  key is still a file `havn` can read, because the bot and its tools run as
  the same user, so `enforce` matters on hosted boxes.
  Blocked attempts count as strikes for 24 hours. Three inside that window
  limit the chat to read-only commands until they age out; five stop the run
  until the owner resumes it. `/guard resume` in the owner's chat lists the
  chats that are held, with what each tried last; `/guard resume <id>` or
  `/guard resume all` lets them carry on and clears their strikes (card #318).
  A restart also clears every chat's strikes.
- **No GitHub credential on the box.** A new box downloads the latest
  release of the public repo, anonymously, and checks its sha256. There is no
  deploy token any more, and no private-fork install: the generator refuses
  `--repo`, `--ref` and `--install-dir` unless they are the defaults.
- **The app's code is root-owned** (card #308). The assistant runs from
  `/opt/havn`, which `havn` can read but not change, so a tool running as
  `havn` cannot rewrite the code root later runs. See "The root-owned layout".

## One command on Vultr (recommended)

`npm run provision` does every step below for you on Vultr: it creates the
server, turns on daily backups, points `<client>.gethavn.ai` at it, waits for
first boot, enrolls and verifies the audit witness, runs `enable-setup`, and prints the email to send the client with
their one-time setup link. Run it from your own machine, in a checkout of
this repo:

```bash
export VULTR_API_KEY=...          # from your password manager, not shell history
export CLOUDFLARE_API_TOKEN=...   # DNS:Edit on the gethavn.ai zone
export CLOUDFLARE_ZONE_ID=...
export HAVN_WITNESS_URL=https://your-witness.example
# Load HAVN_WITNESS_ADMIN_TOKEN from the operator secret store.
npm run provision -- --client leif --country us --ssh-key ~/.ssh/id_ed25519.pub --name Leif
```

- `--country us` builds in New Jersey (`ewr`), `--country ca` in Toronto
  (`yto`) for Canadian data residency. The timezone defaults to New York or
  Toronto to match; override it with `--timezone`.
- The box is `havn-<client>`, plan `vc2-1c-2gb` on Ubuntu 24.04, about $12 a
  month with backups (daily, 07:00 UTC). SSH is `ssh havn-admin@<client>.gethavn.ai`,
  by key only; root login is off and Vultr's extra `linuxuser` login is locked.
- `--dry-run` checks the name is free on Vultr, in DNS and at the witness and that the
  user-data renders, and creates nothing. Names the site uses (`www`,
  `staging`, `voice` and others) are refused.
- It takes 10 to 15 minutes, most of it first boot. It never deletes
  anything: if a step fails after the server exists, it names the server so
  you can look before removing it and its DNS record.
- Add the printed line to the operator's monitoring list
  (`config/hosted-instances.json` on the operator machine).

On another provider, use the manual steps that follow.

## Pick a provider

Any provider that takes cloud-init user-data works. Recommendations:

| Provider | Plan | Region | Why |
|---|---|---|---|
| **Hetzner** | CAX11 (2 vCPU ARM, 4 GB) | Falkenstein/Nuremberg/Helsinki | Cheapest solid option by a wide margin. EU only, fine when residency doesn't matter. |
| **OVH** | b2-7 or d2-4 (Public Cloud) | **Beauharnois (BHS)** | Canadian data residency, for clients who care where their data sleeps. |
| **DigitalOcean** | s-1vcpu-2gb | Toronto (tor1) | Canadian region, best tooling/docs, slightly dearer. |
| **Vultr** | vc2-1c-2gb | Toronto (yto) | Canadian region, cheap, fine. |

Sizing: **2 GB RAM minimum.** `npm ci` plus the TypeScript build is the
heaviest thing the box ever does; 1 GB machines OOM there. Disk: 25 GB is
plenty. ARM (Hetzner CAX) is fine: Node 22, better-sqlite3, and gog all ship
arm64 builds; the provisioner picks the right gog asset from `dpkg
--print-architecture`.

## Before you start, collect

1. **Your SSH public key** (`~/.ssh/id_ed25519.pub`).
2. **Nothing for GitHub.** A new box installs the latest release of the
   public repo, so no token is needed (and a deploy token is no longer used).
3. **Optional: a Tailscale auth key** (admin console → Settings → Keys).
   Pre-authorized, not ephemeral (the server should survive key GC), ideally
   tagged (e.g. `tag:havn`) so ACLs can scope it.
4. **Optional, for voice: the client's OpenAI API key.** Voice notes, spoken
   replies, and live conversation on the voice page all bill to it (live is
   about $0.05 per minute), whichever AI does the thinking. It goes in `.env`
   as `OPENAI_API_KEY` during the finishing steps. Without it the assistant
   works but voice does not. See "Voice UI" below for the edge it also needs.

## Generate the user-data

Secrets, when you have any, go in environment variables, never in argv:

```bash
export TAILSCALE_AUTH_KEY=<paste, only if using --tailscale>

npm run make-cloud-init -- \
  --name havn-marina \
  --timezone America/Toronto \
  --ssh-key ~/.ssh/id_ed25519.pub \
  --tailscale
```

Or keep per-client values in a small JSON file (no secrets in it):

```json
{
  "hostName": "havn-marina",
  "timezone": "America/Toronto",
  "sshPublicKeyFile": "~/.ssh/id_ed25519.pub",
  "tailscale": true
}
```

```bash
npm run make-cloud-init -- --config clients/marina.json
```

The generator validates everything (hostname shape, IANA timezone, SSH key
format), refuses to emit if any `{{VAR}}` would remain
unfilled, and writes `deploy/rendered/<host>.user-data.yaml` with mode 0600.
That file holds your SSH public key and **any Tailscale key you gave**: the directory is gitignored, and you should delete the file once
the server exists.

It then prints the create command for each provider. It never runs them.

A new box installs the latest release only. `--repo`, `--ref` and
`--install-dir` (and `gitRepo`, `gitRef`, `installDir` in a config file) are
refused unless they are the defaults, and `GITHUB_DEPLOY_TOKEN` is ignored.
To test a branch, use a staging box or a release.

## Create the VPS

Run the printed command for your provider, e.g. Hetzner:

```bash
hcloud server create --name havn-marina --type cax11 --image ubuntu-24.04 \
  --location nbg1 --ssh-key <your-hcloud-key-name> \
  --user-data-from-file deploy/rendered/havn-marina.user-data.yaml
```

For OVH there is no one-liner: create a Public Cloud instance in BHS in the
manager, pick Ubuntu 24.04, and paste the rendered file's contents into the
cloud-init box on the create form.

First boot takes 5–15 minutes (apt upgrade, Node 22 from NodeSource, gog from
its GitHub release, ufw, optional Tailscale, the latest Havn release, `npm ci`, build). Watch it:

```bash
ssh havn-admin@<ip>      # or: ssh havn-admin@havn-marina over the tailnet
cloud-init status --wait
tail -f /var/log/havn-provision.log
```

The box has two users (card #196), and only one of them logs in:

- **`havn-admin`** takes your key and has full sudo: Caddy and `enable-teams`,
  apt, swap, reboots. Its home is not writable by `havn`.
- **`havn`** owns the install and runs the service. The assistant's shell runs
  as this user, so its sudo covers only `systemctl start|stop|restart havn`
  and `systemctl enable --now havn`. It has **no ssh login** (card #308): a
  tool running as `havn` can write its `~/.ssh/authorized_keys`, so any key
  there would be a way past the egress fence. sshd refuses it
  (`/etc/ssh/sshd_config.d/11-havn-no-login.conf`). To work as the assistant,
  log in as `havn-admin` and run `sudo -u havn -H bash`, then `cd ~/havn`.
  The operator scripts (`relay-box`, `maps-token`, `witness-token`,
  `audit-compare`, `enable-audit`) do the same. `witness-token` and
  `maps-token` also take one root step through `havn-admin`'s sudo: they ask
  the box which layout it runs (from root-owned files only) and, on
  `/opt/havn`, write root's `havn.env` through env-set. So every box needs
  `havn-admin` (`npm run split-admin`) before either runs.

A box provisioned before 1.91.0 still logs to a file and lets `havn` in. Close
both once, from your machine (needs `split-admin` done first):

```bash
npm run lock-box -- <ip-or-host>   # restarts the assistant once
```

The split exists because the assistant can write to `havn`'s own
`~/.bashrc` and `~/.ssh/authorized_keys`. With full sudo on `havn`, either one
would be a step to root at the next login. Inside the running service, sudo is
already blocked by `NoNewPrivileges=true`. Root steps that run code from the
install (`enable-setup`, `enable-teams`) run only from the root-owned
`/opt/havn`; on a box still on `/home/havn/havn`, whose files `havn` can
write, they refuse until it moves (`npm run move-to-opt -- <box>`). Boxes
provisioned before this change: run
`npm run split-admin -- <ip> --ssh-key ~/.ssh/id_ed25519.pub` from your
machine once. `havn-admin` gets that key only, never a copy of `havn`'s
`authorized_keys`, which the assistant could have added a key to.

### The root-owned layout

A new box installs into `/opt/havn` from the latest release (a tarball and its
sha256, never a git clone, never a branch). The generator and `npm run
provision` refuse `--repo`, `--ref` and `--install-dir` unless they are the
defaults, rather than quietly ignoring them. What is where:

| Path | Owner | What it is |
|---|---|---|
| `/opt/havn` | root | The app: `dist`, `node_modules`, `src`, `scripts`, `public`, `templates`, `docs`, `deploy`, `package.json`, `VERSION`, `.mcp.json`, `bin/gog` and the rest of the release. `havn` can read it, not change it. |
| `/opt/havn/store`, `logs`, `workspace`, `workspaces`, `projects`, `skills`, `decisions`, `feature-requests`, `support-requests`, `certification`, `owner` | havn | The assistant's own data. These folders stay writable. |
| `/opt/havn/PROFILE.md`, `PERSONALITY.md`, `CLAUDE.md`, `seed-jobs.json` | root (links) | Root-owned symlinks into `owner/`, so the owner's files stay editable and the links cannot be repointed. |
| `/opt/havn/.env` | root (link) | A link to `/etc/havn/havn.env`. |
| `/etc/havn/havn.env` | root:havn 0640 | The settings. `havn` reads it, only root writes it. |
| `/etc/havn/gitconfig`, `ssh_config`, `roles.json` | root 0644 | Git and ssh settings (used by shared workspaces until 1.96.0), and the roles file. |
| `/etc/havn/setup-imported` | root | Marker: web setup's settings were imported once. |
| `/usr/local/lib/havn/havn-root.mjs`, `VERSION` | root | The root tool and the release it came from. It is never run from `/opt/havn`. |
| `/etc/systemd/system/havn-update.path`, `havn-update.service` | root | Start the root update when the bot asks for one. |
| `/etc/systemd/system/havn-recover.service` | root | At boot, before `havn`, puts back an update a crash left half done. |
| `/var/backups/havn`, `/var/lib/havn-update` | root | Update backups and the build stage. |
| `/home/havn/havn` | havn | A link to `/opt/havn`, for habit. Nothing root runs goes through it. |

`/opt/havn`, `/var/lib/havn-update` and `/var/backups/havn` must be on one
disk (renames, not copies); `enable-egress --prove` checks it. Releases are
built as a third user, `havn-build`, never as root or `havn`.

`havn`'s home stays `/home/havn`, which the assistant's tools can write. Node
looks for code in `$HOME/.node_modules` and `$HOME/.node_libraries` on every
bare `require`, so every node that runs app code as `havn` outside the egress
fence (`havn.service`, web setup, the setup link, post-update) starts with
`--import /opt/havn/dist/src/hosted/node-paths.js`, a root-owned preload that
takes those folders out before any app code loads. `enable-egress --prove`
checks that the running assistant was started that way and that neither
folder exists.

Desktop and Mac installs are not affected; all of this is behind the locked
layout.

### Moving an existing box

A box provisioned before 1.92.0 runs from `/home/havn/havn`, a tree the
assistant owns. It keeps working, including `/update`, until you move it. In
this order, from your machine, one box at a time:

1. `npm run split-admin -- <box> --ssh-key ~/.ssh/id_ed25519.pub` (the key is
   now required; `havn-admin` gets that key only).
2. `npm run lock-box -- <box>`.
3. Egress enforced, and `npm run enable-egress -- <box> --prove` passing. The
   move proves the fence before and after; a box where it does not hold is
   left alone.
4. `npm run move-to-opt -- <box>` (add `--keep-roles` only if you checked
   `roles.json`, below). Safe to run again: a moved box says "Already moved."

The move downloads the latest release, installs the root tool, and runs
itself as its own systemd unit, so a dropped ssh connection does not stop it
(`journalctl -u havn-move-<time>`). It builds the release, stops the
assistant, copies the data folders and owner files across as `havn`, writes
the new unit, starts it, then proves egress again. If the proof or the final
check fails, it puts the old install back. It needs a few minutes and room
for the build, the data copy and a tarball of the old tree; it says how much
it needs if the disk is short.

What it prints, and what to read:

- `Settings dropped (not allowed on the locked layout)`: key names only, never
  values. Anything dropped here is not carried: `NODE_OPTIONS`, `*_BIN`
  paths, proxies, `GIT_*` and the like. A value with a quote, a backslash or a
  control character stops the move before anything changes.
- `Address carried: KEY -> host`: where the settings that name a server point
  (`AI_BASE_URL`, `CONNECT_RELAY_URL`, `MAPS_PROXY_URL`, `AUDIT_WITNESS_URL`).
  Check each host is one you expect: the old `.env` was writable by the
  assistant.
- **roles.json summary.** The old `roles.json` was writable by the assistant,
  so it is saved root-only with the undo record and **not installed**; the box
  uses the built-in roles. The summary lists each role's tools, wildcards,
  obligations and egress hosts, and flags a role that replaces a built-in one.
  If it is right, run the move again with `--keep-roles` (the file must also
  pass the app's own roles check).
- `Not carried, still in the old tree`: files outside the known lists.
- `Claude Code sessions copied to ...`: Claude Code keeps each chat's
  conversation under a folder named after the app's path, so the move copies
  `~havn/.claude/projects/-home-havn-havn` to `-opt-havn` as `havn` (the old
  folder stays). If the copy fails it says so and each chat starts a fresh
  conversation; the assistant also starts a fresh one by itself whenever the
  session it stored is gone.
- `N files havn could not read were left out of the tarball`: names only,
  usually an old root-owned backup such as `.env.bak-...`. They are still in
  the renamed old tree.

The old tree is kept as `/home/havn/havn-pre-opt-<date>` with a tarball
beside it. To put everything back, as `havn-admin`:

```bash
sudo havn-move-to-opt --undo
```

It stops `havn`, gives `/home/havn/havn` back to the old tree, sets `/opt/havn`
aside, removes the Claude Code session copy the move made, turns off the
units the move added, puts the saved system files back and starts the old
install. It refuses once the move is **two hours** old,
because the old tree would lose what the assistant has done since; past that,
work by hand from the undo record the move printed. `move-to-opt` calls it
itself when the proof after the move fails.

**Dry run on a staging box before any customer box** (havn-test first):

- `systemd-run` exit codes from the move: 0 done; 73 a move or update holds
  the lock (wait and rerun); 75 the release is not published yet (rerun in a
  few minutes); 1 failed, with the old install put back.
- Drop the ssh connection in the middle of the build and rerun: the move must
  finish or undo on its own, and the rerun must say "Already moved." and prove
  egress.
- GNU `cp`, `find` and `du` run as `havn` on Ubuntu 24.04; check the data copy
  and the size estimate against a real box.
- Free-space numbers: the message names what it needs and what is free.
- `enable-egress --prove` passes on the moved box, including the new section
  (`/opt/havn` owned by root, the update units active, the three paths on one
  disk).
- `/update` from Telegram works afterwards, and a tool running as `havn`
  cannot write under `/opt/havn` or `/etc/havn`.
- Send the assistant a message after the move and confirm it replies (checks
  the Claude session folder moved).

### Settings on a box in /opt/havn

On a box moved to (or provisioned in) `/opt/havn`, `.env` is a link to
`/etc/havn/havn.env`, which root owns and the assistant can only read.
Wherever this guide says to put a line in `.env`, set it as `havn-admin`
instead, then restart:

```bash
printf 'KEY=value\n' | sudo /usr/bin/node /usr/local/lib/havn/havn-root.mjs env-set
sudo systemctl restart havn
```

or, with the value on the command line (it then shows in the process list for
that moment):

```bash
sudo /usr/bin/node /usr/local/lib/havn/havn-root.mjs env-set KEY=VALUE
```

Rules, all enforced by root:

- **Only an allowlist of settings is accepted** (`ENV_ALLOW` in
  `deploy/root/havn-root.mjs`). Anything that changes what runs or where
  traffic goes is never accepted (`ENV_NEVER`): `NODE_OPTIONS`, `LD_*`, `PATH`,
  `HOME`, `*_BIN` and `*_PATH`, `GIT_*`, `SSH_*`, proxies, `EGRESS*` and
  similar. A refusal names the key, never the value. All lines pass or none
  are written, and the rest of the file is kept.
- **A value with a quote, a backslash or a control character is refused.**
  systemd reads the file, and those characters mean something to it. `$` is
  allowed (see Known limits).
- **Web setup's keys are imported once.** Setup writes its settings to the
  store; root imports only the keys setup writes, then drops a marker
  (`/etc/havn/setup-imported`). Running setup again on a locked box does not
  import again; set what you need with `env-set`, or remove the marker first.
- `witness-token` and `maps-token` write the setting through `env-set` over
  `havn-admin`'s sudo, so those boxes need `havn-admin` first.

`printf` is a shell builtin, so a piped value never shows on a command line. A
box still on `/home/havn/havn` keeps editing `.env` as `havn`.

### Updating a box in /opt/havn

`/update` in the owner's chat works as before; underneath, the assistant
cannot write its own code, so root does the work:

1. The bot writes a request file (`/opt/havn/store/update-request.json`,
   `want: latest` only). The root path unit `havn-update.path` sees it and
   starts `havn-update.service`, which runs `havn-root.mjs update`. Root
   opens the request without following links, refuses anything odd, and
   deletes it.
2. Root writes `running` to `/run/havn-update/status.json`. A real run is
   allowed at most every two minutes; a request inside that gets "asked again
   too soon". Only one update or move runs at a time (lock in
   `/run/havn-update/lock`).
3. It downloads the latest release tarball and its sha256 and stages it in
   `/var/lib/havn-update` as `havn-build` (unpack, `npm ci`, build), then takes
   the files back for root. The sha256 guards against a corrupt download. It
   does not protect against a tampered release: both files come from the same
   place. A 404 or a mismatch right after a release is published is reported
   as "the new release is not ready yet" and can be retried.
4. It swaps in the new code by rename: each replaced item goes into
   `/var/backups/havn/v<old version>-<time>` first. Only the code paths move;
   data folders and owner files are never touched.
5. It runs the release's post-update step as `havn`, restarts `havn`, and
   waits: `havn` must stay active for 60 seconds, and it gives up at 90
   seconds. If it fails, it puts the old code back and restarts once
   (30 seconds of health needed, 60 at most). One rollback only. The
   status ends as `updated`, `current` (already on the latest), `rolled_back`
   or `failed`, and the bot tells the owner once when it restarts.
6. After a healthy update, root refreshes its own tool and units from the
   release it just installed, so fixes to the root side ship with releases.
   It keeps the two newest backups.
7. At boot, `havn-recover.service` runs before `havn`: it puts back a swap a
   crash or power cut left half done, and turns a `running` status nobody
   will finish into `failed`.

The bot watches the status file for 15 minutes after `/update`; a `running`
status older than 60 minutes counts as stale (root died) and no longer blocks
the next `/update`. `journalctl -u havn-update` has root's side of any run;
`cat /run/havn-update/status.json` is the last result.

**Release process.** Add a `**Manual update:** <reason>` line to the changelog section of any release with a data migration or layout change; boxes will not install it by themselves.

**Roll back by hand** from `/var/backups/havn`. Each directory
`v<version>-<time>` holds the code a swap replaced, with a `.havn-swap.json`
record. As `havn-admin`, take the newest one (`sudo ls -t /var/backups/havn`),
then:

```bash
B=/var/backups/havn/v1.91.2-1790000000000    # the directory you chose
sudo systemctl stop havn
for n in $(sudo ls -A "$B" | grep -v '^\.havn-swap\.json$'); do
  sudo rm -rf "/opt/havn/$n" && sudo mv "$B/$n" "/opt/havn/$n"
done
sudo systemctl start havn
```

A backup whose log line says "has no readable record" is left alone on
purpose: it holds code but root cannot tell whether a swap finished, so it
never restores or deletes it by itself. It means disk damage or a hand edit;
look at it with a person before touching it.

### Audit log

Every tool call the assistant makes is recorded in
`/var/lib/havn-audit/audit.jsonl`: the shell commands it runs, the files it
reads and writes, and each MCP tool it uses. Each line also records who asked,
such as `chat:<id>` or `job:<task id>`, along with the run, and whether the
call was allowed, refused by a job's role, or blocked by the tool guard.
File contents are never recorded. For MCP tools only the argument names are
kept, because the values are message bodies and documents.

Lines are hash-chained, so an edited, removed or invented line shows up when
the chain is checked. Root sets the append-only flag on the file, so `havn`
can add lines but cannot edit, truncate, rename or delete it. The assistant is
also refused any write or shell command aimed at the store, but it can read
the log. To clear the log, as `havn-admin`:
`sudo chattr -a /var/lib/havn-audit/audit.jsonl`. Note that clearing breaks
the chain, and the off-box copy will show the break.

**Off-box copy.** Each box also sends its log to a witness on Cloudflare
(`deploy/audit-witness/README.md`) every 5 minutes. The witness gets a
fingerprint of each line's command or path, never the text itself. It keeps
every batch under a bucket lock, so nothing it holds can be deleted or
overwritten for 400 days. If a box's log is ever rewritten, the witness refuses
the box's next send, and the box stops sending and records why in
`/var/lib/havn-audit/witness-state.json`. For an existing installation with a validated chain, run
`npm run witness-token -- <box-name> <ip>` and then restart the box.

**Checks.** A connected box checks its log against the witness every hour and
tells its owner on Telegram, in plain words, if the two disagree, if the log
fails its own integrity check, or if sending has been stuck for over an hour.
The message asks the client to tell you, and repeats daily while the problem
lasts. The witness sends you its own daily list of boxes that went quiet or
reported a problem. See `deploy/audit-witness/README.md` > Checks and alerts.

New boxes get the store from cloud-init. For a box built earlier, update it to
a release with the audit log, then run `npm run enable-audit -- <ip>` from your
machine. The assistant starts recording at its next restart.

### Maps proxy (travel times)

Hosted boxes reach Google Maps through a Havn-run Cloudflare Worker,
`deploy/maps-proxy` (card #266), so Havn's Google key is never on a box. Each
box has its own token and the Worker's address in its vault
(`MAPS_PROXY_TOKEN`, `MAPS_PROXY_URL`; boxes set up before card #301 may still
have the address in `.env`, which also works). The Worker answers three calls only:
geocode, route (traffic-aware, with a departure time; driving, transit or
walking) and place search. It keeps a monthly request quota and a cost record
per box, and caches geocodes per box for up to 30 days. Its logs hold box,
call, status and cost, never an address or place name. If the Worker or
Google is down, or the box is over its quota, the box answers within 5 seconds
with "travel time not available" and gives the location alone.

Each call's cost is added to the box's `ai-usage.json` (as `usd`, with the
maps part also in `mapsUsd`), so it counts toward the monthly allowance, the
80% heads-up and your hosted spend line. The Worker's quota is the hard stop
for maps; the Anthropic limit only stops AI calls.

**Set up once.** Deploy the Worker and set its two secrets, and do the Google
Cloud console steps: `deploy/maps-proxy/README.md`.

**New boxes.** With `HAVN_MAPS_URL` and `HAVN_MAPS_ADMIN_TOKEN` in your
environment, `npm run provision` issues the box its token and writes it to the
box's vault after first boot. Without them, or if that step fails, the box is
built anyway with travel times off, and the run prints the command to fix it.

**Existing boxes, revoking, quotas.** From your machine, with the same two
variables set (no restart needed, the box reads both on each call):

```bash
npm run maps-token -- issue havn-leif 66.55.159.70   # new token; any earlier one stops working
npm run maps-token -- revoke havn-leif               # that box only; others carry on
npm run maps-token -- quota havn-leif 2000           # requests per UTC month (default 1000)
npm run maps-token -- usage 2026-11                  # requests and cost per box
```

A box can read its own month-to-date total from the Worker (`GET /v1/usage`
with its own token). Self-installed assistants do not use the proxy: the
owner adds their own key with `/secret set GOOGLE_MAPS_API_KEY`.

### Egress allowlist

**Off by default.** Every new box gets the whole fence installed (the cgroup,
the firewall rule, `havn-egressd`, the drop-in) but switched off:
`/etc/havn/egress.env` says `EGRESS=off`. Setup asks the owner, in the
terminal wizard and on the web setup page, managed boxes included:

> Do you need to restrict which websites your assistant can reach?
> Most people don't: say yes only if your work requires it. You can add allowed sites later.

No is the default. A yes reaches the fence through the one-time setup import
(`havn-root.mjs import-env`): a `store/setup-env` line that is exactly
`EGRESS=enforce` sets `EGRESS=enforce` in root-owned `/etc/havn/egress.env`
(written whole, root-owned, its lists kept) and never goes into `havn.env`.
That is the only egress setting setup can carry, and it can only turn the
fence on: any other `EGRESS` value and every `EGRESS_*` key are dropped, so
something running as havn that writes `setup-env` can never loosen the fence
or widen its lists. Like everything else there, it runs on the first import
only. The assistant starts after the import, so it comes up fenced.

To turn it on later, set `EGRESS=enforce` in `/etc/havn/egress.env` as
havn-admin and restart the assistant, or run `npm run enable-egress -- <ip>`
(below), which always writes `enforce`. To turn it off, set `EGRESS=off` and
restart. The drop-in's own `Environment=EGRESS=enforce` never overrides the
file: when the file exists, the settings come from it alone.

The assistant's tools (shell commands, web fetches, the browser, its mail and
calendar commands) can reach only approved hosts. Everything they start runs
in a cgroup that the kernel (nftables) lets reach nothing but a small proxy on
127.0.0.1. The proxy gives each run its own port and applies that run's
allowlist on every connection, redirects included, and writes every decision
to the audit log. A command that ignores the proxy settings gets nowhere: no
direct connections, no DNS. The assistant's own connections (Telegram, email
alerts) are not affected.

The cgroup is `/sys/fs/cgroup/havn-tools`, owned by root. Only root may move a
process into or out of it, so a tool cannot step outside the fence. A small
root service, `havn-egressd`, does the one move the assistant needs: when it
starts a tool, the shell that is about to run it asks the service (over
`/run/havn-egress/sock`) to move that shell in. The service checks who is asking
from the socket itself, agrees only for a process of the assistant, and never
moves anything out. Its two files live in root-owned `/usr/local/lib/havn`. Only the shell that is about
to run a tool is ever moved, never the assistant itself. The root steps at
start and stop (making the cgroup, loading the firewall rule, killing tools left
behind) run in `havn-tools-guard.service`, never in `havn.service`, which reads
the assistant's own `.env`.
Before 1.86.0 the cgroup sat inside the assistant's own service, which its user
owned, and a tool could move itself back out (card #307).

Anything that runs a job for the assistant's user outside the fence is closed
to it too: `/etc/cron.allow` and `/etc/at.allow` list only root, and the user's
own systemd manager (`user@<uid>.service`) is masked, so a tool cannot hand a
command to cron, `at` or `systemd-run --user`. Logging in as havn over ssh still
works; it just has no per-user services. `--prove` checks all three.

One local exception: a tool may connect to a port that another of the
assistant's tools is listening on. The browser tools need it, because they
drive the browser they start over a local port. Nothing else on the box (the
assistant's web server, its privacy relay, ssh) is reachable from the tools.

Each run's proxy also has its own secret, carried in the proxy address its
tools are given. A tool cannot borrow another run's proxy (and with it a wider
allowlist): without that run's secret the proxy answers 407, and a wrong
secret is written to the audit log.

The browser tools always use their own browser, which goes through the run's
proxy. They never attach to a Chrome started with `/browser start`: that one
runs outside the proxy, so driving it would let any page reach any site.

What a run may reach:

| Who | Reaches |
|---|---|
| Chat | The AI, Gmail and Google Calendar, Microsoft 365, the box's IMAP accounts, Slack, `EGRESS_ALLOW` (anything), `EGRESS_READ` (reading) |
| A scheduled job with a role | The AI plus the role's own list (`egress` in `roles.json`). inbox-triage: mail only. briefing: mail, calendar and both lists, reading only. research: both lists, reading only |
| A job with no role | The same as chat |

"Reading only" is enforced for plain `http://`. Over HTTPS the proxy does not
decrypt, so it cannot see the method: a host on a read list is reachable for
anything over HTTPS. Keep the read list to sites you would let the assistant
post to.

Settings live in `/etc/havn/egress.env`, owned by root, so the assistant
cannot widen its own allowlist. `.env` is ignored for these on a hosted box,
even though systemd loads it into the service's environment: a setting in the
file always wins.

```
EGRESS_ALLOW=api.partner.example,crm.example.com
EGRESS_READ=en.wikipedia.org,*.gov
```

Hosts are comma separated: `host`, `host:port` or `*.domain`. Edit the file as
havn-admin and restart the assistant, or use `enable-egress` (below): the
assistant reads the lists again whenever the file changes, so a restart is only
needed for the other settings.

#### Approving a site from chat

When a chat's tools are refused a site only because it is on no list, the
owner gets a card in the main chat after the reply. Other chats never do. What
it offers depends on `EGRESS_APPROVER` in the same root-owned file:

| `EGRESS_APPROVER` | The card | What a tap does |
|---|---|---|
| unset or `operator` (default) | Ask for access, Not needed | Emails a site access request to `REQUEST_EMAIL` (the `/request` path, same daily limit). You add the site from your machine. |
| `owner` | Allow, Deny | Allow puts the site on `EGRESS_READ` at once, for good. |

One card per turn, and only for a site the turn named: by address (`bbc.com`)
in the owner's message or the reply, or by plain name (Wikipedia) in the
owner's message. A site nobody named, such as the browser checking in with
Google or a page's extra requests, never gets a card, and neither does a bot
check or CAPTCHA (`challenges.cloudflare.com`, hCaptcha, reCAPTCHA): allowing
one never gets an automated browser past it. In the web app the card rides the reply's buttons; when the
reply already has buttons, the site waits for the next time it is refused.

The assistant is told to say a blocked site plainly, in one sentence naming it
("I can't open bbc.com because it isn't on my list of sites yet"), never with
tool names, error codes or setup advice (card #305).

Deny and Not needed are remembered: the same site is never offered twice. Every
answer goes to the audit log (`egress-approval`). Only one plain public name can
be approved: never an address, a wildcard, a port, a group or an internal name
(`localhost`, `.local`, `.internal`, `.lan`, `.home.arpa`).

The change is made by `havn-egressd`, and only for the assistant's own process
(its cgroup is `havn.service` itself and it runs `/usr/bin/node`), never for one
of its tools, so nothing the assistant reads or runs can approve a site. Adding
also needs `EGRESS_APPROVER=owner` in the file, which only you can set.

In the main chat, `/egress` lists the sites, `/egress allow <site>` adds one
(owner approval only) and `/egress remove <site>` takes one off the read list.
From your machine:

```
npm run enable-egress -- <ip> --approver owner      # let the owner approve sites
npm run enable-egress -- <ip> --approver operator   # back to requests only
npm run enable-egress -- <ip> --add-read example.com,other.org
```

These keep the other settings; restart only for the approver change to show in
`/egress`. (The read list applies at once.)

New boxes get this from cloud-init, switched off (`EGRESS=off`) with both
lists empty, unless the owner said yes to the website question at setup. Once
it is on, until you add hosts, chat cannot open arbitrary websites. Boxes built
before 1.101.0 were fenced from the start and stay that way. For a box built
before egress existed, update it to a release with egress, then from your machine:

```
npm run enable-egress -- <ip> --allow host,host --read host,host
```

A box that turned egress on before 1.86.0 has the older setup, under which a
tool could leave the fence (and, before 1.84.4, browser tasks never start).
Update it first, then run `npm run enable-egress -- <ip>` again (the host lists
are kept when you leave out `--allow` and `--read`), restart the assistant,
then `--prove`. In that order: an assistant older than 1.86.0 cannot use the
new cgroup, and its tools would refuse to start until it is updated.

Restart the assistant when the client is not mid-conversation, then prove it:

```
npm run enable-egress -- <ip> --prove
```

The proof runs as root through havn-admin (only root can move a process from
an ssh session into the assistant's tools cgroup) and checks, from inside that
cgroup, that a connection by name, by address, a DNS lookup and ssh on the box
all fail, and that a port the tools themselves opened is reachable from inside
but not from outside, while the same command outside the cgroup still works.
It also checks that a process of the assistant's user inside the cgroup cannot
move itself out, that `havn-egressd` moves the assistant's own shell in, and
that it refuses a process that is not the assistant's. If it cannot join the cgroup it says "nothing was proven" and fails, rather
than reporting the checks as blocked. Last, it checks that `egress.env` says
`EGRESS=enforce`: on a box where the fence is installed but switched off it
fails there, with "the fence is installed but switched off".

When it finishes you'll see the MOTD on login:

```
Havn: provisioned, awaiting first-run setup.
  First enroll and verify the witness from the operator machine. See docs/HOSTED-VPS.md.
  Log in as havn-admin (havn itself cannot log in over ssh). Setup by hand:
    sudo -u havn -H bash -c 'cd /opt/havn && npm run setup'
  Full finishing steps, web setup included: docs/HOSTED-VPS.md in the repo.
  When setup is done:
    sudo node /usr/local/lib/havn/havn-root.mjs import-env && sudo /usr/local/lib/havn/witness-bootstrap apply && sudo systemctl enable --now havn
```

Provisioning leaves the systemd unit **registered but disabled**: the
service has nothing to run on yet. That is the point of the finishing steps.

## Mandatory witness enrollment for new boxes

Every new hosted installation needs a unique, never-reused name (40 characters maximum including the prefix). Serialize enrollment for a given name. The registry hides retired names and its issue endpoint rotates credentials. Check the operator inventory including retirements before choosing the name. Never use a retired name for a new customer.

The Vultr provisioner runs this step automatically. Before it sends credentials, the SSH endpoint must return the random per-install value delivered through the authenticated provider API. For manual cloud-init installations, first verify the SSH host key for the exact IPv4 address. From your operator machine, set the two witness environment variables above and run this before either web or terminal setup.

```bash
npx tsx scripts/hosted/new-witness.ts enroll <box-name> <IPv4>
```

The operator secret stays local. The new box receives only its own token over SSH stdin. Its empty append-only log must verify and match the empty Cloudflare chain. The box sends a full check and the operator independently checks its receipt before web setup can start. No synthetic customer event is required. Root keeps the pending settings separate until setup imports the owner's settings. The web handoff then applies them using the root tool. Service starts check the local configuration offline so an outage at the witness cannot interrupt a configured assistant.

Withhold the setup link on failure. If a token was staged but verification failed, fix connectivity and use the same command with `verify` in place of `enroll`. This repeats the full check without issuing a new token. Never retry a creation blindly. If issuance was interrupted before staging, reconcile the named registration manually. After first start, confirm a fresh hourly heartbeat and daily check via the operator status endpoint. Compare the chain after the first audited action. Any unmatched event, conflict or stale check blocks sign-off.

## If provisioning fails

`cloud-init status --long` says `error` and `/var/log/havn-provision.log` is
the place to look. The MOTD only appears when the script ran to its end, so
no MOTD on login means it stopped early. Two failures the template now guards
against, in case they show up in a different costume:

- **`node --version` prints v18.** The NodeSource installer was piped into
  bash and a child process ate the rest of the script from stdin (debconf's
  "pending kernel upgrade" dialog does this when `package_upgrade` installs a
  newer kernel than the image boots). The template runs the installer from a
  file and fails loudly if Node is not 22.
- **`sudo: Account or password is expired` at the clone step.** Hetzner's
  vendor-data sets and expires a root password; sudo checks the invoking
  user's (root's) account and refuses. The template switches to `havn` with
  `runuser`, whose PAM stack has no account phase.

Fix the template, then rebuild rather than repair: regenerate the user-data,
`hcloud server delete <name>`, and run the create command again. Ten minutes,
and it proves the fix instead of leaving a hand-patched box behind.

## Finishing steps: web setup (recommended)

Send the client a link and let them finish setup themselves, with no SSH
session for you. As `havn-admin`, once cloud-init has finished:

```bash
# as havn-admin
sudo node /opt/havn/dist/scripts/hosted/enable-setup.js <ip-with-dashes>.sslip.io
```

It installs Caddy with an edge that exposes only `/setup` and the sign-in
relay's hand-off (`/connect/handoff`, which the app refuses unless the relay
signed it), starts
`havn-setup.service`, and prints the link. Send it to the client. On the
page they make a Telegram bot, tap Start in it to pair (no chat id to look
up), and paste their AI key. They are not asked their name or city there: the
assistant asks in the first Telegram chat. When they finish:

- their keys go into the vault, and the settings are written without
  secrets. On a box in `/opt/havn` that file is `store/setup-env` (havn
  cannot write `/etc/havn/havn.env`); the hand-off imports from it only the
  keys setup writes, into `havn.env`, before it starts the assistant (web
  setup runs only on a box in `/opt/havn`);
- the assistant says hello in their Telegram and asks its welcome questions
  (name, its own name, city, tone, what they do), at most three replies' worth;
- the setup server (which runs as `havn`, with no sudo) writes
  `store/setup-finished` and exits, and the root-owned `havn-setup-done.path`
  retires the setup units and enables and starts `havn.service`;
- the link is used up, and `/setup` is a 404 from then on.

The link works once and expires in 48 hours. To send a new one, as
`havn-admin` (havn cannot log in; DenyUsers havn):

```bash
sudo -u havn -H /usr/bin/node --import /opt/havn/dist/src/hosted/node-paths.js /opt/havn/dist/scripts/setup-web.js --issue-link <hostname>
```

A Claude subscription sign-in is not offered on a hosted box. A client with no
AI account of their own can run on a key you supply (see
`docs/MANAGED-AI-KEY.md`); otherwise the client enters their own API key at this
step. Email is connected afterwards, in chat. Teams boxes still use the SSH steps below.

If the client opens the link while `havn-setup` is down, Caddy's error log
(the journal, root-only) may record the request URL with the token. Reissue
the link if that matters to you; the access log always redacts it. Run
`enable-teams` later as usual; it rewrites the same Caddyfile.

## Finishing steps (interactive, over SSH; Teams, or if you prefer)

The wizard and the credential flows are interactive by design; budget 20–30
minutes the first time. All as the `havn` user: `havn` cannot log in over
ssh (DenyUsers havn), so log in as `havn-admin` and run `sudo -u havn -H bash`.

### 1. Run the setup wizard

```bash
# as havn (sudo -u havn -H bash, from havn-admin)
cd /opt/havn
npm run setup
```

On a box in `/opt/havn` the wizard writes its settings to `store/setup-env`.
Import them as `havn-admin` before you start the service:
`sudo node /usr/local/lib/havn/havn-root.mjs import-env`.
On a new installation follow it with `sudo /usr/local/lib/havn/witness-bootstrap apply` before enabling Havn.

Answer the questions (platform, AI access, email, voice, websites, bot token) as on any
install. A box on the managed AI key is not asked about AI access or voice.
Two VPS-specific notes:

- The Telegram bot token and chat id go in during the wizard or into `.env`
  after; either way, the bot polls outbound; nothing needs to be exposed.
- If the wizard offers to install a background service, **decline it**: the
  box already has the system-wide `havn.service`, and the wizard's user-level
  unit would fight it. (Exact prompt wording: confirm during pilot.)

### 2. Sign in to Claude (*verify during pilot*)

There is no browser on the box, so the standard `auth login` flow needs a
detour. Two candidate paths, **neither yet proven on a headless Havn VPS**:

- **Token flow (preferred):** run the bundled engine's token generator on any
  machine with a browser (your Mac is fine, from any Havn checkout):

  ```bash
  node_modules/@anthropic-ai/claude-agent-sdk-*/claude setup-token
  ```

  Sign in as the account carrying the client's Pro/Max plan, then put the
  resulting token in the VPS's `.env` as `CLAUDE_CODE_OAUTH_TOKEN=...` (on a
  box in `/opt/havn`, with env-set: see "Settings on a box in /opt/havn"). The
  systemd unit exports `.env` into the service environment, which is how the
  engine should pick it up. *Pilot check: confirm the engine honours the token
  from `.env` on this box (`--selftest --live` below proves it either way).*

- **URL-paste flow:** some CLI versions print a sign-in URL you can open on
  another device and paste the code back into the SSH session. *Pilot check:
  see whether the bundled binary offers this.*

Fallback that definitely works today: an Anthropic **API key** in `.env`
(`AGENT_RUNTIME=ai-sdk`, `AI_PROVIDER=anthropic`, `ANTHROPIC_API_KEY=...`),
billed per use. See `docs/SETUP-GUIDE.md > Signing in`.

### 3. Connect Gmail with gog

`gog` is already installed at `/usr/local/bin/gog`. Confirmed end-to-end on
havn-test (178.156.205.93) on 2026-08-23. Two headless wrinkles, both solved:

- **Keyring.** Headless Linux has no Secret Service, so gog's default token
  store won't open. Switch to the file backend:

  ```bash
  gog config set keyring_backend file
  ```

  (That's a config key, not a CLI flag.) File-backend tokens are encrypted
  with `GOG_KEYRING_PASSWORD`. Put it in `.env` (on a box in `/opt/havn`,
  with env-set: see "Settings on a box in /opt/havn"; systemd's `EnvironmentFile`
  picks it up for the service automatically), but it must **also** be
  exported by hand in any interactive SSH session, since `.env` isn't
  auto-sourced by a plain shell:

  ```bash
  export GOG_KEYRING_PASSWORD=<same value as in .env>
  ```

  Skip that and `gog auth doctor` fails with `GOG_KEYRING_PASSWORD is not set
  in a non-interactive process`.

  **Extracting the password from `.env` with `cut`: use `-f2-`, not `-f2`.**
  A password from `openssl rand -base64` routinely ends in `=` padding, so
  the line has two `=` characters (`KEY=value=`). Plain `cut -d= -f2` keeps
  only the text between the first two `=` and silently drops the padding:
  the value you export is one character short of what's actually in `.env`.
  This is dangerous specifically because it's *consistent*: every command
  that reads `.env` with the same broken `cut` keeps agreeing with itself,
  and `gog auth doctor` reports `ok`, right up until something else parses
  `.env` correctly (systemd's `EnvironmentFile=`, for one) and gets a
  different value than what's actually encrypting the keyring on disk. That
  mismatch surfaces as `aes.KeyUnwrap(): integrity check failed` on a real
  send, with nothing in the error pointing back at a shell one-liner. Use
  `cut -d= -f2-` (trailing dash: take field 2 onward) or
  `sed 's/^[^=]*=//'` instead.

  **Restart the service after any `.env` edit.** `EnvironmentFile=` only
  loads at service start: a running `havn` process keeps its stale
  environment even after you edit `.env` and re-export the value by hand in
  your own shell. Confirmed on havn-test: the service ran a full day with a
  keyring password `.env` didn't have yet, and every automated send (e.g.
  the `/support` command) failed until `sudo systemctl restart havn`. Don't
  just trust `systemctl is-active` to confirm a restart picked up a new
  value; check the running process's real environment:

  ```bash
  sudo systemctl restart havn
  PID=$(systemctl show havn --property=MainPID --value)
  cat /proc/$PID/environ | tr '\0' '\n' | grep GOG_KEYRING_PASSWORD   # same user, no sudo needed
  ```

- **Optional: Google Drive for the files panel.** To add read-only Drive, use
  this sign-in instead of the Gmail one below (add `--remote --step 1` and
  `--step 2` as shown there):

  ```bash
  gog auth add <your Gmail address> --services gmail,calendar,drive --drive-scope readonly --gmail-scope send --extra-scopes https://www.googleapis.com/auth/gmail.modify
  ```

  It adds read-only Drive for the files panel. On a self-installed assistant,
  this sign-in also lets the assistant's own Google tool read Drive. A hosted
  assistant normally connects Drive with `/connect drive` through the relay
  once the provider has updated it. On a hosted assistant that uses the
  sign-in relay, the files panel only shows Drive connected with
  `/connect drive`; a gog sign-in that includes Drive is ignored there.

- **OAuth without a browser.** Use gog's built-in remote flow: no listener,
  no open port needed, which fits these boxes better than SSH port-forwarding
  the callback (ufw denies all inbound, remember):

  ```bash
  gog auth add you@gmail.com --services gmail,calendar --gmail-scope send --extra-scopes https://www.googleapis.com/auth/gmail.modify --remote --step 1
  ```

  This prints an `auth_url`. Open it in a local browser, complete consent,
  then copy the (broken) `127.0.0.1:...` redirect URL from the browser's
  address bar and finish the flow:

  ```bash
  gog auth add you@gmail.com --services gmail,calendar --gmail-scope send --extra-scopes https://www.googleapis.com/auth/gmail.modify --remote --step 2 \
    --auth-url '<full redirect URL>'
  ```

  **The `--auth-url` value must be single-quoted.** It contains unescaped
  `&`, which bash reads as background-job separators; paste it unquoted and
  the command silently receives only the fragment before the first `&` (no
  `code=` param), while the discarded remainder shows up as bogus background
  "commands". Don't try to fix a parse error by stripping `http://` or the
  host either; that makes it worse: Go's URL parser then rejects it with
  `first path segment cannot contain colon`. OAuth codes are single-use and
  short-lived, so after a couple of mangled attempts don't try to salvage
  one: rerun `--step 1` for a fresh code and do `--step 2` once, correctly
  quoted.

**Common follow-on failure** (dedicated clients only; the shared Havn project
has both APIs on): Gmail works but Calendar 403s with
`accessNotConfigured`. Cause: the OAuth client's GCP project has the Gmail
API enabled but not the Calendar API. Fix in Cloud Console → **APIs &
Services → Library → Google Calendar API → Enable**, wait ~1-2 minutes, no
re-auth needed.

**Multi-account boxes:** anything in the app that calls `gog` without an
explicit `--account` (the support-request emailer, for one) resolves the
account from `skills/gmail/SKILL.md`'s `Account:` (or hand-edited `Default
account:`) line, not from gog's own "exactly one stored token" fallback.
That fallback is unusable the moment a box has more than one Google account
authorized, which happens easily once accounts get added by hand outside
the setup wizard's two-address limit. If you add accounts manually, keep
that line pointing at whichever address should be the default sender.

**Which OAuth client.** Hosted boxes use the shared Havn Google app: copy
`havn-google-oauth-client.json` from the operator's secrets folder to the box
and run `gog auth credentials set` on it before `auth add`. There is no
per-client Cloud project to create. The app is unverified for now, so it is
capped at 100 Google accounts in total; `docs/CLIENT-EMAIL-ONBOARDING.md`
Part 1 has the details, the step-by-step, and the fallback to a dedicated
client.

### 4. Connect Outlook, if the client is on Microsoft 365

Much shorter than the Gmail section above, because none of what makes that one
long applies: no keyring, no OAuth client to create, no URL to paste back.

The app registration ships with the product, and the sign-in uses Microsoft's
device code flow, which was picked precisely because a headless box has no
browser and no redirect URL to listen on.

```bash
node dist/scripts/ms-auth.js start --account them@theircompany.com
```

That prints a Microsoft URL and a short code and returns immediately, so it is
safe over SSH. Send both to the client. Once they say they have signed in:

```bash
node dist/scripts/ms-auth.js finish --account them@theircompany.com
node dist/scripts/ms-auth.js status
```

The code expires after fifteen minutes; rerun `start` for a fresh one. Tokens
go into the encrypted vault, one entry per mailbox, so `.env` needs nothing
added and a second mailbox cannot overwrite the first.

Two stalls worth knowing before you are on a call with someone:

- The consent screen marks the publisher unverified. Expected, they can
  continue.
- "Needs admin approval" means the tenant blocks third-party apps. Their M365
  admin has to approve it once. Retrying will not help.

Full walk-through, including what to tell the client at each step:
`docs/CLIENT-EMAIL-ONBOARDING.md > Part 2`.

### 5. Verify, then start the service

```bash
node dist/src/index.js --selftest --live   # one real model call; proves credentials
sudo systemctl enable --now havn
systemctl status havn
journalctl -u havn -f
```

Message the bot. Say hello.

## Tailscale mode, day two

With Tailscale baked in, the box appears in your admin console under the
client's hostname. `ssh havn-admin@havn-marina` works from any of your devices on
the tailnet (Tailscale SSH: no keys to manage per-box), and the public
internet sees a machine with zero open ports. If you skipped Tailscale at
provision time you can add it later: install per tailscale.com/download, then
`sudo tailscale up --ssh`, then close the SSH hole with
`sudo ufw delete allow OpenSSH` (both as `havn-admin`).

## Teams instead of Telegram

One Azure Bot per install, like one BotFather bot per install. Do this after
the box is provisioned and `npm run setup` has run (choose Teams there, leave
the credentials blank).

1. **Expose the webhook.** On the box, as `havn-admin`:

   ```bash
   sudo node /opt/havn/dist/scripts/hosted/enable-teams.js <ip-with-dashes>.sslip.io
   ```

   It runs only from the root-owned `/opt/havn`. A box still on
   `/home/havn/havn` is refused until it moves (`npm run move-to-opt -- <box>`).

   Use the box's public IP with dots replaced by dashes (`5.161.197.79` →
   `5-161-197-79.sslip.io`), or a subdomain you control that points at the IP.
   It prints the messaging endpoint.

2. **Register the bot.** On your machine, signed in to `az` with an account
   that can create app registrations and Azure Bot resources:

   ```bash
   npm run teams-register -- <name> <hostname>                # in the tenant az is signed in to
   npm run teams-register -- <name> <hostname> --tenant <id>  # a specific tenant
   ```

   Bots are single-tenant (Azure no longer creates multi-tenant ones), so
   the app installs only in the tenant it is registered in. For a firm that
   wants the bot in its own Microsoft 365 tenant, register it there: sign in
   with an account that can create app registrations in that tenant, or pass
   `--tenant`. It prints the lines for the box's `.env`: `TEAMS_APP_ID`,
   `TEAMS_APP_SECRET`, and `TEAMS_TENANT_ID`. Paste them in (on a box in
   `/opt/havn`, with env-set: see "Settings on a box in /opt/havn"; or use `/secret set`
   for the secret once the bot is up), then `sudo systemctl restart havn`.
   The secret expires in 24 months; note the date next to the box in your
   records, as with the Claude token.

3. **Build the Teams app package.** On your machine:

   ```bash
   npm run teams-manifest -- --app-id <TEAMS_APP_ID> --name "<assistant name>"
   ```

   Writes `deploy/rendered/<slug>-teams.zip` (the assistant name, lowercased, with dashes).
   The package includes the default Havn "H" icon. To use a custom icon, drop
   a 192x192 `color.png` and 32x32 `outline.png` (white on transparent) into
   `deploy/teams/` before running the command, or pass `--color-icon <path>`
   and `--outline-icon <path>`.

4. **Install it in Teams.** The user opens Teams → Apps → Manage your apps →
   Upload an app → Upload a custom app, picks the zip, and opens the chat.
   If the tenant blocks custom uploads, their Teams admin publishes the same
   zip to the org catalog (Teams admin center → Teams apps → Manage apps →
   Upload new app) and the user installs it from there.

5. **Claim the chat.** Adding the app makes the bot announce the chat id (the adapter treats the install event as `/chatid`; sending `/chatid` shows it again). Put that id in
   `ALLOWED_CHAT_ID` in `.env` (on a box in `/opt/havn`, with env-set) and restart the service.

What works: text with Markdown, typing indicator, approval buttons (a card
takes one answer; a second click is refused, which matters on desktop where
the buttons stay on screen after a click), and files and images in both
directions (see "Files into Teams" below). Replies arrive as one message rather
than streaming in: Teams desktop renders an activity as first sent and only
picks up later edits when the client resyncs, so a streamed reply stayed
invisible there (mobile and web were fine) until the user quit and reopened
Teams. Sending each reply whole is reliable everywhere, and Teams throttles
bot edits to one per second anyway, so little was lost. Voice: Teams
offers no voice-memo mic in bot chats (a product limitation, not policy), so
tell users to dictate with the keyboard mic and send text. An audio file
shared into the chat does get transcribed (needs OPENAI_API_KEY), but
getting a recording into Teams is clunky enough that dictation is the story
to sell. For a real voice conversation, point them at the voice page: with
the edge enabled for it (`--voice`), the user sends `/voice ui` in the chat
and gets their own expiring link. See "Voice UI" below.

Note that `/voice` on its own is a different feature (spoken replies) and is
still not worth enabling on Teams: there is no bot voice bubble, so each
spoken reply arrives as a file to accept rather than something you can just
listen to, and turning it on also disables streaming. What does not work,
yet: group chats and channels. The consent flow below is personal-chat only,
which is Microsoft's limit, not ours.

### Files into Teams

An image under 1 MB arrives in the message, like any picture. Anything else
(a PDF, a CSV, a screenshot too big to inline) asks first: the assistant
sends a card with Allow and Decline, and on Allow the file goes into the
user's own OneDrive and appears as a file card in the chat. That ask is
Microsoft's flow for a bot writing a file, not a confirmation we added, and
it only exists in personal chats.

Clicking Allow the next morning on a card sent last night works. A card
nobody answers expires after a day, and the assistant says so if it is
clicked later.

The app manifest carries `"supportsFiles": true`, which is what makes any of
it available. A package built before 2026-09 already has it.

## Browser automation

The assistant's browser tools work on the box, in their sandboxed form: a
clean headless Chromium with no logins, fine for public pages. There is no
Google Chrome and no screen, so the tools drive Playwright's bundled Chromium
instead, and `/browser start` (your own Chrome with your sessions) does not
apply here.

Boxes provisioned from this release on get the browser and its system
libraries at first boot. A box provisioned earlier needs them once. Move it
to `/opt/havn` first (`npm run move-to-opt -- <box>`): root must never run
code from `/home/havn/havn`, which the assistant can change. Then, as
`havn-admin`:

```bash
sudo node /opt/havn/node_modules/playwright-core/cli.js install-deps chromium
```

then, as `havn` (the browser downloads into its home):

```bash
cd ~/havn && node node_modules/playwright-core/cli.js install chromium
```

No restart needed: the browser launches on demand. Symptoms of a box that is
missing them: every browser action fails with "Target page, context or
browser has been closed" (libraries missing). "Chromium distribution 'chrome'
is not found" means the install predates this fix and still asks for Google
Chrome; `/update` brings the fix.

### How many tabs

Measured on havn-test (1.9 GB, 2 GB swap) with the service running, loading a
real article in each tab:

| State | Memory still free |
|---|---|
| No browser | 1459 MB |
| Browser up, no page | 1439 MB |
| 1 tab | 1384 MB |
| 2 tabs | 1330 MB |
| 3 tabs | 1280 MB |
| 4 tabs | 1218 MB |

The first tab costs about 75 MB and each one after it about 55 MB, and closing
the browser returns all of it. So the tab count is not the limit anyone hits:
the assistant's own peak is around 900 MB on a busy turn, so what actually
squeezes a 2 GB box is a browser left open across a long answer, not a fourth
tab. Three concurrent tabs is comfortable; leaving the browser up all day is
not. The `browse` skill tells the assistant to close it when the task ends.

Heavier pages cost more than the article measured here, an app-like page with
a video or a large table more again, so treat the table as a floor rather than
a budget.

## Memory and swap

These boxes have 1 to 2 GB of RAM and the images ship with no swap at all.
Without it the kernel kills a process outright rather than paging one out, so
a Chromium launch or an `npm ci` dies with no error anyone can read, and the
assistant simply stops mid-task.

Boxes provisioned from this release on get a 2 GB swapfile at first boot, with
`vm.swappiness=10` so it is kept for real pressure rather than paging out an
idle assistant. A box provisioned earlier needs it once, as `havn-admin`:

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-havn-swappiness.conf
sudo sysctl -w vm.swappiness=10
```

Check it with `swapon --show` and `free -m`. Nothing needs restarting.

## Service log rotation

Since 1.91.0 (card #308) the service and web setup log to the journal:
`journalctl -u havn` (and `-u havn-setup`). journald rotates it on its own.
They used to append to `logs/service.log`, but systemd opens an `append:` file
as root and follows symlinks. `havn` owns `logs/`, so a tool could replace the
log with a link to, say, `/etc/sudoers.d/x` and have root write there at the
next start. `npm run lock-box` moves an older box over.

The app's own logs in that folder (daily sync, for example) are still
files, written by `havn` itself, and rotate every `*.log` weekly, or as soon as one
passes 20 MB, keeping four compressed copies (`/etc/logrotate.d/havn`).

Two details matter if you ever change it:

- **It copies, then truncates.** A writer holding a log open would keep
  writing to a renamed file while the new one stays empty, which looks like
  a quiet, healthy box.
- **It runs as havn** (`su havn havn`). havn owns the logs folder, and root
  rotating in a folder the assistant can write would let a planted symlink
  truncate any file on the box.

A box moved to `/opt/havn` (`npm run move-to-opt`) already has it: the move
writes it. Moving is the better fix for an old box. A box that must stay on
`/home/havn/havn` for now needs it once. First, as `havn`, give any log root
wrote (web setup's `setup.log`) back to havn. havn rewrites it in its own
folder; root never changes anything in there, where a planted link could
point it anywhere:

```bash
# as havn (sudo -u havn -H bash)
for f in ~/havn/logs/*.log; do [ -O "$f" ] || { cat -- "$f" > "$f.new" && mv -f -- "$f.new" "$f"; }; done
```

Then, as `havn-admin`, write the config (root writes only `/etc`), rotate
once now and check it. logrotate does the rotation itself as havn
(`su havn havn`):

```bash
sudo tee /etc/logrotate.d/havn >/dev/null <<'EOF'
/home/havn/havn/logs/*.log {
  su havn havn
  weekly
  maxsize 20M
  rotate 4
  compress
  delaycompress
  missingok
  notifempty
  copytruncate
}
EOF
sudo logrotate -v -f /etc/logrotate.d/havn
```

Nothing needs restarting. The audit log in `/var/lib/havn-audit` is
append-only on purpose and is not rotated.

## Voice UI

The voice page is a browser UI for talking to the assistant: hold to speak,
it transcribes, answers, and reads the answer back. `/voice/live` (linked from
the voice page) is a live conversation instead: the assistant listens while it
talks, can be interrupted, and hands real work to the assistant in the
background. It needs `OPENAI_API_KEY` on the box (billed per second of
conversation to that key) and HTTPS for the microphone. Enable both on the edge:

```
# as havn-admin
sudo node /opt/havn/dist/scripts/hosted/enable-teams.js <hostname> --voice
sudo systemctl restart havn
```

That opens `/voice` through Caddy and records `PUBLIC_HOSTNAME` in `.env`.
The restart is what makes the assistant aware of its own address.

**Run those two commands again after any update that adds an API route.**
The edge proxies an explicit list of paths, so a box whose Caddyfile predates a
route gets a 404 from Caddy for something that works perfectly in local
development. 1.20.0 added `/api/speak`, so every box updating into it needs this
once; the page answers in text and says it could not speak until you do.
1.22.0 added `/api/voice-session`, which is how the page signs in: a box that
404s it shows the voice page and then tells every user their link has expired.
1.32.0 added `/api/live/calls` and `/api/live/end`: without them the Calls list
says the edge needs updating, and a closed page leaves its call running until
the five-minute idle close instead of ending it at once.

**Nothing in the edge config is a credential.** Each user mints their own
link by sending `/voice ui` in their chat; the app validates it. Links
expire (`VOICE_LINK_TTL_HOURS`, default 12), minting a new one cancels the
previous, and `/voice ui revoke` kills it immediately. The link is scoped to
the chat that minted it, so it opens that assistant and no other.

**The link signs a browser in and then closes behind you.** Opening it trades
the token for a session cookie (`HttpOnly`, `SameSite=Lax`, `Secure` behind the
edge). The token keeps working for `VOICE_LINK_GRACE_MINUTES` after that first
use, default 10, so opening it on the machine you read the message on and then
on your phone both work. After the window it is dead, and so is the copy left
in browser history, in a `Referer`, or in an access log nobody redacted. Set
the grace to 0 for strict single use.

Sessions inherit the link's expiry rather than restarting the clock, so
"expires in 12h" stays true. Revoking or re-minting kills every session the
link opened, which is what makes `/voice ui revoke` the right answer to a lost
phone. Reopening the link on a browser that already used it works regardless
of the window, because the cookie is what answers, not the URL.

This exists because the earlier design put `HTTP_BEARER_TOKEN` in the URL
and in `/etc/caddy/Caddyfile`, which made whoever provisioned the box a
permanent key-holder for every user's assistant, and made rotating the token
a redeploy. It does not make the operator powerless: root can read `.env` and
the SQLite database either way. What it removes is the standing key that sat
in a file the operator already had open, so reaching a user's assistant now
takes a deliberate act.

Tell users plainly that the link is a password. Anyone holding it during its
grace window can sign a browser in, so it should not be forwarded or pasted
into a chat. Once the window closes, the thing worth protecting is the browser
it was opened in.

## Edge access log

Caddy writes one JSON line per HTTPS request to `/var/log/caddy/access.log`,
rotating at 10MiB and keeping five files (roughly 50MB, capped). Useful for
"who is hitting this box" and for confirming what did or did not fetch a
voice link.

Three fields are redacted as they are written, and all three matter:

- **`?token=` becomes `REDACTED`.** A voice link carries its credential in the
  query string; logging it verbatim would put working links on disk.
- **`Authorization` and `Cookie` are dropped.** The voice page replays the same
  token as a bearer header on every API call, so redacting only the query
  string would leak it through the other door.
- **Client addresses are masked** to /24 (IPv4) and /48 (IPv6). Enough to tell
  a datacentre crawler from a person, not enough to follow one around.

Reading it:

```
sudo tail -n 50 /var/log/caddy/access.log   # as havn-admin | jq -c '{ts,status,uri:.request.uri,ua:.request.headers["User-Agent"][0]}'
```

Existing boxes pick this up on the next `enable-teams` run. Pass every flag
the box already uses (`--web`, `--voice`) on that run: it rewrites the whole
edge config, so a flag left off closes that page.

## Email alerts

Off by default. The client turns it on by asking ("turn on email alerts"); no
file is edited and nothing needs setting up on the box. It works on Gmail and
Outlook mailboxes the box is already connected to. Outlook needs mail read
access, which connections made through this runbook already have.

- It checks new mail about every 10 minutes and messages the client only for
  mail that cannot wait until tomorrow. The first run marks existing mail as
  seen, so nothing old alerts.
- A daily limit of 300 emails checked applies. Past it, only VIP mail alerts
  until the next day.
- Quiet hours are 22:00 to 07:00 box time; VIPs come through. Pause (1 hour,
  until tomorrow morning, 1 day, 1 week, or until turned back on) beats quiet
  hours and survives a restart.
- Two optional settings in `.env` pick the models for the ai-sdk runtime:
  `AI_MODEL_CHEAP` and `AI_MODEL_STRONG`. Leave them unset unless asked.
- To check it works after an update, have the client say "email alerts on",
  then "replay 7" to see what would have alerted in recent mail (up to 14
  days back, checking the newest 60 emails). Replay sends nothing.

## Updates, snapshots, backups

- **OS:** unattended-upgrades applies security patches automatically. Kernel
  updates still want an occasional reboot: `sudo reboot` as `havn-admin` in a quiet moment;
  the service starts on boot once enabled.
- **App:** the `/update` command works as on any install, and no token is
  involved. On a box in `/opt/havn`, root does the work; see "Updating a box
  in /opt/havn" for the steps, the status file
  (`/run/havn-update/status.json`), the backups in `/var/backups/havn` (the
  two newest are kept) and how to roll back by hand. The unit is
  `Restart=always`, so the assistant restarts itself once the files are in
  place, tells the client to hold off, and messages them when it is back.
  Nothing to do over SSH. The next three notes in this list are for a box
  still on `/home/havn/havn`, which `/update` keeps working on until you move
  it. On an older box, `/update` ends with "Restart the service to activate"
  and means it: `sudo systemctl restart havn`.
- **A restart is a gap, and on Teams the gap loses messages.** Teams pushes
  each message once, so anything sent while the app is down gets a 502 from
  Caddy and is gone rather than late (Telegram is fine: it polls, and holds the
  backlog). Two things narrow the gap on a Teams box, both applied by
  `enable-teams`: the Caddyfile holds a webhook for up to 15 seconds waiting for
  the app to come back, and a drop-in at
  `/etc/systemd/system/havn.service.d/restart-delay.conf` lowers `RestartSec`
  from 70 to 5. The 70 seconds in the shared unit is there so a new Telegram
  poller does not start inside Telegram's ~60s `getUpdates` conflict window; a
  webhook box has no poller, and every one of those seconds is a message it
  cannot receive. **Re-run `enable-teams` on any box provisioned before
  1.20.1** to pick both up, with `--web` and `--voice` if the box has them:
  the run rewrites the whole edge config, and a flag left off closes that page.
- **Old layout only: do not update a hosted box with `git pull`.** The updater replaces engine
  files in place rather than pulling, so git on a box that has ever run
  `/update` still points at whatever commit was cloned and reports a long list
  of modified files. `git pull` fights that working tree, and `git reset --hard`
  would take the client's `CLAUDE.md` with it. To force an update without the
  chat, run the same code path the command uses and then restart:

  ```bash
  cd ~/havn
  node -e "import('./dist/src/updater.js').then(m=>m.applyUpdate()).then(r=>console.log(r.message))"
  sudo systemctl restart havn
  ```

  **Boxes provisioned before 2026-08-23** run an updater that prunes its own
  build tools (`npm install --production`, then `tsc: not found`); run the
  commands above once to get past it, after which `/update` works.
- **Snapshot before app updates.** Every provider above does whole-disk
  snapshots (Hetzner/DO/Vultr one click or one CLI call; OVH via the manager).
  A snapshot taken while the service runs is fine for this workload (SQLite
  is crash-safe), but `sudo systemctl stop havn` first makes it perfect.
- **What actually needs backing up** if you'd rather not pay for snapshots:
  `.env` (on `/opt/havn`, `/etc/havn/havn.env`), `PERSONALITY.md`,
  `CLAUDE.md` (on `/opt/havn`, in `owner/`), `store/` (SQLite), `skills/`,
  `decisions/`, and gog's config/token store in the havn user's home. A tar of
  those restores onto a freshly provisioned box.
- **Remember snapshots contain secrets** (`.env`, tokens). Provider-account
  security is part of the client's security.

### Known limits of the root-owned layout

- **Workspace `.git` check to exec (R8): gone in 1.96.0.** Shared
  workspaces were removed, so the bot no longer runs git on a folder the
  assistant can write, and nothing runs git outside the egress fence.
- **First-boot provisioning runs built code as root once (R23).** The
  cloud-init run installs the browser libraries and sets up egress with
  code from the release it just built. It trusts that release (sha256 checked)
  for that one run. Later updates never run built code as root.
- **`$` is allowed in settings values (R17).** systemd may expand `${NAME}`
  inside the env file. It can only change that value, never add a key. It is
  allowed because some passwords (IMAP) contain `$`.

## Rebuild from scratch

A restore continues an existing identity and chain. Preserve the original instance and witness credentials while you compare the backup to the existing witness. Do not run new-box enrollment on a restored log or reset the witness head. Keep the replacement offline until the operator has reconciled the chain, restored the matching settings and confirmed an authenticated full check. Recovery needs separate operator review before startup.

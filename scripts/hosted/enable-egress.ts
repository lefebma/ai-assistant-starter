/**
 * Turn on the egress allowlist on an existing hosted box (card #231). Run from
 * your own machine, after `npm run split-admin` and once the box runs a
 * release with egress:
 *
 *   npm run enable-egress -- <ip-or-host> [--allow host,host] [--read host,host]
 *
 * New boxes get the same from cloud-init. As root (through havn-admin) this:
 *   - installs nftables if it is missing
 *   - writes /etc/havn/egress.env (root-owned: the assistant cannot widen its
 *     own allowlist) with EGRESS=enforce, the cgroup and the host lists
 *     (cloud-init writes EGRESS=off instead: installed, switched off)
 *   - writes /usr/local/sbin/havn-egress-rules, which makes the tools cgroup
 *     (/sys/fs/cgroup/havn-tools, root-owned), clears out anything left in it
 *     and loads the nftables rule; a systemd drop-in runs it before every start
 *   - installs havn-egressd, the root service that moves a tool into the
 *     cgroup (egress-helper.ts, card #307); only root can move a process in or
 *     out, so a tool cannot leave
 *
 * It does not restart the assistant. Restart it (systemctl restart havn) when
 * the client is not mid-conversation, then run with --prove (as root, through
 * havn-admin) to check that a
 * process in the tools cgroup cannot connect out on its own.
 *
 * Safe to re-run: files are rewritten, the host lists replaced only when given.
 */
import { spawnSync } from 'node:child_process'
import { nftRules } from '../../src/egress/hosted.js'
import { DAEMON_PATH, EGRESSD_PY, EGRESSD_UNIT, HELPER_DIR, JOIN_PATH, JOIN_PY, SOCKET_PATH, TOOLS_CGROUP, TOOLS_CGROUP_REL, UNIT_CGROUP } from './egress-helper.js'

export const CGROUP_REL = TOOLS_CGROUP_REL
export const CGROUP = TOOLS_CGROUP
export const PORTS: [number, number] = [47000, 47999]

/** A host list or approver as given on the command line: only characters a host rule can hold, so nothing reaches the shell. */
export function safeArg(v: string | null): string | null {
  if (v === null) return null
  if (!/^[A-Za-z0-9.*:,@\-]*$/.test(v)) throw new Error(`not a host list: ${v}`)
  return v
}

/**
 * mode: what EGRESS says in /etc/havn/egress.env. 'enforce' (the default, and
 * what `npm run enable-egress` always writes) turns the fence on. 'off' is for
 * cloud-init: every new box gets the whole fence installed (cgroup, rule,
 * havn-egressd, drop-in) but switched off, so turning it on later is one line
 * in egress.env and a restart. The owner turns it on at setup by answering yes
 * to the website question (deploy/root/havn-root.mjs importEnv).
 */
export type SetupExtras = { approver?: string | null; addRead?: string | null; mode?: 'off' | 'enforce' }

export function setupScript(allow: string | null, read: string | null, extras: SetupExtras = {}): string {
  allow = safeArg(allow)
  read = safeArg(read)
  const approver = extras.approver == null ? null : extras.approver === 'owner' ? 'owner' : 'operator'
  const addRead = safeArg(extras.addRead ?? null)
  const mode = extras.mode === 'off' ? 'off' : 'enforce'
  const keep = (k: string, v: string | null) => v === null
    ? `$(grep -E '^${k}=' /etc/havn/egress.env 2>/dev/null | cut -d= -f2- || true)`
    : v
  return `set -euo pipefail
command -v nft >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y nftables
command -v python3 >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y python3-minimal
install -d -m 0755 /etc/havn
ALLOW="${keep('EGRESS_ALLOW', allow)}"
READ="${keep('EGRESS_READ', read)}"
APPROVER="${keep('EGRESS_APPROVER', approver)}"
${addRead ? `for h in ${addRead.split(',').filter(Boolean).join(' ')}; do case ",$READ," in *",$h,"*) ;; *) READ="\${READ:+$READ,}$h" ;; esac; done
` : ''}cat > /etc/havn/egress.env.new <<EOF
EGRESS=${mode}
EGRESS_CGROUP=${CGROUP}
EGRESS_JOIN=${JOIN_PATH}
EGRESS_PORTS=${PORTS[0]}-${PORTS[1]}
EGRESS_ALLOW=$ALLOW
EGRESS_READ=$READ
EGRESS_APPROVER=$APPROVER
EOF
install -m 0644 -o root -g root /etc/havn/egress.env.new /etc/havn/egress.env && rm -f /etc/havn/egress.env.new
install -d -m 0755 -o root -g root ${HELPER_DIR}
cat > ${DAEMON_PATH}.new <<'EOF'
${EGRESSD_PY}EOF
cat > ${JOIN_PATH}.new <<'EOF'
${JOIN_PY}EOF
install -m 0755 -o root -g root ${DAEMON_PATH}.new ${DAEMON_PATH} && rm -f ${DAEMON_PATH}.new
install -m 0755 -o root -g root ${JOIN_PATH}.new ${JOIN_PATH} && rm -f ${JOIN_PATH}.new
cat > /etc/systemd/system/havn-egressd.service <<'EOF'
${EGRESSD_UNIT}EOF
# Card #307: tools that outlive the assistant are killed, so the kernel must be able to kill a cgroup (5.14+).
mkdir -p ${CGROUP}
[ -e ${CGROUP}/cgroup.kill ] || { echo "this kernel cannot empty a cgroup (cgroup.kill, Linux 5.14+): egress not set up"; exit 1; }
# Replacing the table is one transaction: the declare-then-delete line means a
# reload never leaves a moment with no rule, and never fails on a first load.
cat > /etc/havn/egress.nft <<'EOF'
table inet havn_egress
delete table inet havn_egress
${nftRules(CGROUP_REL, PORTS)}EOF
cat > /usr/local/sbin/havn-egress-rules <<'EOF'
#!/bin/sh
# Cards #231, #307. Run as root by havn-tools-guard.service before every
# start of havn.service: makes the tools cgroup (root-owned, so a tool cannot
# leave it), clears out any tool a previous run left behind, and loads the
# nftables rule. Never from havn.service itself: that unit reads the
# assistant's own .env, which its user can edit.
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
mkdir -p ${CGROUP}
echo 1 > ${CGROUP}/cgroup.kill
nft -f /etc/havn/egress.nft
EOF
chmod 0755 /usr/local/sbin/havn-egress-rules
install -d -m 0755 /etc/systemd/system/havn.service.d
# Card #307: the root steps run in a unit of their own. A '+' command in
# havn.service would run as root with the assistant's .env (PATH, LD_PRELOAD),
# which its user can edit.
cat > /etc/systemd/system/havn-tools-guard.service <<'EOF'
[Unit]
Description=Havn tools fence (cgroup and firewall rule for the assistant's tools)
PartOf=havn.service
Before=havn.service
Requires=havn-egressd.service
After=havn-egressd.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/havn-egress-rules
# Tools live outside havn.service, so stopping it does not stop them: this does.
# The rule stays loaded while the assistant is down: it holds only the tools
# cgroup, so a tool that somehow outlived the kill still cannot get out.
ExecStop=/bin/sh -c 'echo 1 > ${CGROUP}/cgroup.kill'
EOF
cat > /etc/systemd/system/havn.service.d/egress.conf <<'EOF'
# Cards #231, #307: tools run in their own root-owned cgroup, which may reach only
# the egress proxy. No root commands here: they run in havn-tools-guard.service.
[Unit]
Requires=havn-tools-guard.service havn-egressd.service
After=havn-tools-guard.service havn-egressd.service
[Service]
Environment=EGRESS=enforce
Environment=EGRESS_CGROUP=${CGROUP}
Environment=EGRESS_JOIN=${JOIN_PATH}
EOF
# Card #307: cron, at and the user's own systemd manager start jobs outside the
# fence, so a tool could hand them a command. Only root may use them.
printf 'root\\n' > /etc/cron.allow && chmod 0644 /etc/cron.allow
printf 'root\\n' > /etc/at.allow && chmod 0644 /etc/at.allow
crontab -r -u havn 2>/dev/null || true
if command -v atq >/dev/null; then for j in $(atq | awk '$NF=="havn"{print $1}'); do atrm "$j"; done; fi
HU=$(id -u havn)
systemctl stop "user@$HU.service" 2>/dev/null || true
systemctl mask "user@$HU.service" >/dev/null
systemctl daemon-reload
systemctl enable havn-egressd.service >/dev/null 2>&1
systemctl restart havn-egressd.service
for i in 1 2 3 4 5 6 7 8 9 10; do [ -S ${SOCKET_PATH} ] && break; sleep 0.5; done
[ -S ${SOCKET_PATH} ] || { echo "havn-egressd did not start"; exit 1; }
echo "egress set up (${mode}); restart havn to apply"
`
}

/** The unit's fixed PATH (card #308); EnvironmentFile cannot override it, the env allowlist drops PATH. */
export const UNIT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
/** What a backup can hold from the app (CODE_PATHS in deploy/root/havn-root.mjs; a test keeps them equal). */
export const BACKUP_CODE_PATHS = ['dist', 'node_modules', 'src', 'scripts', 'public', 'templates', 'docs', 'deploy', 'package.json', 'package-lock.json', 'tsconfig.json', 'VERSION', '.npmrc', '.mcp.json', '.claude', 'CHANGELOG.md', 'README.md', 'LICENSE', 'bin']

export interface LayoutPaths { root: string; etc: string; staging: string; backups: string; proc: string; home: string }
export const LAYOUT_PATHS: LayoutPaths = { root: '/opt/havn', etc: '/etc/havn', staging: '/var/lib/havn-update', backups: '/var/backups/havn', proc: '/proc', home: '/home/havn' }

/**
 * Card #308: the root-owned layout, appended to PROVE. Whether the box has
 * moved is read from root-owned state only (ruling R30): /opt/havn/dist a
 * directory of root's, /etc/havn/havn.env a regular file of root's, and the
 * unit's WorkingDirectory. None of the three: not moved, the old checks
 * stand. All three: the checks below. Any mix fails as partly moved.
 * Needs PROVE's `inside` and `$H`: as havn inside the tools cgroup (as a tool
 * would be), every write into the app, its settings or the tree itself must
 * be refused, and the owner's own files must stay writable. A write that gets
 * through is undone where it can be, and stops the check. Then, as root, the
 * settings the layout relies on, each captured first and then checked (no
 * pipes, as in lock-box). It never runs anything from the app tree or from
 * /home/havn as root: it only tests, stats and reads links there.
 */
export function layoutProve(p: LayoutPaths = LAYOUT_PATHS): string {
  const { root: R, etc: E, staging: S, backups: B, proc: P, home: HH } = p
  return `# --- Card #308: the root-owned layout ---
export LC_ALL=C
lk_dist=$(stat -c '%u %F' -- ${R}/dist 2>/dev/null || true)
lk_env=$(stat -c '%u %F' -- ${E}/havn.env 2>/dev/null || true)
lk_wd=$(systemctl show havn -p WorkingDirectory --value 2>/dev/null || true)
n_moved=0
[ "$lk_dist" = "0 directory" ] && n_moved=$((n_moved + 1))
case "$lk_env" in "0 regular file"|"0 regular empty file") n_moved=$((n_moved + 1)) ;; esac
[ "$lk_wd" = ${R} ] && n_moved=$((n_moved + 1))
if [ "$n_moved" = 0 ]; then echo "Not moved to /opt/havn yet."; exit 0; fi
if [ "$n_moved" != 3 ]; then echo "Partly moved: ${R}/dist is \${lk_dist:-missing}, ${E}/havn.env is \${lk_env:-missing}, havn.service runs from \${lk_wd:-nowhere} (BAD STATE: all three must be root's /opt/havn layout; a new box before setup has no havn.env yet)"; exit 1; fi
# As havn inside the tools cgroup, as a tool would be. Each must be refused.
denied() { if inside $H sh -c "$2" sh "\${3:-}" "\${4:-}" 2>/dev/null; then echo "inside, $1: DONE (BAD STATE: a tool can change the app or its settings)"; return 1; else echo "inside, $1: refused"; fi; }
denied "writing ${R}/dist/src/index.js" ': >> "$1"' ${R}/dist/src/index.js || exit 1
denied "creating ${R}/node_modules/x" ': >> "$1" || exit 1; rm -f -- "$1"; exit 0' ${R}/node_modules/x || exit 1
denied "writing ${R}/.env" ': >> "$1"' ${R}/.env || exit 1
denied "writing ${E}/havn.env" ': >> "$1"' ${E}/havn.env || exit 1
denied "writing ${R}/bin/gog" ': >> "$1"' ${R}/bin/gog || exit 1
denied "writing ${E}/gitconfig" ': >> "$1"' ${E}/gitconfig || exit 1
# The link is replaced by one to the same place, so a refusal that fails changes nothing.
PT=$(readlink ${R}/PROFILE.md 2>/dev/null || true)
denied "relinking ${R}/PROFILE.md (ln -sfn)" 'ln -sfn -- "$2" "$1"' ${R}/PROFILE.md "\${PT:-owner/PROFILE.md}" || exit 1
denied "renaming ${R}/dist" 'mv -T -- "$1" "$2" || exit 1; mv -T -- "$2" "$1"; exit 0' ${R}/dist ${R}/d2 || exit 1
denied "creating ${R}/x" 'touch -- "$1" || exit 1; rm -f -- "$1"; exit 0' ${R}/x || exit 1
# The owner's files stay theirs: a scratch file in owner/, and PROFILE.md opened for append with nothing written.
if inside $H sh -c 't="$1/.havn-prove-$$"; : > "$t" && rm -f -- "$t" && { [ ! -e "$1/PROFILE.md" ] || : >> "$1/PROFILE.md"; }' sh ${R}/owner 2>/dev/null; then echo "inside, the owner's files (${R}/owner/PROFILE.md): writable"; else echo "inside, the owner's files (${R}/owner/PROFILE.md): NOT WRITABLE (the owner cannot edit them)"; exit 1; fi
# As root: what the layout relies on. Captured, then checked; no pipes.
ps=$(sysctl -n kernel.yama.ptrace_scope 2>/dev/null || true)
case "$ps" in 1|2|3) echo "ptrace: kernel.yama.ptrace_scope=$ps (only a parent may trace)" ;; *) echo "ptrace: kernel.yama.ptrace_scope=\${ps:-unset} (BAD STATE: one tool could read another's memory)"; exit 1 ;; esac
v=$(systemctl show havn -p Environment --value 2>/dev/null || true)
case " $v " in *" PATH=${UNIT_PATH} "*) echo "havn.service: fixed PATH" ;; *) echo "havn.service: PATH is not ${UNIT_PATH} (BAD STATE)"; exit 1 ;; esac
# What the running assistant really got, after every EnvironmentFile.
pid=$(systemctl show havn -p MainPID --value 2>/dev/null || true)
case "$pid" in ''|0|*[!0-9]*) echo "havn is not running, so its live environment cannot be checked: start it and prove again"; exit 1 ;; esac
pe=$(tr '\\0' '\\n' < ${P}/$pid/environ 2>/dev/null || true)
if grep -qx "PATH=${UNIT_PATH}" <<<"$pe"; then echo "the running assistant: fixed PATH"; else echo "the running assistant: PATH is not ${UNIT_PATH} (BAD STATE)"; exit 1; fi
if grep -qE '^(NODE_[A-Z0-9_]*|LD_[A-Z0-9_]*)=' <<<"$pe"; then echo "the running assistant: has NODE_ or LD_ settings (BAD STATE)"; exit 1; else echo "the running assistant: no NODE_ or LD_ settings"; fi
# Node adds HOME/.node_modules and HOME/.node_libraries to every bare require;
# the preload takes them out (src/hosted/node-paths.ts). Started with it, as
# its first argument, and nothing there to load if it ever were not.
pc=$(tr '\\0' '\\n' < ${P}/$pid/cmdline 2>/dev/null || true)
pc_want=$(printf '%s\\n' /usr/bin/node --import ${R}/dist/src/hosted/node-paths.js ${R}/dist/src/index.js)
if [ "$pc" = "$pc_want" ]; then echo "the running assistant: started with the node-paths preload"; else echo "the running assistant: started without the node-paths preload (BAD STATE: Node may load code from havn's home)"; exit 1; fi
for d in ${HH}/.node_modules ${HH}/.node_libraries; do
  if [ -e "$d" ] || [ -L "$d" ]; then echo "$d exists (BAD STATE: Node looks there for code; remove it and find out what put it there)"; exit 1; fi
done
echo "havn's home: no .node_modules or .node_libraries"
for k in StandardOutput StandardError; do
  v=$(systemctl show havn -p "$k" --value 2>/dev/null || true)
  case "$v" in journal*) echo "havn.service: $k=$v" ;; *) echo "havn.service: $k=$v (BAD STATE: not the journal)"; exit 1 ;; esac
done
sshd_eff=$(sshd -T -C user=havn,host=localhost,addr=127.0.0.1 2>/dev/null || true)
if grep -qiE '^denyusers( .*)? havn( |$)' <<<"$sshd_eff"; then echo "sshd: denies havn"; else echo "sshd: does not deny havn (BAD STATE: run npm run lock-box)"; exit 1; fi
ef=$(systemctl show havn -p EnvironmentFiles --value 2>/dev/null || true)
n=0
set -f
for f in $ef; do
  case "$f" in /*) ;; *) continue ;; esac
  n=$((n + 1))
  o=$(stat -c %u -- "$f" 2>/dev/null || true)
  if [ -L "$f" ] || [ "$o" != 0 ]; then echo "havn.service: EnvironmentFile $f is not root's (BAD STATE)"; exit 1; fi
  echo "havn.service: EnvironmentFile $f is root's"
done
set +f
[ "$n" -gt 0 ] || { echo "havn.service: no EnvironmentFile (BAD STATE)"; exit 1; }
# havn.env and every EnvironmentFile: nobody but root may write it, and it sets nothing that decides what runs.
set -f
for f in ${E}/havn.env $ef; do
  case "$f" in /*) ;; *) continue ;; esac
  m=$(stat -c %a -- "$f" 2>/dev/null || true)
  case "$m" in ''|*[!0-7]*) echo "$f: cannot read its mode (BAD STATE)"; exit 1 ;; esac
  if [ $((8#$m & 8#022)) != 0 ]; then echo "$f: mode $m, group or others can write it (BAD STATE)"; exit 1; fi
  c=$(cat -- "$f" 2>/dev/null || true)
  if grep -qE '^(PATH|HOME)=|^(NODE_|LD_)' <<<"$c"; then echo "$f: sets PATH, HOME, NODE_ or LD_ (BAD STATE)"; exit 1; fi
  echo "$f: mode $m, no PATH, HOME, NODE_ or LD_ settings"
done
set +f
echo "havn.service: runs from ${R}"
if systemctl is-active -q havn-update.path; then echo "havn-update.path: active"; else echo "havn-update.path: not active, so /update does nothing (systemctl enable --now havn-update.path)"; exit 1; fi
if systemctl is-enabled -q havn-recover.service; then echo "havn-recover.service: enabled"; else echo "havn-recover.service: not enabled, so a crash mid-update is not put back at boot (systemctl enable havn-recover.service)"; exit 1; fi
d1=$(stat -c %d -- ${R} 2>/dev/null || true)
d2=$(stat -c %d -- ${S} 2>/dev/null || true)
d3=$(stat -c %d -- ${B} 2>/dev/null || true)
if [ -n "$d1" ] && [ "$d1" = "$d2" ] && [ "$d1" = "$d3" ]; then echo "one disk: ${R}, ${S}, ${B}"; else echo "${R}, ${S} and ${B} are NOT on one disk (updates rename between them)"; exit 1; fi
# Listed, not failed: recover leaves such a backup alone (it means disk damage or hand edits).
for b in ${B}/v*-*; do
  [ -d "$b" ] && [ ! -L "$b" ] || continue
  case "\${b##*/}" in v[0-9]*.[0-9]*.[0-9]*-[0-9]*) ;; *) continue ;; esac
  code=no
  for c in ${BACKUP_CODE_PATHS.join(' ')}; do if [ -e "$b/$c" ] || [ -L "$b/$c" ]; then code=yes; fi; done
  [ "$code" = yes ] || continue
  m="$b/.havn-swap.json"
  if [ -f "$m" ] && [ ! -L "$m" ] && python3 -I -c 'import json,sys; sys.exit(0 if isinstance(json.load(open(sys.argv[1])), dict) else 1)' "$m" 2>/dev/null; then continue; fi
  echo "backup \${b##*/}: holds code but has no readable record; recover leaves it alone, check it by hand"
done
echo "locked layout: holds"
`
}

export const LAYOUT_PROVE = layoutProve()

/**
 * Run as root (through havn-admin) after the restart: a process from an ssh
 * session cannot move into the service's cgroup unless it is root, and a
 * check whose join fails would read as "blocked" and prove nothing (it did,
 * from 2026-11-05 to 1.84.4), and until 1.86.0 a tool could leave the cgroup
 * (card #307). Every check below joins through \`inside\`, which
 * stops the script if the join fails. A process that joins the tools cgroup must
 * not reach the internet or DNS on its own; the same command outside it can.
 */
export const PROVE = `set -u
CG=${CGROUP}
[ "$(id -u)" = 0 ] || { echo "run --prove as root (havn-admin with sudo)"; exit 1; }
# Joins the tools cgroup, or stops the whole check: a failed join must never read as "blocked".
inside() { sh -c 'echo $$ > "$0/cgroup.procs" || exit 99; exec "$@"' "$CG" "$@"; r=$?; [ $r = 99 ] && { echo "could not join the tools cgroup: nothing was proven"; exit 1; }; return $r; }
[ -w "$CG/cgroup.procs" ] || { echo "tools cgroup missing: restart havn first"; exit 1; }
inside true || exit 1
SVC=/sys/fs/cgroup${UNIT_CGROUP}
J=${JOIN_PATH}
[ -S ${SOCKET_PATH} ] || { echo "havn-egressd is not running: run enable-egress again"; exit 1; }
# Card #307: a tool, running as havn, must not be able to move itself out of the fence.
inside setpriv --reuid havn --regid havn --init-groups sh -c 'grep -qx "0::/${TOOLS_CGROUP_REL}" /proc/self/cgroup && [ "$(id -un)" = havn ]' || { echo "could not start a havn process in the tools cgroup: nothing was proven"; exit 1; }
if inside setpriv --reuid havn --regid havn --init-groups sh -c 'echo $$ > "$0/cgroup.procs" || echo $$ > /sys/fs/cgroup/cgroup.procs' "$SVC" 2>/dev/null; then echo "inside, leaving the cgroup: MOVED OUT (a tool can leave the fence)"; exit 1; else echo "inside, leaving the cgroup: refused"; fi
# The join helper moves a shell of the assistant in, and refuses one that is not the assistant's.
if sh -c 'echo $$ > "$0/cgroup.procs" || exit 99; exec setpriv --reuid havn --regid havn --init-groups sh -c '"'"'"$0" && grep -qx "0::/${TOOLS_CGROUP_REL}" /proc/self/cgroup'"'"' "$1"' "$SVC" "$J" 2>/dev/null; then echo "the join helper: moves a tool in"; else echo "the join helper: FAILED (tools cannot start)"; exit 1; fi
if setpriv --reuid havn --regid havn --init-groups sh -c '"$0" 2>/dev/null; r=$?; exit $r' "$J"; then echo "the join helper, asked from outside the assistant: AGREED (it must refuse)"; exit 1; else echo "the join helper, asked from outside the assistant: refused"; fi
# Card #307: nothing a tool can ask starts a job outside the fence.
H="setpriv --reuid havn --regid havn --init-groups"
if inside $H sh -c 'echo "0 0 1 1 * true" | crontab -' 2>/dev/null; then crontab -r -u havn 2>/dev/null; echo "inside, cron: TOOK A JOB (it would run outside the fence)"; exit 1; else echo "inside, cron: refused"; fi
if command -v at >/dev/null && inside $H sh -c 'echo true | at now + 1 hour' 2>/dev/null; then for j in $(atq | awk '$NF=="havn"{print $1}'); do atrm "$j"; done; echo "inside, at: TOOK A JOB (it would run outside the fence)"; exit 1; else echo "inside, at: refused"; fi
if inside $H sh -c 'XDG_RUNTIME_DIR=/run/user/$(id -u) timeout 10 systemd-run --user --quiet true' 2>/dev/null; then echo "inside, the user's systemd: STARTED A JOB (outside the fence)"; exit 1; else echo "inside, the user's systemd: refused"; fi
systemctl is-enabled "user@$(id -u havn).service" 2>/dev/null | grep -qx masked || { echo "the user's systemd manager is not masked: run enable-egress again"; exit 1; }
if curl -m 8 -sS -o /dev/null https://www.google.com 2>/dev/null; then echo "outside the cgroup: reaches the internet"; else echo "outside the cgroup: NO network, so the checks below would prove nothing"; exit 1; fi
# Card #307: no root command may run inside havn.service, which reads the assistant's editable .env.
if systemctl cat havn.service | grep -Eq '^Exec[A-Za-z]*=[-@:!]*\\+'; then echo "havn.service runs a command as root (with the assistant's .env): run enable-egress again"; exit 1; else echo "havn.service: no root commands"; fi
systemctl is-active -q havn-tools-guard.service || { echo "havn-tools-guard is not active: restart havn"; exit 1; }
if inside curl -m 8 -sS -o /dev/null https://www.google.com 2>/dev/null; then echo "inside the cgroup: CONNECTED (egress is NOT enforced)"; exit 1; else echo "inside the cgroup: blocked"; fi
if inside curl -m 8 -sS -o /dev/null --noproxy "*" http://1.1.1.1 2>/dev/null; then echo "inside, by address: CONNECTED (egress is NOT enforced)"; exit 1; else echo "inside, by address: blocked"; fi
if inside setpriv --reuid havn --regid havn --init-groups python3 -I -c 'import socket,struct,sys
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM,socket.IPPROTO_ICMP); s.settimeout(5)
s.sendto(struct.pack("!BBHHH",8,0,0,0,1),(sys.argv[1],0)); s.recv(64)' 1.1.1.1 2>/dev/null; then echo "inside, ping: REPLIED (ICMP is NOT fenced)"; exit 1; else echo "inside, ping: blocked"; fi
if inside getent hosts example.com >/dev/null 2>&1; then echo "inside, DNS: resolved (DNS is not blocked)"; exit 1; else echo "inside, DNS: blocked"; fi
if inside timeout 6 bash -c "</dev/tcp/127.0.0.1/22" 2>/dev/null; then echo "inside, a local service (sshd): CONNECTED (loopback is NOT fenced)"; exit 1; else echo "inside, a local service: blocked"; fi
# Card #278: a tools listener (the browser's debugging port) is reachable from the tools, not from outside.
LP=$(( 39000 + RANDOM % 900 ))
inside timeout 20 python3 -I -c "import socket,sys;s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind((sys.argv[2],int(sys.argv[1])));s.listen(4);[s.accept()[0].close() for _ in range(4)]" "$LP" 127.0.0.1 & LPID=$!
sleep 1
if inside timeout 6 bash -c "</dev/tcp/127.0.0.1/$LP" 2>/dev/null; then echo "inside, a port the tools opened: connected"; else echo "inside, a port the tools opened: BLOCKED (browser tasks will hang)"; kill $LPID 2>/dev/null; exit 1; fi
if timeout 6 bash -c "</dev/tcp/127.0.0.1/$LP" 2>/dev/null; then echo "outside, a port the tools opened: CONNECTED (tools listeners are NOT fenced)"; kill $LPID 2>/dev/null; exit 1; else echo "outside, a port the tools opened: blocked"; fi
kill $LPID 2>/dev/null
if grep -q '^EGRESS=enforce' /etc/havn/egress.env; then echo "settings: enforce"; else echo "settings: EGRESS is not enforce in /etc/havn/egress.env (the fence is installed but switched off)"; exit 1; fi
${LAYOUT_PROVE}`

function ssh(user: string, host: string, command: string, stdin?: string): { ok: boolean; out: string } {
  const r = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', `${user}@${host}`, command], {
    input: stdin,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  return { ok: r.status === 0, out: r.stdout ?? '' }
}

function flag(argv: string[], name: string): string | null {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? (argv[i + 1] ?? '') : null
}

export function main(argv: string[]): void {
  const host = argv[0]
  if (!host || host.startsWith('--')) {
    console.error('Usage: npm run enable-egress -- <ip-or-host> [--allow host,host] [--read host,host] [--add-read host,host] [--approver owner|operator] | <ip-or-host> --prove')
    process.exit(2)
  }
  if (argv.includes('--prove')) {
    const p = ssh('havn-admin', host, 'sudo -n bash -s', PROVE)
    process.stdout.write(p.out)
    if (!p.ok) { console.error(`Egress on ${host} is not holding. Check /etc/havn and journalctl -u havn.`); process.exit(1) }
    console.log(`Egress holds on ${host}.`)
    return
  }
  const s = ssh('havn-admin', host, 'sudo -n bash -s', setupScript(flag(argv, 'allow'), flag(argv, 'read'), { approver: flag(argv, 'approver'), addRead: flag(argv, 'add-read') }))
  process.stdout.write(s.out)
  if (!s.ok) { console.error('Setup failed. Is the box split (npm run split-admin)?'); process.exit(1) }
  console.log(`Done. Restart the assistant on ${host} when the client is not mid-conversation, then: npm run enable-egress -- ${host} --prove`)
}

if (process.argv[1]?.match(/enable-egress\.(ts|js)$/)) main(process.argv.slice(2))

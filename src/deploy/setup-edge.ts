/**
 * Pure pieces of web setup on a hosted box. scripts/hosted/enable-setup.ts
 * does the systemctl work.
 *
 * Three units. havn-setup serves the one-time link as the unprivileged havn
 * user. When the client finishes, it writes a marker file and exits; it has no
 * sudo and cannot gain privileges (NoNewPrivileges). The root-owned
 * havn-setup-done.path sees the marker and runs havn-setup-done.service,
 * which retires the setup units and enables and starts the assistant. The
 * internet-facing process never holds the keys to the box.
 */
export const SETUP_UNIT_NAME = 'havn-setup'
export const SETUP_UNIT_PATH = `/etc/systemd/system/${SETUP_UNIT_NAME}.service`
export const HANDOFF_PATH_UNIT = 'havn-setup-done.path'
export const HANDOFF_SERVICE_UNIT = 'havn-setup-done.service'
/** Relative to the install dir; written by setup-web when setup is complete. */
export const SETUP_FINISHED_MARKER = 'store/setup-finished'
/** The root tool (deploy/root/havn-root.mjs), installed root-owned outside the app tree. */
export const ROOT_TOOL = '/usr/local/lib/havn/havn-root.mjs'

function checkDir(installDir: string): void {
  if (!/^\/[A-Za-z0-9._/-]+$/.test(installDir)) throw new Error(`Not a plain absolute path: ${installDir}`)
}

export function buildSetupUnit(installDir: string): string {
  checkDir(installDir)
  return [
    '# Web setup for a hosted Havn box. Written by scripts/hosted/enable-setup.ts.',
    '# Serves the one-time setup link on the port the assistant will use, then',
    '# disables itself and starts havn.service when the client finishes.',
    '[Unit]',
    'Description=Havn web setup',
    'After=network-online.target',
    'Wants=network-online.target',
    // Never alongside the assistant: they share a port.
    'Conflicts=havn.service',
    '',
    '[Service]',
    'Type=simple',
    'User=havn',
    'Group=havn',
    `WorkingDirectory=${installDir}`,
    // The preload (src/hosted/node-paths.ts) keeps Node from loading code out
    // of /home/havn/.node_modules, which havn's tools can write.
    `ExecStart=/usr/bin/node --import ${installDir}/dist/src/hosted/node-paths.js ${installDir}/dist/scripts/setup-web.js --hosted`,
    // A clean exit means setup finished (or was already done): stay down.
    'Restart=on-failure',
    'RestartSec=5',
    'Environment=HOME=/home/havn',
    // The journal, never a file in havn's logs/: systemd opens append:
    // targets as root and follows symlinks (card #308).
    'StandardOutput=journal',
    'StandardError=journal',
    // It faces the internet and never needs to escalate: the handoff is root's.
    'NoNewPrivileges=true',
    'PrivateTmp=true',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n')
}

export function buildHandoffPath(installDir: string): string {
  checkDir(installDir)
  return [
    '# Written by scripts/hosted/enable-setup.ts. Fires once web setup is done.',
    '[Unit]',
    'Description=Havn web setup finished',
    '',
    '[Path]',
    `PathExists=${installDir}/${SETUP_FINISHED_MARKER}`,
    `Unit=${HANDOFF_SERVICE_UNIT}`,
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n')
}

/**
 * `locked` is the caller's onLockedLayout(), decided from its own root-owned
 * install, never from where installDir (possibly havn's ~/havn link) points.
 */
export function buildHandoffService(installDir: string, locked: boolean): string {
  checkDir(installDir)
  return [
    '# Written by scripts/hosted/enable-setup.ts. Retires web setup and starts',
    '# the assistant. Runs as root, triggered only by havn-setup-done.path.',
    '[Unit]',
    'Description=Hand a set-up Havn box to the assistant',
    '',
    '[Service]',
    'Type=oneshot',
    // Locked layout only: setup wrote its settings to havn's store/setup-env,
    // and root takes the keys setup writes into /etc/havn/havn.env, once
    // (card #308). A failure here stops the hand-off, so the assistant never
    // starts on settings that were refused. Nothing to import is not a
    // failure. An old-layout box has no root tool and its setup writes .env
    // itself, so its hand-off is unchanged.
    ...(locked ? [`ExecStartPre=/usr/bin/node ${ROOT_TOOL} import-env`] : []),
    `ExecStart=/bin/systemctl disable --now ${SETUP_UNIT_NAME}.service ${HANDOFF_PATH_UNIT}`,
    'ExecStart=/bin/systemctl enable --now havn.service',
    '',
  ].join('\n')
}

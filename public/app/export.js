// What Settings > Export says and the one file name rule. Pure, no DOM, so tests can import it.

export const EXPORT_NOTE =
  'One zip with your chats (JSON and readable text), memories, goals and pinned decisions. Passwords, API keys, sign-in sessions, logs, attached files, Drive files and other chats (Telegram, Teams) are not included. The privacy filter does not mask it: it is your own data. Nothing is deleted or changed.'

export function exportErrorText(status) {
  if (status === 429) return 'An export is already running. Try again in a moment.'
  if (status === 413) return 'Your data is too large to export in one file (over 100 MB).'
  if (status === 404) return 'Export is only available from the main chat.'
  return 'Could not build the export. Try again.'
}

/** The filename out of a Content-Disposition header, or a dated fallback. */
export function exportFilename(disposition, now = new Date()) {
  const m = /filename="([A-Za-z0-9._-]+\.zip)"/.exec(disposition || '')
  return m ? m[1] : 'havn-export-' + now.toISOString().slice(0, 10) + '.zip'
}

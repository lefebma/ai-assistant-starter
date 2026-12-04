// Which files the files panel shows: Havn files on the box, or a Google Drive
// account (read only). Pure helpers over the /api/web/sources answer, no DOM.

export const STORAGE_KEY = 'havn.files.source'

const LOCAL = { id: 'local', label: 'Havn files' }
const CONNECT_ID = 'drive:'
// Google's own formats come back as a PDF, so they download as one.
const GOOGLE_EXPORTS = new Set([
  'application/vnd.google-apps.document',
  'application/vnd.google-apps.spreadsheet',
  'application/vnd.google-apps.presentation',
])

const GOOGLE_NATIVE = 'application/vnd.google-apps.'
const FOLDER = 'application/vnd.google-apps.folder'
const FETCHED = new Set(['image', 'pdf', 'text', 'markdown'])

/** The largest Drive file the panel previews or downloads (the server's cap too). */
export const MAX_PREVIEW_BYTES = 25 * 1024 * 1024

/** Card #315: the most folders one account can show (the server's cap too). */
export const MAX_FOLDERS = 50
/** The picker's top-level places that are not folders you can choose themselves. */
export const PICKER_SHARED_DRIVES = '_drives'
export const PICKER_SHARED_WITH_ME = '_shared'
export const PICKER_ROOTS = [
  { id: 'root', name: 'My Drive' },
  { id: PICKER_SHARED_DRIVES, name: 'Shared drives' },
  { id: PICKER_SHARED_WITH_ME, name: 'Shared with me' },
]
export const PROMPT_TEXT = 'Choose which Google Drive folders to show here. Only the folders you pick, and what is inside them, will be visible.'

const ERRORS = {
  not_a_folder: 'That is not a folder.',
  bad_request: 'That choice could not be saved.',
  unavailable: 'Google Drive is not available right now. Try again in a minute.',
  too_large: 'This file is too large to preview here. Open it in Google Drive.',
  not_found: 'This file is no longer in Google Drive.',
  reconnect: 'Google Drive needs to be connected again.',
  not_connected: 'Google Drive needs to be connected again.',
}

function drives(resp) {
  const list = resp && Array.isArray(resp.sources) ? resp.sources : []
  return list.filter((src) => src && typeof src.id === 'string' && src.id.startsWith('drive:') && src.id.length > CONNECT_ID.length)
}

/** The picker's entries, Havn files first. */
export function pickerOptions(resp) {
  const found = drives(resp)
  const opts = [{ ...LOCAL }]
  for (const d of found) opts.push({ id: d.id, label: found.length > 1 ? 'Google Drive (' + d.account + ')' : 'Google Drive' })
  if (!found.length && resp && resp.canConnectDrive) opts.push({ id: CONNECT_ID, label: 'Google Drive' })
  return opts
}

/** The picker shows only when there is something besides Havn files. */
export function showPicker(resp) {
  return pickerOptions(resp).length > 1
}

/** The remembered source while it is still offered, else Havn files. */
export function resolveSource(saved, resp) {
  if (typeof saved !== 'string') return 'local'
  return pickerOptions(resp).some((o) => o.id === saved) ? saved : 'local'
}

/** What the panel shows for a source: its tree, or the Connect view. */
export function viewFor(id, resp) {
  if (id === 'local') return 'tree'
  const src = drives(resp).find((d) => d.id === id)
  if (!src) return 'connect'
  return src.state === 'reconnect' ? 'reconnect' : 'tree'
}

/** The account of a Drive source id ('' for the unconnected entry). */
export function accountOf(id) {
  return String(id).startsWith('drive:') ? String(id).slice(CONNECT_ID.length) : ''
}

/** Whether a listing has another page to load. */
export function needsMore(resp) {
  return Boolean(resp && resp.nextPage)
}

export function driveListUrl(account, folder, page) {
  let url = '/api/web/sources/drive/list?account=' + encodeURIComponent(account)
  if (folder) url += '&folder=' + encodeURIComponent(folder)
  if (page) url += '&page=' + encodeURIComponent(page)
  return url
}

export function driveRawUrl(account, id) {
  return '/api/web/sources/drive/raw?account=' + encodeURIComponent(account) + '&id=' + encodeURIComponent(id)
}

export function driveOpenUrl(id) {
  return 'https://drive.google.com/open?id=' + encodeURIComponent(id)
}

/** The name a Drive file saves under: Google Docs, Sheets and Slides save as PDF. */
export function downloadName(entry) {
  const name = String((entry && entry.name) || 'file')
  return entry && GOOGLE_EXPORTS.has(entry.mimeType) && !/\.pdf$/i.test(name) ? name + '.pdf' : name
}

/** Plain words for a Drive error code. */
export function errorText(code) {
  return Object.prototype.hasOwnProperty.call(ERRORS, code) ? ERRORS[code] : ERRORS.unavailable
}

/**
 * How the panel shows a Drive file, from its list entry ({ kind, mimeType, size? }):
 * too_large (over the cap), no_file (a Google type with nothing to hand over,
 * such as a Form), fetch (the page loads it first, so a failure can be explained),
 * or other (no preview, Download offered).
 */
export function drivePreviewPlan(entry) {
  const mime = String((entry && entry.mimeType) || '')
  const size = entry && entry.size !== undefined && entry.size !== null && entry.size !== '' ? Number(entry.size) : NaN
  if (Number.isFinite(size) && size > MAX_PREVIEW_BYTES) return { mode: 'too_large' }
  if (mime.startsWith(GOOGLE_NATIVE) && mime !== FOLDER && !GOOGLE_EXPORTS.has(mime)) return { mode: 'no_file' }
  if (entry && FETCHED.has(entry.kind)) return { mode: 'fetch' }
  return { mode: 'other' }
}

const PREVIEW_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'])

/**
 * The type a fetched Drive preview is shown as, chosen by the page and never
 * taken as it came: a PDF is always application/pdf (it is framed, and a blob
 * frame runs as this page), an image only one of a few image types (shown in
 * <img>, where scripts never run). Null means show nothing from the bytes.
 */
export function previewBlobType(kind, contentType) {
  if (kind === 'pdf') return 'application/pdf'
  if (kind !== 'image') return null
  const type = String(contentType || '').split(';')[0].trim().toLowerCase()
  return PREVIEW_IMAGE_TYPES.has(type) ? type : null
}

/** The sign-in link to open, only when it is https; null for anything else. */
export function safeSignInUrl(url) {
  return typeof url === 'string' && /^https:\/\//.test(url) ? url : null
}

export function foldersUrl(account) {
  return '/api/web/sources/drive/folders?account=' + encodeURIComponent(account)
}

export function browseUrl(account, parent, page) {
  let url = '/api/web/sources/drive/browse?account=' + encodeURIComponent(account) + '&parent=' + encodeURIComponent(parent || 'root')
  if (page) url += '&page=' + encodeURIComponent(page)
  return url
}

/** Whether a folder is one the picker lets you tick (the top-level places and My Drive itself are not). */
export function isChoosable(id) {
  return typeof id === 'string' && id !== '' && id !== 'root' && id !== PICKER_SHARED_DRIVES && id !== PICKER_SHARED_WITH_ME
}

/** The choice with this folder added, or taken out when it is already in. Unchanged past the cap. */
export function toggleChoice(chosen, folder) {
  const list = Array.isArray(chosen) ? chosen : []
  if (list.some((f) => f.id === folder.id)) return list.filter((f) => f.id !== folder.id)
  if (!isChoosable(folder.id) || list.length >= MAX_FOLDERS) return list
  return [...list, { id: folder.id, name: String(folder.name || folder.id) }]
}

/** Whether two choices hold the same folders (order aside). */
export function sameChoice(a, b) {
  const x = new Set((a || []).map((f) => f.id))
  const y = new Set((b || []).map((f) => f.id))
  return x.size === y.size && [...x].every((id) => y.has(id))
}

/** "3 folders chosen" and friends. */
export function choiceSummary(chosen) {
  const n = Array.isArray(chosen) ? chosen.length : 0
  return n === 0 ? 'No folders chosen' : n === 1 ? '1 folder chosen' : n + ' folders chosen'
}

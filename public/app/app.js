// The web app. Plain DOM, no framework. Untrusted text only reaches the page
// through textContent or renderMarkdown (which escapes first).

import * as api from './api.js'
import { renderMarkdown } from './markdown.js'
import { updateInfo, RESTART_TEXT } from './update.js'
import { orderProjects, loadEnabled as loadProjectOrder, saveEnabled as saveProjectOrder } from './project-order.js'
import { EXPORT_NOTE, exportErrorText, exportFilename } from './export.js'
import { totalLine, voiceMeter, formatMoney, formatMinutes, USAGE_NOTE, USAGE_EMPTY } from './usage.js'
import { runsNow, newClientId, queueLabel } from './queue.js'
import { historyFrom, createRecall, copyLabel, sentLabel } from './history.js'
import { dictationMode, createDictation, insertAtCursor, formatElapsed, micProblem } from './dictation.js'
import { kindFromName } from './filekind.js'
import { timeFormatLabel, quietSummary, quietPayload, quietProblem, updateHelp } from './general.js'
import { navItems, pickPage, stepPage } from './settings-nav.js'
import { viewerPlan, detailLines } from './viewer.js'
import { STORAGE_KEY, pickerOptions, showPicker, resolveSource, viewFor, accountOf, needsMore, driveListUrl, driveRawUrl, driveOpenUrl, downloadName, errorText, drivePreviewPlan, safeSignInUrl, previewBlobType, foldersUrl, browseUrl, isChoosable, toggleChoice, sameChoice, choiceSummary, PICKER_ROOTS, PROMPT_TEXT, MAX_FOLDERS } from './sources.js'
import { DEFAULT_WIDTH, STEP, clampWidth, widthFromPointer, loadWidth, saveWidth, clearWidth } from './panelwidth.js'
import { voiceCallSupport, createVoiceCall, callProblem } from './voicecall.js'
import { readChatGPTExport } from './chatgpt-export.js'

const $ = (id) => document.getElementById(id)

// Trusted, constant icon markup.
const ICON = {
  caret: '<svg class="caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
  edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6zM14 3v4h4"/></svg>',
  clip: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6zM14 3v4h4"/></svg>',
  wave: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10v4M7 7v10M11 4v16M15 8v8M19 6v12"/></svg>',
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 9h10v11H9zM5 15V4h10"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
  // Settings page icons (white glyph on a tinted tile).
  'page-connections': '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-10 0zM12 16v5"/></svg>',
  'page-appearance': '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 4v16a8 8 0 0 0 0-16z" fill="currentColor"/></svg>',
  'page-general': '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>',
  'page-proactive': '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/></svg>',
  'page-usage': '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20V12M12 20V5M19 20v-9"/></svg>',
  'page-export': '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  'page-devices': '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16v10H4zM2 19h20"/></svg>',
  'page-update': '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/></svg>',
}

/** Build an element. attrs never include style or on* (CSP and the static test forbid them). */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'text') el.textContent = v
    else if (k === 'icon') el.insertAdjacentHTML('afterbegin', ICON[v])
    else if (k === 'click') el.addEventListener('click', v)
    else el.setAttribute(k, v === true ? '' : String(v))
  }
  for (const c of children.flat()) if (c != null) el.append(c)
  return el
}

const state = {
  me: null,
  projects: [],
  conversations: [],
  expanded: new Set(['']),
  chatsAll: new Set(), // projects whose full chat history is showing
  current: null, // conversation object
  messages: [],
  busy: new Set(), // conversation ids with a reply in progress, as this page sees it
  queue: [], // the current chat's messages waiting their turn (card #250)
  replying: new Map(), // chat id -> { id, clientId } of the message its reply in progress answers (Stop names it)
  gen: 0, // bumped whenever the page shows another chat
  goals: { goals: [], version: 'none' },
  status: null,
  defaults: { model: null, effort: null },
  pending: { model: '', effort: '' }, // picks made before the first message creates the chat
  treeLoaded: false,
  treeGen: 0, // bumped by each tree load, so a slow answer never lands on a newer one
  sources: null, // the last /api/web/sources answer (card #284)
  source: 'local', // the files panel's source: 'local', 'drive:<account>' or 'drive:' (not connected)
  connectPoll: null, // the check for a finished Google sign-in
  previewUrl: '',
  viewerOpener: null, // the tree button a file was opened from, focused again on Back
  viewerDrawer: false, // the Files drawer was open when the viewer opened (narrow window)
  previewGen: 0, // bumped by each preview, so a slow Drive fetch never lands on a newer one
  previewBlob: '', // the object URL a Drive image or PDF preview shows, revoked when replaced
  previewSave: null, // { url, name } the viewer's Download saves; fetched with the token in the iPhone app
  attachments: [], // the tray: files and pasted text waiting to go with the next message
}

// Up/Down recall of this chat's sent messages (card #309).
const recall = createRecall()

// The models this box offers, from the same list /model shows (card #270).
// The tiers stand in until the list loads.
let MODELS = [['haiku', 'Haiku'], ['sonnet', 'Sonnet'], ['opus', 'Opus']]
const EFFORTS = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high']]
// The effort levels each model takes, by model ref ('' = default), from
// /api/web/models (card #272). A model missing here shows every level.
let MODEL_EFFORTS = {}
// What "default" means, from /api/web/models (ADO #232): the model a chat
// with no choice runs on ({ ref, name }; ref '' when the list does not offer
// it), and the effort level each model gets when none is sent, by ref.
// null and {} on a box too old to say.
let DEFAULT_MODEL = null
let MODEL_DEFAULT_EFFORT = {}
const narrow = window.matchMedia('(max-width: 899.98px)')

// ---------- small helpers ----------

function show(el, on = true) {
  el.hidden = !on
}

function note(el, text) {
  el.textContent = text || ''
  show(el, Boolean(text))
}

function friendly(err, fallback = 'Something went wrong. Try again.') {
  if (!err || err.status === 401) return ''
  if (err.status === 413) return 'That is too large.'
  if (err.status === 404) return 'That is no longer there.'
  if (err.status === 409) return 'That changed somewhere else. Showing the latest.'
  if (err.status === 429) return 'Too many tries. Wait a few minutes.'
  if (err instanceof TypeError) return 'Cannot reach your assistant. Check your connection.'
  return fallback
}

function relTime(ms) {
  if (!ms) return ''
  const diff = Date.now() - ms
  const min = Math.round(diff / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return min + ' min ago'
  const hrs = Math.round(min / 60)
  if (hrs < 24) return hrs + (hrs === 1 ? ' hour ago' : ' hours ago')
  const days = Math.round(hrs / 24)
  if (days < 30) return days + (days === 1 ? ' day ago' : ' days ago')
  return new Date(ms).toLocaleDateString()
}

function projectName(id) {
  if (!id) return 'General'
  const p = state.projects.find((x) => x.id === id)
  return p ? p.name : 'General'
}

/** Hide file and button markers while a reply is still streaming in. */
function stripMarkers(text) {
  return text.replace(/\[\[[a-z]+:[^\]]*(\]\])?/gi, '').replace(/\[\[?$/, '')
}

// ---------- sign-in ----------

function showSignedOut(message) {
  leaveCall()
  show($('boot'), false)
  show($('app'), false)
  closePreview()
  if ($('settings').open) $('settings').close()
  note($('signin-note'), message)
  // Inside the Havn iOS app the /app link opens in Safari, so the app offers its own paste screen (ADO #212).
  show($('signin-app-connect'), Boolean(window.__havnApp))
  show($('signin-app-signout'), false)
  show($('signin-retry'), false)
  show($('signin'))
  document.title = 'Sign in'
}

// The box said this device is signed out (or the owner signed out here). Inside
// the iPhone app the app forgets its token and goes back to its connect screen
// (ADO #217); the page shows the signed-out screen either way.
let appToldSignedOut = false
function signedOut(message) {
  // Calls in flight all come back 401 together: the app hears it once.
  if (!appToldSignedOut) {
    appToldSignedOut = true
    api.tellApp('signedOut')
  }
  showSignedOut(message)
}

// The box could not be reached, or took the connection and never answered
// (ADO #220). It says so and offers to try again; inside the app the page comes
// from the app itself, which keeps its token.
function cannotReach() {
  showSignedOut('Cannot reach your assistant right now.')
  show($('signin-retry'))
  if (api.isAppMode()) {
    show($('signin-app-connect'), false)
    show($('signin-app-signout'))
  }
}

// Sign out inside the iPhone app (ADO #218). Asks first, then tells the box when
// it can. Either way the app signs out: it forgets its token and everything this
// page kept on the phone, and its connect screen says whether the box heard it.
// A box that is down no longer keeps the phone signed in.
let signingOut = false
async function appSignOut() {
  if (signingOut) return
  const app = api.appMode()
  const host = app ? new URL(app.box).host : 'your assistant'
  if (!window.confirm('Sign out of ' + host + '?\n\nThis phone forgets it. Your chats and files stay on your assistant.')) return
  // The box may take up to 10 seconds to answer: say so, and take no second tap.
  signingOut = true
  $('dev-signout').disabled = true
  $('signin-app-signout').disabled = true
  note($('dev-note'), 'Signing out...')
  if (!$('signin').hidden) note($('signin-note'), 'Signing out...')
  const result = await api.signOutBox()
  state.me = null
  showSignedOut(result === 'told' ? 'You are signed out.' : 'Signed out on this phone.')
  api.tellApp('signOut', { told: result === 'told' })
}

api.setSignedOutHandler(() => signedOut(''))

// A page that loads (or reloads mid-call) starts with normal sleep (ADO #214).
api.keepAwake(false)

$('signin-retry').addEventListener('click', () => {
  show($('signin'), false)
  show($('boot'))
  boot()
})

$('signin-app-signout').addEventListener('click', appSignOut)

$('signin-app-connect').addEventListener('click', () => {
  location.href = 'capacitor://localhost/?connect=1'
})

// How long the page's first calls (the link exchange, then /api/web/me) may take
// before it shows Cannot reach (ADO #220). Nothing else has a limit: replies,
// voice and uploads can be slow.
const FIRST_CALL_MS = 12_000

// Each boot() run has a number; one that a newer run (Try again, a new link in
// the address) has replaced stops at its next step, so a late timeout can never
// take a working chat back to Cannot reach.
let bootRun = 0

// A sign-in link whose exchange could not reach the box. boot() clears the link
// from the address first, so Try again needs it here to try that link again.
let retryToken = null

async function boot() {
  const run = ++bootRun
  const stale = () => run !== bootRun
  const hash = location.hash || ''
  // The iPhone app arrives signed in: a link in the address never applies there.
  const m = api.isAppMode() ? null : hash.match(/(?:^#|&)token=([^&]+)/)
  const token = m ? decodeURIComponent(m[1]) : api.isAppMode() ? null : retryToken
  retryToken = null
  let me = null
  if (token) {
    // Clear the fragment before anything else so the token is not left in history.
    if (m) history.replaceState(null, '', location.pathname + location.search)
    state.me = null
    let ok = false
    try {
      ok = await api.exchange(token, { timeout: FIRST_CALL_MS })
    } catch (err) {
      if (stale()) return
      if (err instanceof TypeError) {
        retryToken = token
        return cannotReach()
      }
      ok = false
    }
    if (stale()) return
    if (!ok) {
      // A link that already worked once may still have left a valid session.
      try {
        me = await api.get('/api/web/me', { timeout: FIRST_CALL_MS })
      } catch (err) {
        if (stale()) return
        // No answer, or a proxy answering for a box that is down (502, 530):
        // the link was never tried, so keep it for Try again.
        if (err instanceof TypeError || err.status !== 401) {
          retryToken = token
          return cannotReach()
        }
        showSignedOut('That link has expired or was already used. Ask for a new one.')
        return
      }
      if (stale()) return
    }
  }
  if (!me) {
    try {
      me = state.me || (await api.get('/api/web/me', { timeout: FIRST_CALL_MS }))
    } catch (err) {
      if (stale()) return
      if (err.status !== 401) cannotReach()
      return
    }
  }
  if (stale()) return
  // Anything but an account (an empty or garbled answer) is not the box answering.
  if (!me || typeof me !== 'object' || Array.isArray(me)) return cannotReach()
  state.me = me
  start()
}

async function start() {
  const name = state.me.assistantName || 'Assistant'
  $('brand-name').textContent = name
  document.title = name
  $('input').placeholder = 'Message ' + name
  show($('boot'), false)
  show($('signin'), false)
  show($('app'))
  renderMessages()
  setupDictation()
  setupVoiceCall()
  if (!narrow.matches && window.innerWidth >= 1280) setFilesOpen(true)
  await Promise.all([loadProjects(), loadGoals(), loadStatus(), loadDefaults(), loadTip(), loadGeneral()])
  // Inside the app on a phone a focused chat box brings the keyboard up on
  // every launch, covering the header (ADO #213); a tap on the box does it.
  if (!(api.isAppMode() && matchMedia('(pointer: coarse)').matches)) $('input').focus()
}

// ---------- drawers and files panel ----------

function closeDrawers() {
  $('left').classList.remove('open')
  $('right').classList.remove('open')
  show($('scrim'), false)
}

function openDrawer(which) {
  closeDrawers()
  $(which).classList.add('open')
  show($('scrim'))
  if (which === 'right') ensureTree()
}

function setFilesOpen(open) {
  $('app').classList.toggle('files-open', open)
  $('open-right').setAttribute('aria-pressed', String(open))
  if (open) ensureTree()
}

// Drag the left edge of the files panel to change its width. The width is
// remembered per browser. In drawer mode the handle is hidden by CSS.
const resizer = $('files-resize')
let filesWidth = DEFAULT_WIDTH
// The page's CSP blocks inline styles and the static rules ban .style writes,
// so the width goes in through a constructable stylesheet (CSSOM, allowed).
const widthSheet = typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document ? new CSSStyleSheet() : null
if (widthSheet) document.adoptedStyleSheets = [...document.adoptedStyleSheets, widthSheet]

function applyFilesWidth(width, persist) {
  filesWidth = clampWidth(width, window.innerWidth)
  if (widthSheet) widthSheet.replaceSync('.shell { --right-w: ' + filesWidth + 'px; }')
  resizer.setAttribute('aria-valuenow', String(filesWidth))
  if (persist) saveWidth(localStorage, filesWidth)
}

applyFilesWidth(loadWidth(localStorage, window.innerWidth), false)
window.addEventListener('resize', () => applyFilesWidth(filesWidth, false))

resizer.addEventListener('pointerdown', (e) => {
  if (narrow.matches || e.button !== 0) return
  e.preventDefault()
  resizer.setPointerCapture(e.pointerId)
  $('app').classList.add('resizing')
})
resizer.addEventListener('pointermove', (e) => {
  if (!resizer.hasPointerCapture(e.pointerId)) return
  applyFilesWidth(widthFromPointer(e.clientX, window.innerWidth), false)
})
function endResize(e) {
  if (!resizer.hasPointerCapture(e.pointerId)) return
  resizer.releasePointerCapture(e.pointerId)
  $('app').classList.remove('resizing')
  saveWidth(localStorage, filesWidth)
}
resizer.addEventListener('pointerup', endResize)
resizer.addEventListener('pointercancel', endResize)
resizer.addEventListener('dblclick', () => {
  clearWidth(localStorage)
  applyFilesWidth(DEFAULT_WIDTH, false)
})
resizer.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') { e.preventDefault(); applyFilesWidth(filesWidth + STEP, true) }
  else if (e.key === 'ArrowRight') { e.preventDefault(); applyFilesWidth(filesWidth - STEP, true) }
  else if (e.key === 'Home' || e.key === 'Enter') { e.preventDefault(); clearWidth(localStorage); applyFilesWidth(DEFAULT_WIDTH, false) }
})

$('open-left').addEventListener('click', () => openDrawer('left'))

// Collapse the left panel on wide screens; remembered per browser.
function setLeftCollapsed(collapsed, save = true) {
  $('app').classList.toggle('left-collapsed', collapsed)
  show($('expand-left'), collapsed)
  if (save) { try { localStorage.setItem('left-panel-collapsed', collapsed ? '1' : '0') } catch { /* private mode */ } }
}
$('collapse-left').addEventListener('click', () => setLeftCollapsed(true))
$('expand-left').addEventListener('click', () => setLeftCollapsed(false))
try { if (localStorage.getItem('left-panel-collapsed') === '1') setLeftCollapsed(true, false) } catch { /* private mode */ }
$('open-right').addEventListener('click', () => {
  if (narrow.matches) openDrawer('right')
  else setFilesOpen(!$('app').classList.contains('files-open'))
})
$('scrim').addEventListener('click', closeDrawers)
for (const b of document.querySelectorAll('[data-close-drawer]')) b.addEventListener('click', closeDrawers)
narrow.addEventListener('change', closeDrawers)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('scrim').hidden) closeDrawers()
})

// ---------- projects and chats ----------

async function loadProjects() {
  try {
    const [projects, convs] = await Promise.all([api.get('/api/web/projects'), api.get('/api/web/conversations')])
    state.projects = Array.isArray(projects) ? projects : []
    state.conversations = (convs && convs.conversations) || []
  } catch (err) {
    if (err.status === 401) return
  }
  renderProjects()
}

// Unread dots: a chat is unread when its newest assistant message is later than
// the last time this browser showed it. First sight of a chat counts as read.
const SEEN_KEY = 'havn-chat-seen'
function loadSeen() {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {}
  } catch {
    return {}
  }
}
function syncSeen() {
  const seen = loadSeen()
  let changed = false
  const ids = new Set()
  for (const c of state.conversations) {
    ids.add(c.id)
    const at = c.lastReplyAt || 0
    const viewing = state.current && state.current.id === c.id && document.visibilityState === 'visible'
    if (seen[c.id] === undefined || (viewing && at > seen[c.id])) {
      seen[c.id] = at
      changed = true
    }
  }
  for (const id of Object.keys(seen)) if (!ids.has(id)) { delete seen[id]; changed = true }
  if (changed) {
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)) } catch { /* private mode */ }
  }
  return seen
}

async function refreshConversations() {
  try {
    const convs = await api.get('/api/web/conversations')
    state.conversations = (convs && convs.conversations) || []
    const fresh = state.current && state.conversations.find((c) => c.id === state.current.id)
    if (fresh) {
      Object.assign(state.current, fresh)
      if (document.activeElement !== $('chat-title')) $('chat-title').value = fresh.title || ''
    }
    renderProjects()
  } catch {
    // keep the list we have
  }
}

/** Most chats a sidebar section lists before the three-dots button expands it. */
const CHAT_LIMIT = 10

// General stays first. With the Settings toggle on, the project with the most recently
// active chat follows; see project-order.js.
let projectOrderOn = loadProjectOrder(localStorage)
function orderedProjects() {
  return orderProjects(state.projects, state.conversations, projectOrderOn)
}

function renderProjects() {
  const list = $('projects')
  const seen = syncSeen()
  list.replaceChildren()
  const known = new Set(state.projects.map((p) => p.id))
  for (const p of orderedProjects()) {
    const open = state.expanded.has(p.id)
    const chats = state.conversations.filter((c) => c.projectId === p.id || (p.id === '' && !known.has(c.projectId)))
    const meta = [p.company, p.status].filter(Boolean).join(' \u00b7 ')
    const item = h('li', { class: 'project' + (open ? ' open' : '') })
    const toggle = h(
      'button',
      { type: 'button', class: 'project-toggle', 'aria-expanded': String(open), icon: 'caret', click: () => toggleProject(p.id) },
      h('span', { class: 'project-text' }, h('span', { class: 'project-name', text: p.name }), meta ? h('span', { class: 'project-meta', text: meta }) : null)
    )
    const add = h('button', {
      type: 'button',
      class: 'icon-btn project-new',
      title: 'New chat in ' + p.name,
      'aria-label': 'New chat in ' + p.name,
      icon: 'plus',
      click: () => newChat(p.id),
    })
    const edit = p.own
      ? h('button', {
          type: 'button',
          class: 'icon-btn project-edit',
          title: 'Edit ' + p.name,
          'aria-label': 'Edit ' + p.name,
          icon: 'edit',
          click: () => openProjectDialog(p),
        })
      : null
    item.append(h('div', { class: 'project-row' }, toggle, edit, add))
    if (open) {
      const ul = h('ul', { class: 'chat-list' })
      if (!chats.length) ul.append(h('li', { class: 'chat-empty', text: 'No chats yet.' }))
      const showAll = state.chatsAll.has(p.id)
      let shown = chats
      if (!showAll && chats.length > CHAT_LIMIT) {
        shown = chats.slice(0, CHAT_LIMIT)
        const cur = state.current && chats.find((c) => c.id === state.current.id)
        if (cur && !shown.includes(cur)) shown.push(cur)
      }
      for (const c of shown) {
        const current = state.current && state.current.id === c.id
        const unread = !current && (c.lastReplyAt || 0) > (seen[c.id] || 0)
        ul.append(
          h(
            'li',
            { class: 'chat-item' + (current ? ' current' : '') + (unread ? ' unread' : '') },
            h('button', {
              type: 'button',
              class: 'chat-open',
              text: c.title || 'New chat',
              title: (c.title || 'New chat') + (unread ? ' (new reply)' : ''),
              'aria-current': current ? 'true' : null,
              click: () => openConversation(c.id),
            }),
            h('button', {
              type: 'button',
              class: 'icon-btn chat-delete',
              'aria-label': 'Delete chat ' + (c.title || 'New chat'),
              icon: 'trash',
              click: () => deleteChat(c),
            })
          )
        )
      }
      if (chats.length > CHAT_LIMIT) {
        const label = showAll ? 'Show fewer chats' : 'Show all ' + chats.length + ' chats'
        ul.append(
          h(
            'li',
            { class: 'chat-more' },
            h('button', {
              type: 'button',
              class: 'chat-more-btn',
              text: showAll ? 'Show less' : '\u22ef',
              title: label,
              'aria-label': label,
              'aria-expanded': String(showAll),
              click: () => {
                if (showAll) state.chatsAll.delete(p.id)
                else state.chatsAll.add(p.id)
                renderProjects()
              },
            })
          )
        )
      }
      item.append(ul)
    }
    list.append(item)
  }
}

// A project's name, standing instructions and files (cards #281, #280).
let editingProject = null
// The dialog's Files list: { name, size } on the box, or, on a new project,
// { name, size, file } held until Save creates the project.
let dialogFiles = []
let filesBusy = false
let savingProject = false

const MAX_PROJECT_FILE_BYTES = 25 * 1024 * 1024

function formatSize(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return n + (n === 1 ? ' byte' : ' bytes')
  if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB'
  const mb = n / (1024 * 1024)
  return (mb < 10 ? mb.toFixed(1) : String(Math.round(mb))) + ' MB'
}

function projectFilesPath(id) {
  return '/api/web/projects/' + encodeURIComponent(id) + '/files'
}

/** Plain words for a project file that did not go in. */
function fileError(err, name) {
  const code = err && err.code
  if (code === 'too_large' || (err && err.status === 413)) return name + ' is larger than 25 MB.'
  if (code === 'too_many') return 'A project can hold 50 files, so ' + name + ' did not go in.'
  if (code === 'project_full') return 'This project has no room for ' + name + '.'
  if (code === 'bad_name') return name + ' has a name that cannot be used. Rename it and try again.'
  if (err && err.status === 401) return ''
  if (err instanceof TypeError) return 'Cannot reach your assistant, so ' + name + ' did not upload.'
  return name + ' did not upload. Try again.'
}

function renderDialogFiles() {
  const list = $('project-files')
  list.replaceChildren()
  for (const f of dialogFiles) {
    list.append(
      h(
        'li',
        { class: 'pfile' + (f.uploading ? ' uploading' : '') },
        f.file || !editingProject
          ? h('span', { class: 'pfile-name', text: f.name, title: f.name })
          : h('a', { class: 'pfile-name', text: f.name, title: 'Download ' + f.name, ...downloadLink(projectFilesPath(editingProject.id) + '/' + encodeURIComponent(f.name), f.name) }),
        h('span', { class: 'pfile-size', text: f.uploading ? 'Uploading' : formatSize(f.size) }),
        h('button', {
          type: 'button',
          class: 'icon-btn',
          title: 'Remove ' + f.name,
          'aria-label': 'Remove ' + f.name,
          icon: 'trash',
          disabled: f.uploading || filesBusy,
          click: () => removeDialogFile(f),
        })
      )
    )
  }
}

async function loadDialogFiles() {
  const p = editingProject
  if (!p) return
  try {
    const r = await api.get(projectFilesPath(p.id))
    if (editingProject !== p) return
    dialogFiles = (r && r.files) || []
  } catch (err) {
    if (editingProject !== p) return
    note($('project-note'), err.status === 401 ? '' : 'Could not load the files.')
  }
  renderDialogFiles()
}

async function removeDialogFile(f) {
  if (f.file) {
    dialogFiles = dialogFiles.filter((x) => x !== f)
    return renderDialogFiles()
  }
  const p = editingProject
  if (!p || !window.confirm('Remove "' + f.name + '" from this project?')) return
  try {
    await api.post(projectFilesPath(p.id) + '/delete', { name: f.name })
  } catch (err) {
    if (err.status !== 404) note($('project-note'), friendly(err, 'Could not remove ' + f.name + '.'))
  }
  await loadDialogFiles()
}

/** Upload files one by one. Resolves to the messages for those that did not go in. */
async function uploadProjectFiles(id, files) {
  const problems = []
  for (const file of files) {
    if (file.size > MAX_PROJECT_FILE_BYTES) {
      problems.push(file.name + ' is larger than 25 MB.')
      continue
    }
    try {
      await api.sendFile(projectFilesPath(id) + '?name=' + encodeURIComponent(file.name), file)
    } catch (err) {
      const text = fileError(err, file.name)
      if (text) problems.push(text)
    }
  }
  return problems
}

async function addDialogFiles(list) {
  const files = [...(list || [])]
  if (!files.length) return
  note($('project-note'), '')
  if (!editingProject) {
    // A new project: hold them until Save creates it.
    const problems = []
    for (const file of files) {
      if (file.size > MAX_PROJECT_FILE_BYTES) problems.push(file.name + ' is larger than 25 MB.')
      else dialogFiles.push({ name: file.name, size: file.size, file })
    }
    note($('project-note'), problems.join('\n'))
    return renderDialogFiles()
  }
  const p = editingProject
  filesBusy = true
  dialogFiles.push(...files.map((file) => ({ name: file.name, size: file.size, uploading: true })))
  renderDialogFiles()
  const problems = await uploadProjectFiles(p.id, files)
  filesBusy = false
  if (editingProject !== p) return
  note($('project-note'), problems.join('\n'))
  await loadDialogFiles()
}

function showProjectForm() {
  show($('project-form'))
  show($('import-view'), false)
  $('project-dialog').setAttribute('aria-labelledby', 'project-dialog-title')
}

function openProjectDialog(p) {
  editingProject = p
  dialogFiles = []
  filesBusy = false
  resetImport()
  showProjectForm()
  $('project-dialog-title').textContent = p ? p.name : 'New project'
  $('project-name').value = p ? p.name : ''
  $('project-instructions').value = p ? p.instructions || '' : ''
  $('project-delete').hidden = !p
  show($('project-import-offer'), !p)
  note($('project-note'), '')
  renderDialogFiles()
  if (p) loadDialogFiles()
  closeDrawers()
  $('project-dialog').showModal()
  $('project-name').focus()
}

function projectError(err) {
  const code = err && err.code
  if (code === 'name_taken') return 'You already have a project with that name.'
  if (code === 'name_reserved') return 'That word is used by the /project command. Pick another name.'
  if (code === 'name_too_many') return 'You have reached the limit of projects.'
  if (code === 'instructions_too_long') return 'Those instructions are over the 8,000 character limit.'
  return friendly(err, 'Could not save that project.')
}

async function saveProject(e) {
  e.preventDefault()
  if (savingProject || filesBusy) return
  const name = $('project-name').value
  const instructions = $('project-instructions').value
  const held = dialogFiles.filter((f) => f.file).map((f) => f.file)
  savingProject = true
  $('project-save').disabled = true
  try {
    let id = editingProject && editingProject.id
    if (!id) id = (await api.post('/api/web/projects', { name })).project.id
    const r = await api.post('/api/web/projects/' + encodeURIComponent(id), { name, instructions })
    state.expanded.add(id)
    let problems = []
    if (held.length) {
      // The project exists now: from here on the dialog edits it.
      editingProject = (r && r.project) || { id, name, instructions, own: true }
      $('project-dialog-title').textContent = editingProject.name
      $('project-delete').hidden = false
      show($('project-import-offer'), false)
      dialogFiles = dialogFiles.map((f) => (f.file ? { name: f.name, size: f.size, uploading: true } : f))
      filesBusy = true
      renderDialogFiles()
      problems = await uploadProjectFiles(id, held)
      filesBusy = false
    }
    await loadProjects()
    syncProjectLabel()
    if (problems.length) {
      note($('project-note'), 'The project is saved. ' + problems.join('\n'))
      await loadDialogFiles()
    } else {
      $('project-dialog').close()
    }
  } catch (err) {
    filesBusy = false
    note($('project-note'), projectError(err))
  } finally {
    savingProject = false
    $('project-save').disabled = false
  }
}

async function deleteProject() {
  const p = editingProject
  if (!p) return
  if (!window.confirm('Delete "' + p.name + '"? Its instructions, files, chats, memory, pinned decisions and scheduled tasks are all removed. This cannot be undone.')) return
  try {
    await api.post('/api/web/projects/' + encodeURIComponent(p.id) + '/delete')
  } catch (err) {
    if (err.status !== 404) return note($('project-note'), projectError(err))
  }
  $('project-dialog').close()
  if (state.current && state.current.projectId === p.id) setCurrent(null, [])
  await loadProjects()
}

function syncProjectLabel() {
  if (state.current) $('chat-project').textContent = projectName(state.current.projectId)
}

/** Drag files onto a zone; onFiles gets the FileList. */
function dropTarget(zone, onFiles) {
  let depth = 0
  const carries = (e) => [...(e.dataTransfer?.types || [])].includes('Files')
  zone.addEventListener('dragenter', (e) => {
    if (!carries(e)) return
    e.preventDefault()
    depth++
    zone.classList.add('dropping')
  })
  zone.addEventListener('dragover', (e) => {
    if (!carries(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  })
  zone.addEventListener('dragleave', (e) => {
    if (!carries(e)) return
    depth = Math.max(0, depth - 1)
    if (!depth) zone.classList.remove('dropping')
  })
  zone.addEventListener('drop', (e) => {
    if (!carries(e)) return
    e.preventDefault()
    depth = 0
    zone.classList.remove('dropping')
    onFiles(e.dataTransfer.files)
  })
}

// ---------- Import from Claude (card #280) ----------

const IMPORT_ERRORS = {
  manifest: 'That is the list of download links. Open it from your email and download projects-000.zip.',
  not_projects: "This doesn't look like the projects file.",
  corrupt: 'This file could not be opened. Download projects-000.zip again and try once more.',
  too_large: 'This file is too large to import.',
  import_expired: 'This import timed out. Upload the file again.',
  not_chatgpt: "This doesn't look like a ChatGPT export. Choose the zip from ChatGPT's email, or the files inside it whose names start with conversations.",
  no_projects: 'There are no ChatGPT projects in this export. Only conversations inside ChatGPT projects come across.',
  chatgpt_corrupt: "This export could not be opened. Download it again from ChatGPT's email and try once more.",
  too_many: 'Your ChatGPT projects hold more than 20,000 conversations, more than one import can take. Contact support for help moving them.',
  too_many_projects: 'This export has more than 1,000 ChatGPT projects, more than one import can take. Contact support for help moving them.',
  // An earlier try may have landed before the connection dropped, which spends the import.
  unconfirmed: 'We could not confirm this import. Check your projects list before trying again.',
}

// gen moves on whenever the view resets, so an answer for an earlier upload is dropped.
// lost: an Import press got no answer at all, so the box may have run it.
// source: 'claude' or 'chatgpt'. names and instructions: what the owner typed for each ChatGPT project.
const importState = { source: 'claude', id: '', rows: [], picked: new Set(), names: new Map(), instructions: new Map(), busy: false, finished: false, lost: false, gen: 0 }

const IMPORT_SOURCES = {
  claude: { title: 'Import from Claude', drop: 'Drop projects-000.zip here or', pick: 'Choose file', accept: '.zip,application/zip', multiple: false },
  chatgpt: { title: 'Import from ChatGPT', drop: 'Drop the ChatGPT export here or', pick: 'Choose files', accept: '.zip,application/zip,.json,application/json', multiple: true },
}

function importStep(step) {
  show($('import-upload'), step === 'upload')
  show($('import-review'), step === 'review')
  show($('import-result'), step === 'result')
  show($('import-run'), step === 'review')
  show($('import-done'), step === 'result')
  show($('import-cancel'), step !== 'result')
}

/** Forget the import on the page, and on the box when one is waiting there. */
function resetImport() {
  if (importState.id && !importState.finished) api.post('/api/web/projects/import/' + encodeURIComponent(importState.id) + '/cancel').catch(() => {})
  importState.gen++
  importState.id = ''
  importState.rows = []
  importState.picked = new Set()
  importState.names = new Map()
  importState.instructions = new Map()
  importState.busy = false
  importState.finished = false
  importState.lost = false
  $('import-rows').replaceChildren()
  $('import-results').replaceChildren()
  importNote('')
  importStep('upload')
}

function openImport(source = 'claude') {
  resetImport()
  importState.source = source
  const s = IMPORT_SOURCES[source]
  $('import-title').textContent = s.title
  $('import-drop-label').textContent = s.drop
  $('import-pick').textContent = s.pick
  $('import-input').accept = s.accept
  $('import-input').multiple = s.multiple
  show($('import-help-claude'), source === 'claude')
  show($('import-help-chatgpt'), source === 'chatgpt')
  $('import-review-hint').textContent =
    source === 'chatgpt'
      ? 'Tick the projects to bring across. ChatGPT does not export project names or instructions, so give each one a name, and paste its instructions under Show if you want them. Its conversations come across as files your assistant can read.'
      : 'Tick the projects to bring across. Read the instructions before you import: they guide every chat in that project.'
  show($('project-form'), false)
  show($('import-view'))
  $('project-dialog').setAttribute('aria-labelledby', 'import-title')
  $('import-pick').focus()
}

/** The import view's status line; calm says it is progress or good news, not a problem. */
function importNote(text, calm = false) {
  $('import-note').classList.toggle('calm', calm)
  note($('import-note'), text)
}

function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many)
}

function syncImportButton() {
  const n = importState.picked.size
  $('import-run').disabled = importState.busy || n === 0
  $('import-run').textContent = n ? 'Import ' + plural(n, 'project', 'projects') : 'Import'
}

function renderChatGPTRows() {
  const list = $('import-rows')
  list.replaceChildren()
  for (const r of importState.rows) {
    const already = r.status === 'already'
    const box = h('input', {
      type: 'checkbox',
      id: 'import-pick-' + r.id,
      checked: importState.picked.has(r.id),
      disabled: already,
      'aria-label': 'Import ' + (importState.names.get(r.id) || r.name),
    })
    box.addEventListener('change', () => {
      if (box.checked) importState.picked.add(r.id)
      else importState.picked.delete(r.id)
      syncImportButton()
    })
    const name = h('input', { type: 'text', class: 'import-name-input', maxlength: '80', value: importState.names.get(r.id) ?? r.name, disabled: already, 'aria-label': 'Project name' })
    name.addEventListener('input', () => {
      importState.names.set(r.id, name.value)
      box.setAttribute('aria-label', 'Import ' + (name.value || r.name))
    })
    const instr = h('textarea', { class: 'import-instructions-input', rows: '5', disabled: already, 'aria-label': 'Instructions for this project', placeholder: "Paste this project's instructions from ChatGPT, if it has any." })
    instr.value = importState.instructions.get(r.id) ?? ''
    instr.addEventListener('input', () => importState.instructions.set(r.id, instr.value))
    const detail = h(
      'div',
      { class: 'import-detail', hidden: true },
      already ? null : h('p', { class: 'import-files-label', text: 'Instructions (optional):' }),
      already ? null : instr,
      h('p', { class: 'import-files-label', text: 'Conversations:' }),
      h('ul', { class: 'import-files' }, r.titles.map((t) => h('li', { text: t }))),
      r.fileNames.length ? h('p', { class: 'import-files-label', text: 'Saved as:' }) : null,
      r.fileNames.length ? h('ul', { class: 'import-files' }, r.fileNames.map((f) => h('li', { text: f }))) : null
    )
    const toggle = h('button', {
      type: 'button',
      class: 'link-btn',
      text: 'Show',
      'aria-expanded': 'false',
      click: (e) => {
        const open = detail.hidden
        detail.hidden = !open
        e.currentTarget.textContent = open ? 'Hide' : 'Show'
        e.currentTarget.setAttribute('aria-expanded', String(open))
      },
    })
    const dates = r.from && r.to ? (r.from === r.to ? r.from : r.from + ' to ' + r.to) : ''
    const latest = r.titles.slice(0, 5).join(' · ')
    list.append(
      h(
        'li',
        { class: 'import-row' + (already ? ' off' : '') },
        box,
        h('span', { class: 'import-name' }, name, already ? h('span', { class: 'import-tag', text: 'Already here' }) : null),
        h('span', { class: 'import-meta' }, plural(r.conversations, 'conversation', 'conversations') + (dates ? ' · ' + dates : '') + ' ', toggle),
        latest ? h('span', { class: 'import-meta', text: 'Latest: ' + latest }) : null,
        detail
      )
    )
  }
  syncImportButton()
}

function renderImportRows() {
  if (importState.source === 'chatgpt') return renderChatGPTRows()
  const list = $('import-rows')
  list.replaceChildren()
  for (const r of importState.rows) {
    const already = r.status === 'already'
    const box = h('input', {
      type: 'checkbox',
      id: 'import-pick-' + r.uuid,
      checked: importState.picked.has(r.uuid),
      disabled: already,
      'aria-label': 'Import ' + r.name,
    })
    box.addEventListener('change', () => {
      if (box.checked) importState.picked.add(r.uuid)
      else importState.picked.delete(r.uuid)
      syncImportButton()
    })
    const name = h(
      'label',
      { class: 'import-name', for: box.id },
      r.name,
      already ? h('span', { class: 'import-tag', text: 'Already here' }) : null,
      r.starter ? h('span', { class: 'import-tag', text: "Claude's example" }) : null
    )
    // What the owner's tick approves: the instructions and the names its files will be saved under.
    const fileNames = r.fileNames || []
    const detail =
      r.instructions || fileNames.length
        ? h(
            'div',
            { class: 'import-detail', hidden: true },
            r.instructions ? h('pre', { class: 'import-instructions', text: r.instructions }) : null,
            fileNames.length ? h('p', { class: 'import-files-label', text: 'Files:' }) : null,
            fileNames.length ? h('ul', { class: 'import-files' }, fileNames.map((f) => h('li', { text: f }))) : null
          )
        : null
    const toggle = detail
      ? h('button', {
          type: 'button',
          class: 'link-btn',
          text: 'Show',
          'aria-expanded': 'false',
          click: (e) => {
            const open = detail.hidden
            detail.hidden = !open
            e.currentTarget.textContent = open ? 'Hide' : 'Show'
            e.currentTarget.setAttribute('aria-expanded', String(open))
          },
        })
      : null
    const meta = h(
      'span',
      { class: 'import-meta' },
      (r.hasInstructions ? 'Instructions: yes' : 'Instructions: none') + ' · ' + (r.files ? plural(r.files, 'file', 'files') : 'No files') + (toggle ? ' ' : ''),
      toggle
    )
    list.append(
      h(
        'li',
        { class: 'import-row' + (already ? ' off' : '') },
        box,
        name,
        meta,
        r.warnings.map((w) => h('span', { class: 'import-warn', text: w })),
        detail
      )
    )
  }
  syncImportButton()
}

async function uploadChatGPT(files) {
  if (!files.length || importState.busy) return
  importState.busy = true
  const gen = importState.gen
  importNote('Reading the export on this computer. A large one takes a minute...', true)
  try {
    const read = await readChatGPTExport(files)
    if (gen !== importState.gen) return
    importNote('Sending ' + plural(read.conversations, 'project conversation', 'project conversations') + ' to your assistant...', true)
    const r = await api.sendFile('/api/web/projects/chatgpt-import', read.blob)
    if (gen !== importState.gen) {
      if (r && r.importId) api.post('/api/web/projects/import/' + encodeURIComponent(r.importId) + '/cancel').catch(() => {})
      return
    }
    importState.id = r.importId
    importState.rows = r.rows || []
    importState.picked = new Set(importState.rows.filter((x) => x.status === 'new').map((x) => x.id))
    const notes = []
    if (r.unreadable > 0) notes.push(r.unreadable === 1 ? '1 conversation could not be read.' : r.unreadable + ' conversations could not be read.')
    importNote(notes.join('\n'))
    importStep('review')
    importState.busy = false
    renderImportRows()
  } catch (err) {
    if (gen !== importState.gen) return
    importState.busy = false
    const known = err.code === 'corrupt' ? IMPORT_ERRORS.chatgpt_corrupt : IMPORT_ERRORS[err.code]
    importNote(known || (err.status === 413 ? IMPORT_ERRORS.too_large : friendly(err, 'Could not read that export. Try again.')))
  }
}

async function uploadImport(list) {
  if (importState.source === 'chatgpt') return uploadChatGPT([...(list || [])])
  const file = list && list[0]
  if (!file || importState.busy) return
  importState.busy = true
  const gen = importState.gen
  importNote('Reading ' + file.name + '...', true)
  try {
    const r = await api.sendFile('/api/web/projects/import', file)
    if (gen !== importState.gen) {
      // The dialog closed meanwhile: drop this one on the box too.
      if (r && r.importId) api.post('/api/web/projects/import/' + encodeURIComponent(r.importId) + '/cancel').catch(() => {})
      return
    }
    importState.id = r.importId
    importState.rows = r.rows || []
    importState.picked = new Set(importState.rows.filter((x) => x.status === 'new' && !x.starter).map((x) => x.uuid))
    const notes = []
    if (!importState.rows.length) notes.push('There are no projects in this file.')
    if (r.unreadable > 0) notes.push(r.unreadable === 1 ? '1 project in the file could not be read.' : r.unreadable + ' projects in the file could not be read.')
    importNote(notes.join('\n'))
    importStep('review')
    importState.busy = false
    renderImportRows()
  } catch (err) {
    if (gen !== importState.gen) return
    importState.busy = false
    importNote(IMPORT_ERRORS[err.code] || (err.status === 413 ? IMPORT_ERRORS.too_large : friendly(err, 'Could not read that file. Try again.')))
  }
}

function renderImportResults(rows) {
  const list = $('import-results')
  list.replaceChildren()
  for (const r of rows) {
    const status =
      r.status === 'created'
        ? h('span', { class: 'import-ok', text: 'Imported' })
        : r.status === 'skipped'
          ? h('span', { class: 'import-meta', text: 'Already here, so it was left as it is.' })
          : h('span', { class: 'import-error', text: 'Not imported. ' + (r.reason || 'Something went wrong.') })
    list.append(
      h(
        'li',
        { class: 'import-row result' },
        h('span', { class: 'import-name', text: r.name }),
        status,
        // On an imported project the reason is a note, not a failure.
        r.status === 'created' && r.reason ? h('span', { class: 'import-warn', text: r.reason }) : null,
        r.leftOut && r.leftOut.length ? h('span', { class: 'import-warn', text: 'Left out: ' + r.leftOut.join(', ') }) : null
      )
    )
  }
}

async function runImportNow() {
  if (importState.busy || !importState.id || !importState.picked.size) return
  importState.busy = true
  syncImportButton()
  importNote('Importing...', true)
  try {
    const r =
      importState.source === 'chatgpt'
        ? await api.post('/api/web/projects/chatgpt-import/' + encodeURIComponent(importState.id), {
            projects: importState.rows
              .filter((x) => importState.picked.has(x.id))
              .map((x) => ({ id: x.id, name: (importState.names.get(x.id) ?? x.name).trim() || x.name, instructions: importState.instructions.get(x.id) ?? '' })),
          })
        : await api.post('/api/web/projects/import/' + encodeURIComponent(importState.id), { uuids: [...importState.picked] })
    importState.finished = true
    const rows = (r && r.rows) || []
    const made = rows.filter((x) => x.status === 'created')
    for (const x of made) if (x.projectId) state.expanded.add(x.projectId)
    renderImportResults(rows)
    importNote(made.length ? 'Imported ' + plural(made.length, 'project', 'projects') + '.' : 'Nothing was imported.', made.length > 0)
    importStep('result')
    await loadProjects()
  } catch (err) {
    if (err.code === 'import_expired') {
      const lost = importState.lost
      importState.finished = true
      resetImport()
      importNote(lost ? IMPORT_ERRORS.unconfirmed : IMPORT_ERRORS.import_expired)
    } else {
      // A network failure means no answer came back, not that the box refused it.
      if (err instanceof TypeError) importState.lost = true
      importNote(friendly(err, 'Could not import. Try again.'))
    }
  } finally {
    importState.busy = false
    syncImportButton()
    $('import-done').focus()
  }
}

$('project-add').addEventListener('click', () => openProjectDialog(null))
$('project-form').addEventListener('submit', saveProject)
$('project-cancel').addEventListener('click', () => $('project-dialog').close())
$('project-delete').addEventListener('click', deleteProject)
$('project-pick').addEventListener('click', () => $('project-file-input').click())
$('project-file-input').addEventListener('change', () => {
  const files = [...$('project-file-input').files]
  $('project-file-input').value = ''
  addDialogFiles(files)
})
dropTarget($('project-drop'), addDialogFiles)
$('project-import-open').addEventListener('click', () => openImport('claude'))
$('project-import-chatgpt').addEventListener('click', () => openImport('chatgpt'))
$('import-pick').addEventListener('click', () => $('import-input').click())
$('import-input').addEventListener('change', () => {
  const files = [...$('import-input').files]
  $('import-input').value = ''
  uploadImport(files)
})
dropTarget($('import-drop'), uploadImport)
$('import-run').addEventListener('click', runImportNow)
$('import-cancel').addEventListener('click', () => $('project-dialog').close())
$('import-done').addEventListener('click', () => $('project-dialog').close())
// However the dialog closes (Cancel, Escape), a waiting import is dropped on the box too.
$('project-dialog').addEventListener('close', resetImport)

function toggleProject(id) {
  if (state.expanded.has(id)) state.expanded.delete(id)
  else state.expanded.add(id)
  renderProjects()
}

async function newChat(projectId) {
  try {
    const r = await api.post('/api/web/conversations', { projectId })
    state.conversations.unshift(r.conversation)
    state.expanded.add(projectId)
    setCurrent(r.conversation, [])
    closeDrawers()
    $('input').focus()
  } catch (err) {
    note($('composer-note'), friendly(err, 'Could not start a chat.'))
  }
}

async function deleteChat(c) {
  if (!window.confirm('Delete "' + (c.title || 'New chat') + '"? This cannot be undone.')) return
  try {
    await api.post('/api/web/conversations/' + encodeURIComponent(c.id) + '/delete')
  } catch (err) {
    if (err.status !== 404) return note($('composer-note'), friendly(err, 'Could not delete that chat.'))
  }
  state.conversations = state.conversations.filter((x) => x.id !== c.id)
  if (state.current && state.current.id === c.id) setCurrent(null, [])
  renderProjects()
}

async function openConversation(id) {
  closeDrawers()
  note($('composer-note'), '')
  try {
    const r = await api.get('/api/web/conversations/' + encodeURIComponent(id) + '/messages')
    setCurrent(r.conversation, r.messages || [], r.queue || [])
    // A reply in progress, or messages waiting: show them as they run.
    if (r.running || (r.queue && r.queue.length)) follow(id)
  } catch (err) {
    note($('composer-note'), friendly(err, 'Could not open that chat.'))
    if (err.status === 404) refreshConversations()
  }
}

// Fill a picker so the entry that is really the default says so. The default
// entry keeps value '' (follow the default); when the default is unknown it
// stays a plain "Default" entry.
function fillPicker(select, choices, defaultValue, defaultName) {
  select.textContent = ''
  // A default the list does not offer still gets an entry, or the picker shows
  // nothing; it carries the default's name when the box says which it is.
  if (!defaultValue || !choices.some(([value]) => value === defaultValue)) {
    select.append(new Option(defaultName ? defaultName + ' (default)' : 'Default', ''))
  }
  for (const [value, label] of choices) {
    if (value === defaultValue) select.append(new Option(label + ' (default)', ''))
    else select.append(new Option(label, value))
  }
}

// The defaults for a chat whose stored model is `stored`: the box's own
// answer when it gave one, else /api/web/defaults (older boxes).
function pickerDefaultsFor(stored, defaults, box) {
  const key = stored || ''
  return {
    model: box.model ? box.model.ref || null : defaults.model,
    modelName: box.model ? box.model.name || null : null,
    effort: Object.prototype.hasOwnProperty.call(box.efforts, key) ? box.efforts[key] : defaults.effort,
  }
}

function pickerValue(stored, defaultValue) {
  return !stored || stored === defaultValue ? '' : stored
}

function renderPickers() {
  const c = state.current
  const stored = c ? c.model : state.pending.model
  const { model, modelName, effort } = pickerDefaultsFor(stored, state.defaults, { model: DEFAULT_MODEL, efforts: MODEL_DEFAULT_EFFORT })
  // A choice the list no longer offers (its key was removed) still shows.
  const choices = stored && !MODELS.some(([v]) => v === stored) ? [...MODELS, [stored, stored]] : MODELS
  fillPicker($('chat-model'), choices, model, modelName)
  $('chat-model').value = pickerValue(stored, model)
  // Only the levels the chosen model takes; a stored one it lacks still shows.
  const storedEffort = c ? c.effort : state.pending.effort
  const levels = MODEL_EFFORTS[stored || '']
  let efforts = levels ? EFFORTS.filter(([v]) => levels.includes(v)) : EFFORTS
  if (storedEffort && !efforts.some(([v]) => v === storedEffort)) {
    const known = EFFORTS.find(([v]) => v === storedEffort)
    efforts = [...efforts, [storedEffort, (known ? known[1] : storedEffort) + ' (not on this model)']]
  }
  const effortDefault = efforts.some(([v]) => v === effort) ? effort : null
  fillPicker($('chat-effort'), efforts, effortDefault)
  $('chat-effort').value = pickerValue(storedEffort, effortDefault)
  const none = Boolean(levels) && levels.length === 0
  $('chat-effort').disabled = none && !storedEffort
  $('chat-effort').title = none ? 'This model has no effort setting' : ''
}

async function loadDefaults() {
  try {
    const d = await api.get('/api/web/defaults')
    state.defaults = { model: (d && d.model) || null, effort: (d && d.effort) || null }
  } catch {
    // keep what we have: the pickers fall back to a plain "Default"
  }
  try {
    const m = await api.get('/api/web/models')
    const all = (m && m.models) || []
    const listed = all.filter((x) => x.ref).map((x) => [x.ref, x.label])
    if (listed.length) MODELS = listed
    MODEL_EFFORTS = {}
    MODEL_DEFAULT_EFFORT = {}
    for (const x of all) {
      if (Array.isArray(x.efforts)) MODEL_EFFORTS[x.ref || ''] = x.efforts
      if ('defaultEffort' in x) MODEL_DEFAULT_EFFORT[x.ref || ''] = x.defaultEffort || null
    }
    const d = m && m.default
    DEFAULT_MODEL = d && typeof d.ref === 'string' ? { ref: d.ref, name: typeof d.name === 'string' ? d.name : '' } : null
  } catch {
    // keep the tiers
  }
  renderPickers()
}

function setCurrent(conv, messages, queue = []) {
  // A call belongs to its chat: showing another one ends it (it bills by the second).
  if (vc.call && (!conv || conv.id !== vc.convId)) endCall()
  // The viewer belongs to the chat it was opened from; a refresh of the same chat keeps it.
  if (!(conv && state.current && conv.id === state.current.id)) closePreview()
  state.gen++
  recall.reset()
  state.current = conv
  state.messages = messages
  state.queue = queue
  const has = Boolean(conv)
  $('chat-title').disabled = !has
  if (has) state.pending = { model: '', effort: '' }
  $('chat-title').value = has ? conv.title || '' : ''
  renderPickers()
  // /model in Telegram can change the default between chats.
  if (has) loadDefaults()
  $('chat-project').textContent = has ? projectName(conv.projectId) : ''
  if (has) state.expanded.add(conv.projectId)
  renderMessages()
  renderProjects()
  updateRunning()
}

// ---------- chat header ----------

async function saveConversation(fields) {
  const conv = state.current
  if (!conv) return
  try {
    const r = await api.post('/api/web/conversations/' + encodeURIComponent(conv.id), fields)
    Object.assign(conv, r.conversation)
    const listed = state.conversations.find((c) => c.id === conv.id)
    if (listed) Object.assign(listed, r.conversation)
    renderProjects()
    // A new model can take other effort levels (card #272).
    if ('model' in fields) renderPickers()
  } catch (err) {
    note($('composer-note'), friendly(err, 'Could not save that change.'))
  }
}

$('chat-title').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    $('chat-title').blur()
  } else if (e.key === 'Escape') {
    $('chat-title').value = (state.current && state.current.title) || ''
    $('chat-title').blur()
  }
})
$('chat-title').addEventListener('change', () => {
  const title = $('chat-title').value.trim()
  if (state.current && title !== (state.current.title || '')) saveConversation({ title })
})
// With no chat yet (fresh page), remember the pick; ensureConversation applies it.
function pick(field) {
  const value = $(field === 'model' ? 'chat-model' : 'chat-effort').value
  if (state.current) saveConversation({ [field]: value })
  else state.pending[field] = value
}
$('chat-model').addEventListener('change', () => {
  pick('model')
  // The effort picker shows what the new model takes (saveConversation
  // redraws it once a chat's pick is saved).
  if (!state.current) renderPickers()
})
$('chat-effort').addEventListener('change', () => pick('effort'))

// ---------- messages ----------

function fileUrl(messageId, index) {
  return '/api/web/messages/' + encodeURIComponent(messageId) + '/files/' + encodeURIComponent(index)
}

// ---------- files from the box inside the iPhone app (ADO #217) ----------
// A link or picture pointing at the box carries no sign-in in the app (the page
// is not on the box's site), so the app fetches with the token and shows or
// saves the bytes from memory. In a browser the plain address works as before.

/** Save a file from the box under `name`. */
async function saveFromBox(path, name) {
  try {
    const { blob } = await api.getFile(path)
    // Saved as plain bytes: never opened, so the page cannot be made to run it.
    const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }))
    const a = h('a', { href: url, download: name || 'file' })
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
  } catch {
    // a 401 already showed the signed-out screen; anything else leaves the page as it was
  }
}

/** Link attributes for downloading `path` as `name`: the address in a browser, a fetch in the app. */
function downloadLink(path, name) {
  if (!api.isAppMode()) return { href: path, download: name }
  return {
    href: '#',
    click: (e) => {
      e.preventDefault()
      saveFromBox(path, name)
    },
  }
}

/** Show a picture from the box in `img`, only as one of the image types previews allow. */
async function loadBoxImage(img, path) {
  try {
    const res = await api.apiFetch(path)
    if (res.status === 401) return signedOut('')
    if (!res.ok) return
    const type = previewBlobType('image', res.headers.get('content-type'))
    if (!type) return
    const url = URL.createObjectURL(new Blob([await res.blob()], { type }))
    img.addEventListener('load', () => URL.revokeObjectURL(url), { once: true })
    img.addEventListener('error', () => URL.revokeObjectURL(url), { once: true })
    img.src = url
  } catch {
    // left blank, with its name as the alt text
  }
}

// A button click is sent as this text, the same contract as Telegram's.
const CLICK_PREFIX = '[button_click]: '

function messageEl(m) {
  const el = h('div', { class: 'msg ' + (m.role === 'user' ? 'user' : 'assistant'), 'data-mid': m.id == null ? null : String(m.id) })
  const content = m.content || ''
  if (m.role === 'user' && content.startsWith(CLICK_PREFIX)) {
    // Show a click as the label it chose, styled like the button.
    el.append(h('div', { class: 'msg-body click', text: content.slice(CLICK_PREFIX.length) }))
  } else {
    const body = h('div', { class: 'msg-body' })
    body.innerHTML = renderMarkdown(content)
    el.append(body)
  }
  if (m.files && m.files.length) {
    const files = h('div', { class: 'msg-files' })
    for (const f of m.files) {
      // A message still on its way shows the tray's local copy (f.url, f.text).
      const url = f.url || fileUrl(m.id, f.index)
      if (f.pasted) {
        files.append(pastedEl(f, url))
        continue
      }
      // Inside the iPhone app a box address carries no sign-in, so pictures and
      // downloads are fetched with the token instead (ADO #217). The tray's local copy needs neither.
      const fromBox = !f.url && api.isAppMode()
      if (f.kind === 'photo') {
        if (fromBox) {
          const img = h('img', { alt: f.name })
          loadBoxImage(img, url)
          files.append(h('a', { class: 'file-thumb', href: '#', title: 'Open full size', click: (e) => {
            e.preventDefault()
            preview({ name: f.name, url, kind: 'image', download: f.name })
          } }, img))
        } else {
          files.append(h('a', { class: 'file-thumb', href: url, target: '_blank', rel: 'noopener', title: 'Open full size' }, h('img', { src: url, alt: f.name, loading: 'lazy' })))
        }
        if (m.role === 'user') continue // the owner's own picture needs no download chip
      }
      files.append(h('a', { class: 'file-chip', icon: 'clip', ...(fromBox ? downloadLink(url, f.name) : { href: url, download: f.name }) }, h('span', { text: f.name })))
    }
    // The owner's attachments sit above their words, as they were in the tray.
    if (m.role === 'user') el.prepend(files)
    else el.append(files)
  }
  if (m.voice) {
    el.classList.add('voice')
    el.append(h('span', { class: 'msg-tag', icon: 'wave' }, 'Voice call'))
  }
  if (m.buttons && m.buttons.length) {
    // A card takes one answer: once clicked (here, in another tab, or before
    // a reload) its buttons stay off. The server enforces the same rule.
    const row = h('div', { class: 'msg-buttons' + (m.buttonsUsed ? ' used' : '') })
    for (const label of m.buttons) {
      row.append(
        h('button', {
          type: 'button',
          class: 'reply-btn',
          text: label,
          click: () => {
            if (row.classList.contains('used')) return
            m.buttonsUsed = true
            row.classList.add('used')
            updateReplyButtons()
            send(CLICK_PREFIX + label)
          },
        })
      )
    }
    el.append(row)
  }
  if (content.trim() && !content.startsWith(CLICK_PREFIX)) el.append(copyButton(content, m.createdAt || Date.now()))
  return el
}

/** Copy text to the clipboard. The async API needs https or localhost; the plain-http LAN address falls back. */
async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to the old way
  }
  const back = document.activeElement
  const ta = h('textarea', { 'aria-hidden': 'true', tabindex: '-1', readonly: '' })
  ta.value = text
  ta.className = 'copy-scratch'
  document.body.append(ta)
  ta.select()
  ta.setSelectionRange(0, text.length) // iOS copies nothing without it
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  ta.remove()
  if (back && typeof back.focus === 'function') back.focus() // a keyboard user keeps their place
  return ok
}

/** The button under a past message: hover, focus or touch shows it; one click copies the whole text (card #309). */
function copyButton(text, sentAt) {
  // Icon only (Marc, 2026-12-07); the word stays for screen readers, and a tick shows it worked.
  const label = h('span', { class: 'sr-only', role: 'status', text: '' })
  let timer = 0
  const btn = h('button', { type: 'button', class: 'msg-copy', icon: 'copy', 'aria-label': 'Copy this message', title: copyLabel(false) }, label)
  const setIcon = (name) => btn.querySelector('svg').replaceWith(h('span', { icon: name }).firstChild)
  btn.addEventListener('click', async () => {
    const ok = await copyText(text)
    label.textContent = ok ? copyLabel(true) : 'Could not copy'
    btn.setAttribute('aria-label', ok ? 'Copied' : 'Could not copy')
    btn.title = ok ? copyLabel(true) : 'Could not copy'
    btn.classList.toggle('copied', ok)
    setIcon(ok ? 'check' : 'copy')
    clearTimeout(timer)
    timer = setTimeout(() => {
      label.textContent = ''
      btn.setAttribute('aria-label', 'Copy this message')
      btn.title = copyLabel(false)
      btn.classList.remove('copied')
      setIcon('copy')
    }, 1500)
  })
  const when = sentLabel(sentAt, Date.now(), state.general ? state.general.timeFormat24h : undefined)
  const stamp = when
    ? h('time', { class: 'msg-time', datetime: new Date(sentAt).toISOString(), title: new Date(sentAt).toLocaleString(), text: when })
    : null
  return h('div', { class: 'msg-actions' }, ...(stamp ? [stamp, btn] : [btn]))
}

const lines = (t) => t.split('\n').length
const pasteLabel = (t) => 'Pasted text' + (t == null ? '' : ' · ' + lines(t) + (lines(t) === 1 ? ' line' : ' lines'))

/** Pasted text in a message: collapsed to a chip, opened on demand. */
function pastedEl(f, url) {
  const pre = h('pre', { class: 'paste-body' })
  const summary = h('summary', { text: pasteLabel(f.text) })
  const box = h('details', { class: 'paste-chip' }, summary, pre)
  let loaded = false
  const fill = (t) => {
    loaded = true
    pre.textContent = t
    summary.textContent = pasteLabel(t)
  }
  if (f.text != null) fill(f.text)
  box.addEventListener('toggle', async () => {
    if (!box.open || loaded) return
    pre.textContent = 'Loading...'
    try {
      const res = await api.apiFetch(url)
      if (res.status === 401) return signedOut('')
      if (!res.ok) throw new Error(String(res.status))
      fill(await res.text())
    } catch {
      pre.textContent = 'Could not load the pasted text.'
    }
  })
  return box
}

function renderMessages() {
  const box = $('messages')
  box.replaceChildren()
  if (!state.messages.length) {
    box.append($('empty-template').content.cloneNode(true))
  }
  for (const m of state.messages) box.append(messageEl(m))
  if (vc.leftover && isHere(vc.leftoverConv)) box.append(vc.leftover)
  if (vc.live && isHere(vc.convId)) box.append(vc.live)
  renderQueue()
  scrollDown(true)
}

function scrollDown(force) {
  const box = $('messages')
  const near = box.scrollHeight - box.scrollTop - box.clientHeight < 160
  if (force || near) box.scrollTop = box.scrollHeight
}

function updateReplyButtons() {
  // Like Telegram's keyboard: only the latest reply's buttons stay live. A
  // click while a reply is still being written waits its turn (card #250).
  const replies = $('messages').querySelectorAll('.msg.assistant:not(.streaming)')
  const last = replies[replies.length - 1]
  for (const b of $('messages').querySelectorAll('.reply-btn')) {
    b.disabled = !last || !last.contains(b) || b.closest('.msg-buttons').classList.contains('used')
  }
}

function updateRunning() {
  // Send stays on while a reply is written: what is sent then waits its turn.
  show($('stop'), Boolean(state.current && state.busy.has(state.current.id)))
  updateReplyButtons()
}

/** Put a message in the chat, above any that are still waiting. */
function place(el) {
  const box = $('messages')
  const empty = box.querySelector('.empty')
  if (empty) empty.remove()
  box.insertBefore(el, box.querySelector('.msg.queued'))
}

const isHere = (convId) => Boolean(state.current && state.current.id === convId)

// ---------- waiting messages (card #250) ----------
//
// A message sent while a reply is still being written waits on the box, in
// order, and runs when the one before it finishes. Until it starts it can be
// edited or removed here. The box keeps the queue, so a reload shows it.

function queuedEl(q, position) {
  const el = h('div', { class: 'msg user queued' })
  const click = q.text.startsWith(CLICK_PREFIX)
  if (q.files && q.files.length) {
    el.append(h('div', { class: 'msg-files' }, q.files.map((f) => h('span', { class: 'file-chip', icon: 'clip' }, h('span', { text: f.name })))))
  }
  if (q.editing) {
    const area = h('textarea', { class: 'queue-edit', rows: '3', maxlength: '100000', 'aria-label': 'Edit this waiting message' })
    area.value = q.draft
    area.addEventListener('input', () => {
      q.draft = area.value
    })
    const done = () => {
      q.editing = false
      renderQueue()
    }
    area.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') done()
      else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault()
        saveQueued(q)
      }
    })
    el.append(
      area,
      h(
        'div',
        { class: 'queue-foot' },
        h('button', { type: 'button', class: 'small-btn', text: 'Save', click: () => saveQueued(q) }),
        h('button', { type: 'button', class: 'small-btn ghost', text: 'Cancel', click: done })
      )
    )
    requestAnimationFrame(() => area.focus())
    return el
  }
  if (click) {
    el.append(h('div', { class: 'msg-body click', text: q.text.slice(CLICK_PREFIX.length) }))
  } else if (q.text) {
    const body = h('div', { class: 'msg-body' })
    body.innerHTML = renderMarkdown(q.text)
    el.append(body)
  }
  const foot = h('div', { class: 'queue-foot' }, h('span', { class: 'queue-label', text: queueLabel(q, position) }))
  if (q.id && q.state === 'queued') {
    if (!click) {
      foot.append(
        h('button', {
          type: 'button',
          class: 'queue-btn',
          text: 'Edit',
          click: () => {
            q.editing = true
            q.draft = q.text
            renderQueue()
          },
        })
      )
    }
    foot.append(h('button', { type: 'button', class: 'queue-btn', text: 'Remove', 'aria-label': 'Remove this waiting message', click: () => removeQueued(q) }))
  }
  el.append(foot)
  return el
}

function renderQueue() {
  const box = $('messages')
  for (const el of box.querySelectorAll('.msg.queued')) el.remove()
  if (state.queue.length) {
    const empty = box.querySelector('.empty')
    if (empty) empty.remove()
  }
  state.queue.forEach((q, i) => box.append(queuedEl(q, i)))
  updateReplyButtons()
}

/** Take a message off this page's queue: it started, or it is gone. */
function dropQueued(convId, match) {
  if (!isHere(convId)) return
  const before = state.queue.length
  state.queue = state.queue.filter((q) => !match(q))
  if (state.queue.length !== before) renderQueue()
}

const queuePath = (convId, q) => '/api/web/conversations/' + encodeURIComponent(convId) + '/queue/' + encodeURIComponent(q.id)

async function saveQueued(q) {
  if (!state.current) return
  const convId = state.current.id
  const text = (q.draft || '').trim()
  if (!text && !(q.files && q.files.length)) {
    note($('composer-note'), 'Type something, or remove the message instead.')
    return
  }
  try {
    const r = await api.post(queuePath(convId, q), { text })
    Object.assign(q, r.item)
    q.editing = false
  } catch (err) {
    if (err.status === 400 && err.code === 'runs_now') {
      // A command that acts at once (or a key a /secret set waits for) is
      // never written into a waiting message: it goes as a new message.
      q.editing = false
      if (!$('input').value.trim()) $('input').value = text
      note($('composer-note'), 'That one cannot wait in line. It is back in the box: send it as a new message.')
    } else if (err.status === 409 || err.status === 404) {
      // Too late: it has started (or finished) as it was.
      q.editing = false
      note($('composer-note'), 'That message had already started, so it went as it was.')
      if (err.status === 404) dropQueued(convId, (x) => x === q)
    } else {
      note($('composer-note'), friendly(err, 'Could not save that change.'))
      return
    }
  }
  if (isHere(convId)) renderQueue()
}

async function removeQueued(q) {
  if (!state.current) return
  const convId = state.current.id
  try {
    await api.post(queuePath(convId, q) + '/delete')
  } catch (err) {
    if (err.status === 409) {
      note($('composer-note'), 'That message had already started, so it could not be removed.')
      return
    }
    if (err.status !== 404) {
      note($('composer-note'), friendly(err, 'Could not remove that message.'))
      return
    }
  }
  dropQueued(convId, (x) => x === q)
}

// ---------- sending and streaming ----------

async function ensureConversation() {
  if (state.current) return state.current
  const r = await api.post('/api/web/conversations', { projectId: '' })
  let conv = r.conversation
  const { model, effort } = state.pending
  if (model || effort) {
    try {
      const u = await api.post('/api/web/conversations/' + encodeURIComponent(conv.id), { model, effort })
      conv = u.conversation
    } catch {
      // the chat still starts, on the defaults
    }
  }
  state.conversations.unshift(conv)
  setCurrent(conv, [])
  return conv
}

/** The owner's message as the page shows it before the box has stored it. */
function localMessage(text, tray) {
  return {
    id: 0,
    role: 'user',
    content: text,
    files: tray.map((a) => (a.kind === 'paste' ? { name: 'pasted-text.txt', kind: 'document', pasted: true, text: a.text } : { name: a.name, kind: a.kind, url: a.url })),
    buttons: [],
  }
}

/**
 * One reply on the page: the working bubble and the stream handlers that fill
 * it. userMsg is shown first when given; otherwise the box's `user` event adds
 * it. Once the page shows another chat (setCurrent), the view goes quiet.
 */
function turnView(convId, userMsg) {
  const gen = state.gen
  const live = () => state.gen === gen && isHere(convId)
  let userEl = null
  if (userMsg) {
    state.messages.push(userMsg)
    userEl = messageEl(userMsg)
    place(userEl)
  }
  const reply = h('div', { class: 'msg assistant streaming' })
  const body = h('div', { class: 'msg-body' })
  const status = h('div', { class: 'msg-status' })
  const dots = () => h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'))
  const setStatus = (label) => {
    status.replaceChildren(dots(), label ? h('span', { text: label }) : '')
  }
  setStatus('')
  reply.append(body, status)
  place(reply)
  scrollDown(true)

  let acc = ''
  let frame = 0
  let over = false
  const paint = () => {
    frame = 0
    if (over) return
    body.innerHTML = renderMarkdown(stripMarkers(acc))
    scrollDown(false)
  }
  const finishWith = (msg, cls) => {
    if (over) return
    over = true
    if (frame) cancelAnimationFrame(frame)
    if (!live()) return
    if (msg) {
      state.messages.push(msg)
      const el = messageEl(msg)
      if (cls) el.classList.add(cls)
      reply.replaceWith(el)
    } else {
      reply.remove()
    }
    updateReplyButtons()
  }
  const dropUser = () => {
    if (userEl) userEl.remove()
    const i = state.messages.indexOf(userMsg)
    if (i >= 0) state.messages.splice(i, 1)
  }
  const handlers = {
    onUser: (m) => {
      if (!live()) return
      if (userMsg) {
        userMsg.id = m.id // shown already; now it has the box's id
        return
      }
      // A reloaded page already has it in the history.
      if (state.messages.some((x) => x.id === m.id)) return
      userMsg = m
      state.messages.push(m)
      userEl = messageEl(m)
      reply.before(userEl)
    },
    onQueued: (ahead) => setStatus(ahead > 0 ? 'Waiting for ' + ahead + (ahead === 1 ? ' earlier request' : ' earlier requests') : ''),
    onDelta: (t) => {
      acc += t
      setStatus('')
      if (!frame) frame = requestAnimationFrame(paint)
    },
    onReset: (t) => {
      acc = t
      setStatus('')
      if (!frame) frame = requestAnimationFrame(paint)
    },
    onTool: (tool) => setStatus(tool ? 'Working: ' + tool : 'Working'),
    onReply: (m) => {
      // A command's answer: each reply is its own message, shown above the
      // working bubble until the command finishes.
      if (!live()) return
      state.messages.push(m)
      reply.before(messageEl(m))
      updateReplyButtons()
      scrollDown(true)
    },
    onDropped: () => {
      // The command deleted the message (it held a key): take it off the page too.
      if (live()) dropUser()
    },
    onDone: (d) => {
      if (d.command) {
        // /model or /effort changed this conversation: show it in the pickers.
        if ((d.model !== undefined || d.effort !== undefined) && state.current) {
          if (d.model !== undefined) state.current.model = d.model
          if (d.effort !== undefined) state.current.effort = d.effort
          renderPickers()
        }
        // /project may have changed the list.
        loadProjects()
        finishWith(null)
        // /project delete from inside the project: this chat went with it.
        if (d.gone) setCurrent(null, [])
      }
      else if (d.cancelled) finishWith({ id: 0, role: 'assistant', content: acc ? stripMarkers(acc) + '\n\n*Stopped.*' : '*Stopped.*', files: [], buttons: [] })
      else finishWith(d.message)
    },
    onPaused: (t) => finishWith({ id: 0, role: 'assistant', content: t, files: [], buttons: [] }, 'paused'),
    onError: (t) => finishWith({ id: 0, role: 'assistant', content: t || 'Something went wrong with that reply.', files: [], buttons: [] }, 'error'),
  }
  return { handlers, live, setStatus, finishWith, dropUser }
}

const TURN_EVENTS = ['onUser', 'onQueued', 'onDelta', 'onReset', 'onTool', 'onReply', 'onDropped', 'onDone', 'onPaused', 'onError']

/** Stream handlers that build the view on the first event, for a send that may be answered straight away. */
function lazyHandlers(make) {
  let view = null
  const out = {}
  for (const name of TURN_EVENTS) out[name] = (...a) => (view || (view = make())).handlers[name](...a)
  return out
}

/** Send once more if the request never reached the box. The clientId keeps it to one copy. */
async function sendOnce(convId, text, handlers, body) {
  try {
    return await api.streamChat(convId, text, handlers, body)
  } catch (err) {
    if (!(err instanceof TypeError)) throw err
    await new Promise((r) => setTimeout(r, 1500))
    return api.streamChat(convId, text, handlers, body)
  }
}

// Chats with a reply in progress as this page sees it, the follow each has
// open, and chats a command changed mid-reply (reloaded when the reply ends).
const followers = new Map()
const dirty = new Set()

async function send(text, extra = {}) {
  text = (text || '').trim()
  const tray = extra.tray || []
  if (!text && !tray.length) return
  note($('composer-note'), '')
  let conv
  try {
    conv = await ensureConversation()
  } catch (err) {
    note($('composer-note'), friendly(err, 'Could not start a chat.'))
    return
  }
  const convId = conv.id
  const body = { clientId: newClientId() }
  if (tray.length) {
    body.attachments = tray.filter((a) => a.kind !== 'paste').map((a) => a.path)
    body.pastes = tray.filter((a) => a.kind === 'paste').map((a) => a.text)
  }
  // Mid-reply, a message waits its turn, unless it acts on the reply itself.
  const midReply = state.busy.has(convId) || state.queue.length > 0
  if (midReply && !runsNow(text)) return enqueue(convId, text, tray, body)

  const view = turnView(convId, localMessage(text, tray))
  if (!midReply) {
    state.busy.add(convId)
    updateRunning()
  }
  let finished = true
  try {
    finished = await sendOnce(convId, text, {
      ...view.handlers,
      onStart: (item) => state.replying.set(convId, item),
      // The box had messages waiting (a restart left them): this one joined them.
      onItem: (item) => {
        view.dropUser()
        view.finishWith(null)
        if (isHere(convId) && item.state === 'queued') {
          state.queue.push(item)
          renderQueue()
        }
        follow(convId)
      },
    }, body)
    if (!finished && view.live()) view.setStatus('Connection lost. The reply will appear when it is ready.')
  } catch (err) {
    view.finishWith(null)
    if (err.status === 409 && err.code === 'buttons_used') {
      // That card was already answered (another tab, or a stale page).
      view.dropUser()
      note($('composer-note'), 'That choice was already made.')
    } else if (isHere(convId)) {
      if (tray.length) {
        // Nothing was sent: put the message and its attachments back.
        view.dropUser()
        if (!$('input').value.trim()) $('input').value = text
        state.attachments = [...tray, ...state.attachments]
        renderTray()
      }
      note($('composer-note'), err.code === 'attachment_missing' ? 'An attachment is no longer on the box. Remove it and attach it again.'
        : err.code === 'attachments_with_command' ? 'Commands and button answers cannot carry attachments. Send the attachment on its own.'
        : friendly(err, 'Could not send that message.'))
    }
  }
  // A command run mid-reply leaves the reply to its own stream.
  if (midReply) dirty.add(convId)
  else afterStream(convId, finished)
  refreshConversations()
}

/** Send a message that waits its turn: shown at once as queued, named by the box when it answers. */
async function enqueue(convId, text, tray, body) {
  const item = {
    id: 0,
    clientId: body.clientId,
    text,
    files: tray.map((a) => (a.kind === 'paste' ? { name: 'pasted-text.txt', kind: 'document', pasted: true } : { name: a.name, kind: a.kind })),
    state: 'sending',
  }
  state.queue.push(item)
  renderQueue()
  scrollDown(true)
  let ran = false
  let finished = true
  try {
    // If the reply ended a moment ago, the box answers this one straight away.
    const lazy = lazyHandlers(() => {
      ran = true
      dropQueued(convId, (x) => x === item)
      return turnView(convId, localMessage(text, tray))
    })
    finished = await sendOnce(convId, text, {
      ...lazy,
      onStart: (it) => state.replying.set(convId, it),
      onItem: (saved) => {
        Object.assign(item, saved)
        if (saved.state !== 'queued') dropQueued(convId, (x) => x === item)
        else if (isHere(convId)) renderQueue()
        // Nothing on this page is following the chat (a queue a restart left): follow it now.
        if (!state.busy.has(convId) || saved.state !== 'queued') follow(convId)
      },
    }, body)
  } catch (err) {
    dropQueued(convId, (x) => x === item)
    if (isHere(convId)) {
      if (!$('input').value.trim()) $('input').value = text
      if (tray.length) {
        state.attachments = [...tray, ...state.attachments]
        renderTray()
      }
      note($('composer-note'), err.code === 'buttons_used' ? 'That choice was already made.' : friendly(err, 'Could not send that message.'))
    }
    return
  }
  // Answered at once: a command that runs mid-reply, or the reply had just
  // ended. Only in the second case does this stream own the chat's state.
  if (ran && state.busy.has(convId)) dirty.add(convId)
  else if (ran) afterStream(convId, finished)
}

/** A reply this page sent has ended, or its connection dropped: follow whatever comes next. */
function afterStream(convId, finished) {
  // A message this page is still sending is not waiting yet: its own answer says what became of it.
  if (!finished || (isHere(convId) && state.queue.some((q) => q.state !== 'sending'))) {
    follow(convId)
    return
  }
  if (!followers.has(convId)) state.busy.delete(convId)
  if (dirty.delete(convId)) reloadIf(convId)
  updateRunning()
  refreshConversations()
}

// Replies that end while this page is not looking (another chat open, or a
// reply from another tab) show up as dots: poll the list while visible.
setInterval(() => {
  if (document.visibilityState === 'visible' && state.me) refreshConversations()
}, 20000)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.me) refreshConversations()
})

/** Show the box's own record of the chat: ids, buttons, and what another tab sent. */
async function reloadIf(convId) {
  if (!isHere(convId)) return
  try {
    const r = await api.get('/api/web/conversations/' + encodeURIComponent(convId) + '/messages')
    if (!isHere(convId)) return
    // Keep what this page is still sending: the box has not seen it yet.
    const sending = state.queue.filter((q) => q.state === 'sending')
    setCurrent(r.conversation, r.messages || [], [...(r.queue || []), ...sending])
  } catch {
    // keep what is shown
  }
}

/**
 * Follow a chat on the box: the reply in progress (what it has said so far,
 * then live), then each waiting message as it starts, until nothing is left.
 * Used after a reload, after a dropped connection, and when a reply ends with
 * messages still waiting.
 */
async function follow(convId, tries = 0) {
  const prev = followers.get(convId)
  if (prev) prev.abort()
  const ac = new AbortController()
  followers.set(convId, ac)
  state.busy.add(convId)
  updateRunning()

  let view = null
  // Any event means the connection works: retries count drops in a row.
  let heard = false
  const toView = {}
  for (const name of TURN_EVENTS) toView[name] = (...a) => {
    heard = true
    if (view) view.handlers[name](...a)
  }
  let ended = false
  try {
    ended = await api.follow(convId, {
      ...toView,
      onStart: (item) => {
        heard = true
        state.replying.set(convId, item)
        if (view) view.finishWith(null)
        dropQueued(convId, (q) => q.id === item.id || (item.clientId && q.clientId === item.clientId))
        view = isHere(convId) ? turnView(convId, null) : null
      },
      onDone: (d) => {
        if (view) view.handlers.onDone(d)
        view = null
      },
      onPaused: (t) => {
        if (view) view.handlers.onPaused(t)
        view = null
      },
      onError: (t) => {
        if (view) view.handlers.onError(t)
        view = null
      },
    }, ac.signal)
  } catch (err) {
    // Signed out, or the chat is gone: nothing more to follow.
    ended = err.status === 401 || err.status === 404
  }
  // A cut-off reply is shown again, from the start, by the next follow.
  if (view) view.finishWith(null)
  if (followers.get(convId) !== ac) return
  if (!ended && tries < 60) {
    if (isHere(convId) && !$('messages').querySelector('.msg.streaming')) {
      note($('composer-note'), 'Connection lost. Reconnecting...')
    }
    setTimeout(() => {
      if (followers.get(convId) === ac) follow(convId, heard ? 1 : tries + 1)
    }, 2500)
    return
  }
  followers.delete(convId)
  state.busy.delete(convId)
  state.replying.delete(convId)
  dirty.delete(convId)
  if (tries) note($('composer-note'), '')
  await reloadIf(convId)
  updateRunning()
  refreshConversations()
}

$('stop').addEventListener('click', async () => {
  // Stops the reply in progress only. Waiting messages stay and run next.
  // It names the message that reply answers: if that one has just finished
  // and the next has started, the box stops nothing and the page catches up.
  const id = state.current && state.busy.has(state.current.id) ? state.current.id : null
  if (!id) return
  const cur = state.replying.get(id)
  $('stop').disabled = true
  try {
    const r = await api.post('/api/web/conversations/' + encodeURIComponent(id) + '/cancel', cur ? { itemId: cur.id, clientId: cur.clientId } : {})
    if (r && r.stopped === false && r.reason === 'finished' && isHere(id)) {
      note($('composer-note'), 'That reply had already finished. Press Stop again to stop the one now running.')
      follow(id)
    }
  } catch (err) {
    note($('composer-note'), friendly(err, 'Could not stop it.'))
  } finally {
    $('stop').disabled = false
  }
})

$('composer').addEventListener('submit', (e) => {
  e.preventDefault()
  // Send while dictating stops it and leaves the words in the box to review.
  // It does not send: the owner reads what was heard first.
  if (dictate.phase) {
    if (dictate.phase === 'listening') finishDictation()
    return
  }
  const input = $('input')
  const text = input.value
  if (!text.trim() && !state.attachments.length) return
  if (state.attachments.some((a) => a.status === 'uploading')) {
    note($('composer-note'), 'Still uploading. It will be ready in a moment.')
    return
  }
  if (state.attachments.some((a) => a.status === 'failed')) {
    note($('composer-note'), 'Remove the attachment that did not upload, then send.')
    return
  }
  const tray = state.attachments
  state.attachments = []
  renderTray()
  input.value = ''
  recall.reset()
  send(text, { tray })
})

// ---------- dictation (card #252) ----------
//
// The microphone next to Send. The box transcribes when it can (the words
// arrive when recording stops); otherwise the browser listens and the words
// show as they are heard. Either way they land in the box at the cursor, for
// the owner to read and send. A reply in progress does not stop it.

const dictate = { mode: '', phase: '', session: null, base: null }

function setupDictation() {
  dictate.mode = dictationMode(state.me)
  show($('mic'), !!dictate.mode)
}

function paintDictation(ms) {
  const mic = $('mic')
  const status = $('dictate-status')
  const listening = dictate.phase === 'listening'
  mic.classList.toggle('recording', listening)
  mic.classList.toggle('working', dictate.phase === 'starting' || dictate.phase === 'transcribing')
  mic.setAttribute('aria-pressed', String(listening))
  const label = listening ? 'Stop dictation' : dictate.phase === 'transcribing' ? 'Turning speech into text' : 'Dictate a message'
  mic.setAttribute('aria-label', label)
  mic.title = label
  status.classList.toggle('recording', listening)
  if (listening) status.textContent = formatElapsed(ms || 0)
  else if (dictate.phase === 'transcribing') status.textContent = 'Transcribing...'
  else status.textContent = ''
  show(status, !!status.textContent)
  $('input').readOnly = !!dictate.phase
  // One microphone user at a time: a voice call has it.
  const inCall = Boolean(vc.call)
  mic.disabled = inCall && !dictate.phase
  if (inCall && !dictate.phase) {
    mic.setAttribute('aria-label', 'Dictation is off during a voice chat')
    mic.title = 'Dictation is off during a voice chat'
  }
}

/** Show `words` where dictation started, keeping what was already typed. */
function placeWords(words) {
  const r = insertAtCursor(dictate.base.value, dictate.base.pos, words)
  $('input').value = r.value
  return r
}

async function beginDictation() {
  if (vc.call) return
  const input = $('input')
  // The cursor, or the end of a selection: what is typed is never replaced.
  // A textarea keeps its cursor after the microphone takes the focus.
  const pos = typeof input.selectionEnd === 'number' ? input.selectionEnd : input.value.length
  dictate.base = { value: input.value, pos }
  note($('composer-note'), '')
  dictate.phase = 'starting'
  paintDictation()
  const session = createDictation(dictate.mode, {
    transcribe: (blob) => api.transcribe(blob),
    heard: (words) => {
      if (dictate.session === session && dictate.phase === 'listening') placeWords(words)
    },
    tick: (ms) => {
      if (dictate.session === session && dictate.phase === 'listening') paintDictation(ms)
    },
    ended: (why) => {
      if (dictate.session !== session || dictate.phase !== 'listening') return
      finishDictation(why === 'limit' ? 'Stopped at two minutes. Check the text, then tap the microphone to add more.' : '')
    },
  })
  dictate.session = session
  try {
    await session.start()
  } catch (err) {
    session.cancel()
    endDictation()
    note($('composer-note'), micProblem(err, { app: api.isAppMode() }))
    return
  }
  if (dictate.session !== session) return
  dictate.phase = 'listening'
  paintDictation(0)
}

async function finishDictation(message = '') {
  const session = dictate.session
  if (!session || dictate.phase !== 'listening') return
  dictate.phase = 'transcribing'
  paintDictation()
  let words = ''
  let problem = ''
  try {
    words = await session.stop()
  } catch (err) {
    problem = micProblem(err, { app: api.isAppMode() })
    // The box said it cannot transcribe after all: use the browser next time, if it can.
    if (err && err.status === 503) {
      dictate.mode = dictationMode({ transcribe: false })
      show($('mic'), !!dictate.mode)
    }
  }
  if (dictate.session !== session) return
  const r = placeWords(words)
  endDictation()
  const input = $('input')
  input.focus()
  input.setSelectionRange(r.caret, r.caret)
  note($('composer-note'), problem || message || (words.trim() ? '' : 'Did not catch any words. Try again a little closer to the microphone.'))
}

function endDictation() {
  dictate.session = null
  dictate.phase = ''
  paintDictation()
}

$('mic').addEventListener('click', () => {
  if (!dictate.phase) beginDictation()
  else if (dictate.phase === 'listening') finishDictation()
})

// ---------- voice chat (card #248) ----------
//
// The waveform beside the microphone starts a live two-way voice call in this
// chat: you talk, the assistant talks back, and it can look things up while
// you talk. The call is billed by the second, so the bar shows a running
// clock and End, and leaving the chat or the page ends it. When it ends, the
// box adds what was said to this chat. Typing and the queue keep working
// during a call; dictation is off (the call has the microphone).

const vc = { block: '', call: null, convId: '', startedAt: 0, timer: 0, live: null, lines: null, cur: null, leftover: null, leftoverConv: '', voice: '', restart: false }
// Same key as the voice page (voice-live.html), so a pick on either carries over.
const VOICE_KEY = 'havn_live_voice'

function setupVoiceCall() {
  // The box says whether it can (an OpenAI key, not a managed-AI box). If it
  // cannot, the button stays hidden. A browser that cannot keeps the button,
  // and says why when it is tapped.
  show($('call'), Boolean(state.me && state.me.voiceChat))
  vc.block = voiceCallSupport(window)
  fillVoices()
  paintCall()
}

/** The voice dropdown in the call bar (card #257): the box's list, last pick remembered. */
function fillVoices() {
  const sel = $('call-voice')
  const voices = (state.me && state.me.voices) || []
  const def = (state.me && state.me.defaultVoice) || voices[0] || ''
  let saved = ''
  try { saved = localStorage.getItem(VOICE_KEY) || '' } catch {}
  vc.voice = voices.includes(saved) ? saved : def
  sel.replaceChildren(...voices.map((v) => h('option', { value: v, text: v })))
  sel.value = vc.voice
  sel.hidden = voices.length === 0
}

function paintCall() {
  const btn = $('call')
  const phase = vc.call ? vc.call.phase : ''
  const on = phase === 'live'
  const busy = phase === 'connecting' || phase === 'ending'
  btn.classList.toggle('live', on)
  btn.classList.toggle('working', busy)
  btn.classList.toggle('unavailable', !phase && Boolean(vc.block))
  btn.setAttribute('aria-pressed', String(Boolean(phase)))
  // Inside the app the screen stays on while a call connects and runs, and
  // sleeps again as soon as it is over, however it ended (ADO #214). Not while
  // ending: the microphone is already let go, and the hang-up can wait a minute
  // on a half-open network.
  api.keepAwake(phase === 'connecting' || phase === 'live')
  const label = on ? 'End the voice chat' : phase === 'connecting' ? 'Connecting the voice chat. Tap to cancel' : phase === 'ending' ? 'Ending the voice chat' : 'Start a voice chat'
  btn.setAttribute('aria-label', label)
  btn.title = label
  const bar = $('call-bar')
  show(bar, Boolean(phase))
  bar.classList.toggle('connecting', phase === 'connecting')
  $('call-state').textContent =
    phase === 'connecting' ? 'Connecting...' : phase === 'ending' ? 'Ending the call...' : vc.call && vc.call.pending > 0 ? 'Voice chat · working on it' : 'Voice chat'
  $('call-clock').textContent = on ? formatElapsed(Date.now() - vc.startedAt) : ''
  $('call-mute').disabled = !on
  $('call-voice').disabled = phase === 'ending'
  $('call-end').disabled = phase === 'ending'
  const muted = Boolean(vc.call && vc.call.muted)
  $('call-mute').setAttribute('aria-pressed', String(muted))
  $('call-mute').textContent = muted ? 'Muted' : 'Mute'
  paintDictation()
}

/** The live captions, shown in the chat while the call is on. */
function captionLine(who, delta, startMs, endMs) {
  if (!vc.lines) return
  const c = vc.cur
  if (!c || c.who !== who || startMs - c.lastEnd > 1500) {
    const empty = vc.lines.querySelector('.empty-line')
    if (empty) empty.remove()
    const text = h('span')
    vc.lines.append(h('p', {}, h('span', { class: 'who', text: who === 'user' ? 'You' : state.me.assistantName || 'Assistant' }), text))
    vc.cur = { who, text, lastEnd: endMs }
  }
  vc.cur.text.textContent += delta
  vc.cur.lastEnd = endMs
  scrollDown()
}

async function startCall() {
  if (vc.call) return
  if (vc.block) return note($('composer-note'), callProblem(vc.block))
  if (dictate.phase) return note($('composer-note'), 'Finish dictating first, then start the voice chat.')
  note($('composer-note'), '')
  let conv
  try {
    conv = await ensureConversation()
  } catch (err) {
    return note($('composer-note'), friendly(err, 'Could not start a chat for the call.'))
  }
  const convId = conv.id
  vc.convId = convId
  vc.lines = h('div', {}, h('p', { class: 'empty-line', text: 'Say hello. What you both say shows here, and stays in this chat when the call ends.' }))
  vc.live = h('div', { class: 'call-live', 'aria-live': 'off' }, h('p', { class: 'call-live-head', text: 'Voice call' }), vc.lines)
  vc.cur = null
  place(vc.live)
  scrollDown(true)
  const call = createVoiceCall(
    {
      getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
      RTCPeerConnection: window.RTCPeerConnection,
      MediaStream: window.MediaStream,
      audio: $('call-audio'),
      startSession: (sdp) => api.startVoiceCall(convId, sdp, vc.voice),
      endSession: (id, opts) => api.endVoiceCall(id, opts),
      callStatus: (id) => api.voiceCallStatus(id),
    },
    {
      live: () => {
        if (vc.call !== call) return
        vc.startedAt = Date.now()
        clearInterval(vc.timer)
        vc.timer = setInterval(paintCall, 1000)
        paintCall()
      },
      caption: (who, delta, a, b) => {
        if (vc.call === call) captionLine(who, delta, a, b)
      },
      working: () => {
        if (vc.call === call) paintCall()
      },
      ended: (why, result) => callEnded(call, convId, why, result),
      caughtUp: (result) => callCaughtUp(convId, result),
    }
  )
  vc.call = call
  // start() sets the phase to connecting before its first await, so paint
  // after calling it: painting first left Connecting... (and Tap to cancel)
  // unshown until the call was live.
  const starting = call.start()
  paintCall()
  try {
    await starting
  } catch (err) {
    if (vc.call !== call) return
    clearCall()
    if (!(err && err.stopped)) note($('composer-note'), callProblem(err, { app: api.isAppMode() }))
    else if (vc.restart) restartCall()
    return
  }
  paintCall()
}

function clearCall() {
  clearInterval(vc.timer)
  if (vc.live) vc.live.remove()
  vc.call = null
  vc.live = null
  vc.lines = null
  vc.cur = null
  paintCall()
}

function callEnded(call, convId, why, result) {
  if (vc.call !== call) return
  const filed = result && result.added > 0
  // Not filed yet (or this page is offline): keep the captions on screen
  // until the call catches up with the box.
  const waiting = !(result && result.finished)
  if (waiting && vc.live) {
    if (vc.leftover) vc.leftover.remove()
    vc.leftover = vc.live
    vc.leftoverConv = convId
    vc.live = null
  }
  clearCall()
  if (vc.restart) {
    // A voice change mid-call: the old call is over, start one in the new voice.
    if (!waiting) {
      reloadIf(convId)
      refreshConversations()
    }
    return restartCall()
  }
  if (why === 'lost') note($('composer-note'), filed ? 'The call dropped. What was said is in the chat.' : 'The call dropped. What was said will show here once your assistant is reachable again.')
  else if (why === 'closed') note($('composer-note'), 'The call ended.')
  if (waiting) return
  reloadIf(convId)
  refreshConversations()
}

/** The box filed the transcript after all (result), or this page gave up asking (null). */
function callCaughtUp(convId, result) {
  if (vc.leftover && result) {
    vc.leftover.remove()
    vc.leftover = null
  }
  if (result) {
    if (result.added > 0 && isHere(convId)) note($('composer-note'), 'What was said in the call is in the chat.')
  } else if (isHere(convId)) {
    note($('composer-note'), 'Could not get what was said in the call. Reload to see it.')
  }
  reloadIf(convId)
  refreshConversations()
}

function restartCall() {
  vc.restart = false
  note($('composer-note'), '')
  startCall()
}

/** End pressed, or the page moved to another chat. */
function endCall() {
  const call = vc.call
  if (!call) return
  call.stop()
  paintCall()
}

/** The page is closing: tell the box, without waiting for an answer. */
function leaveCall() {
  const call = vc.call
  vc.restart = false
  if (!call) return
  call.leave()
  clearCall()
}

$('call').addEventListener('click', () => {
  if (vc.call) endCall()
  else startCall()
})
$('call-end').addEventListener('click', endCall)
$('call-voice').addEventListener('change', () => {
  vc.voice = $('call-voice').value
  try { localStorage.setItem(VOICE_KEY, vc.voice) } catch {}
  // A live call keeps its voice for good, so a change reconnects: hang up and call again.
  if (vc.call && (vc.call.phase === 'live' || vc.call.phase === 'connecting')) {
    vc.restart = true
    note($('composer-note'), 'Switching voice. The call reconnects in a moment.')
    endCall()
  }
})
$('call-mute').addEventListener('click', () => {
  if (!vc.call) return
  vc.call.mute(!vc.call.muted)
  paintCall()
})
window.addEventListener('pagehide', leaveCall)
window.addEventListener('pagehide', () => api.keepAwake(false))

// ---------- command suggestions ----------

// The same command list Telegram shows in its menu, fetched once.
let commands = null
const menu = { items: [], index: -1 }

async function loadCommands() {
  if (commands) return commands
  try {
    commands = (await api.get('/api/web/commands')).commands || []
  } catch {
    commands = null
    return []
  }
  return commands
}

function closeMenu() {
  menu.items = []
  menu.index = -1
  $('cmd-menu').replaceChildren()
  show($('cmd-menu'), false)
  $('input').removeAttribute('aria-activedescendant')
}

function pickCommand(c) {
  const input = $('input')
  input.value = '/' + c.command + ' '
  closeMenu()
  input.focus()
}

function paintMenu() {
  const list = $('cmd-menu')
  list.replaceChildren(
    ...menu.items.map((c, i) => {
      const li = h(
        'li',
        { id: 'cmd-' + c.command, class: 'cmd-item', role: 'option', 'aria-selected': i === menu.index ? 'true' : 'false' },
        h('span', { class: 'cmd-name', text: '/' + c.command }),
        h('span', { class: 'cmd-desc', text: c.description })
      )
      // mousedown, not click: keep the focus in the textarea.
      li.addEventListener('mousedown', (e) => {
        e.preventDefault()
        pickCommand(c)
      })
      return li
    })
  )
  show(list, menu.items.length > 0)
  const active = menu.items[menu.index]
  if (active) {
    $('input').setAttribute('aria-activedescendant', 'cmd-' + active.command)
    $('cmd-' + active.command).scrollIntoView({ block: 'nearest' })
  } else {
    $('input').removeAttribute('aria-activedescendant')
  }
}

$('input').addEventListener('input', () => recall.edited($('input').value))

$('input').addEventListener('input', async () => {
  // Only while the message is a bare command word, as in Telegram's menu.
  const m = $('input').value.match(/^\/(\S*)$/)
  if (!m) return closeMenu()
  const all = await loadCommands()
  const now = $('input').value.match(/^\/(\S*)$/)
  if (!now) return closeMenu()
  const prefix = now[1].toLowerCase()
  menu.items = all.filter((c) => c.command.startsWith(prefix))
  menu.index = -1
  paintMenu()
})
$('input').addEventListener('blur', () => closeMenu())

$('input').addEventListener('keydown', (e) => {
  if (menu.items.length && !e.isComposing) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const n = menu.items.length
      menu.index = e.key === 'ArrowDown' ? (menu.index + 1) % n : (menu.index - 1 + n) % n
      paintMenu()
      return
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && menu.index >= 0)) {
      e.preventDefault()
      pickCommand(menu.items[Math.max(0, menu.index)])
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      closeMenu()
      return
    }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    closeMenu()
    e.preventDefault()
    $('composer').requestSubmit()
    return
  }
  // Up and Down recall what was sent in this chat (card #309). They only act
  // on an empty box or the first/last line, so the cursor still moves in text.
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.isComposing && e.keyCode !== 229 && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    const box = $('input')
    const history = historyFrom(state.messages, state.queue)
    const next = e.key === 'ArrowUp'
      ? recall.up(box.value, box.selectionStart, box.selectionEnd, history)
      : recall.down(box.value, box.selectionStart, box.selectionEnd, history)
    if (next === null) return
    e.preventDefault()
    box.value = next
    box.setSelectionRange(next.length, next.length)
  }
})

// ---------- attachments (card #249) ----------
//
// Pasting, dropping and the paperclip all put things in the tray above the
// box. A file uploads straight away (so Send is quick) and goes with the next
// message; long pasted text stays here and is sent with it as text.

const MAX_FILE_BYTES = 25 * 1024 * 1024
const MAX_TRAY = 10
const MAX_PASTES = 5
const PASTE_CHIP_CHARS = 4000
const MAX_PASTE_CHARS = 200000
const MAX_TEXT = 100000
// Big screenshots are scaled down before upload: the AI reads images up to
// about this size anyway, and one over 5 MB cannot be shown to it at all.
const MAX_IMAGE_SIDE = 2048
const MAX_IMAGE_BYTES = 4.5 * 1024 * 1024
const SCALABLE = new Set(['image/png', 'image/jpeg', 'image/webp'])
const PHOTO_TYPES = /^image\/(png|jpeg|gif|webp)$/

let nextAttachment = 1

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
}

/** A clipboard image arrives as "image.png"; give it a name worth keeping. */
function nameFor(file, i) {
  const generic = !file.name || /^image\.\w+$/i.test(file.name)
  if (!generic) return file.name
  const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')
  return 'pasted-image-' + stamp() + (i ? '-' + i : '') + '.' + ext
}

async function scaleDown(file, name) {
  if (!SCALABLE.has(file.type) || typeof createImageBitmap !== 'function') return file
  let bitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return file
  }
  const side = Math.max(bitmap.width, bitmap.height)
  if (side <= MAX_IMAGE_SIDE && file.size <= MAX_IMAGE_BYTES) {
    bitmap.close()
    return file
  }
  const k = Math.min(1, MAX_IMAGE_SIDE / side)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * k)
  canvas.height = Math.round(bitmap.height * k)
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const encode = (type, q) => new Promise((resolve) => canvas.toBlob(resolve, type, q))
  // Screenshots stay PNG (sharp text) unless that is still too big.
  let type = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
  let blob = await encode(type, 0.9)
  if (blob && blob.size > MAX_IMAGE_BYTES && type === 'image/png') {
    type = 'image/jpeg'
    blob = await encode(type, 0.88)
  }
  if (!blob || blob.size >= file.size) return file
  const renamed = type === 'image/jpeg' ? name.replace(/\.(png|webp)$/i, '.jpg') : name
  return new File([blob], renamed, { type })
}

function trayCount() {
  return state.attachments.length
}

async function addFiles(list) {
  const files = [...list]
  if (!files.length) return
  const problems = []
  let i = 0
  for (const raw of files) {
    if (trayCount() >= MAX_TRAY) {
      problems.push('Up to ' + MAX_TRAY + ' attachments per message')
      break
    }
    const name = nameFor(raw, i++)
    const photo = PHOTO_TYPES.test(raw.type)
    const item = { id: nextAttachment++, kind: photo ? 'photo' : 'document', name, status: 'uploading', path: '', url: '' }
    if (photo) item.url = URL.createObjectURL(raw)
    state.attachments.push(item)
    renderTray()
    upload(item, raw, name, photo)
  }
  if (problems.length) note($('composer-note'), problems.join('. ') + '.')
  $('input').focus()
}

async function upload(item, raw, name, photo) {
  try {
    const file = photo ? await scaleDown(raw, name) : raw.name === name ? raw : new File([raw], name, { type: raw.type })
    if (file.size > MAX_FILE_BYTES) throw Object.assign(new Error('too big'), { status: 413 })
    item.name = file.name
    item.path = await api.upload(file)
    if (!item.path) throw new Error('no path')
    item.status = 'ready'
  } catch (err) {
    if (err.status === 401) return
    item.status = 'failed'
    item.error = err.status === 413 ? 'over 25 MB' : 'did not upload'
  }
  if (state.attachments.includes(item)) renderTray()
  if (state.treeLoaded && state.source === 'local') loadTree()
}

function addPaste(text) {
  if (text.length > MAX_PASTE_CHARS) {
    note($('composer-note'), 'That paste is ' + text.length.toLocaleString() + ' characters, over the ' + MAX_PASTE_CHARS.toLocaleString() + ' limit. Nothing was added. Attach it as a file instead.')
    return
  }
  if (state.attachments.filter((a) => a.kind === 'paste').length >= MAX_PASTES || trayCount() >= MAX_TRAY) {
    note($('composer-note'), 'That is as much pasted text as one message can carry. Send this one first.')
    return
  }
  state.attachments.push({ id: nextAttachment++, kind: 'paste', name: 'Pasted text', status: 'ready', text })
  renderTray()
  $('input').focus()
}

function removeAttachment(item) {
  state.attachments = state.attachments.filter((a) => a !== item)
  if (item.url) URL.revokeObjectURL(item.url)
  renderTray()
  $('input').focus()
}

function renderTray() {
  const tray = $('tray')
  tray.replaceChildren()
  for (const a of state.attachments) {
    const remove = h('button', { type: 'button', class: 'tray-remove', 'aria-label': 'Remove ' + a.name, title: 'Remove', text: '×', click: () => removeAttachment(a) })
    let body
    if (a.kind === 'paste') {
      body = h('details', { class: 'paste-chip' }, h('summary', { text: pasteLabel(a.text) }), h('pre', { class: 'paste-body', text: a.text }))
    } else if (a.kind === 'photo') {
      body = h('img', { class: 'tray-thumb', src: a.url, alt: a.name, title: a.name })
    } else {
      body = h('span', { class: 'file-chip', icon: 'clip' }, h('span', { text: a.name }))
    }
    const status = a.status === 'uploading' ? h('span', { class: 'tray-status', text: 'Uploading' })
      : a.status === 'failed' ? h('span', { class: 'tray-status failed', text: a.name + ' ' + a.error })
      : null
    tray.append(h('li', { class: 'tray-item ' + a.kind + (a.status !== 'ready' ? ' ' + a.status : '') }, body, status, remove))
  }
  show(tray, state.attachments.length > 0)
}

$('attach').addEventListener('click', () => $('attach-input').click())
$('attach-input').addEventListener('change', () => {
  const files = [...$('attach-input').files]
  $('attach-input').value = ''
  addFiles(files)
})

$('input').addEventListener('paste', (e) => {
  const dt = e.clipboardData
  if (!dt) return
  const text = dt.getData('text/plain')
  // Cells copied from a spreadsheet or a document come with a picture of
  // themselves as well as the text: the text is what the owner meant.
  const files = text ? [] : [...dt.files]
  if (files.length) {
    e.preventDefault()
    addFiles(files)
    return
  }
  if (!text) return
  const input = $('input')
  const room = MAX_TEXT - (input.value.length - (input.selectionEnd - input.selectionStart))
  if (text.length > PASTE_CHIP_CHARS || text.length > room) {
    e.preventDefault()
    addPaste(text)
  }
})

// Drop anywhere on the chat: messages or the box.
const dropZone = document.querySelector('.centre')
let dragDepth = 0
const carriesFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files')
dropZone.addEventListener('dragenter', (e) => {
  if (!carriesFiles(e)) return
  e.preventDefault()
  dragDepth++
  dropZone.classList.add('dropping')
})
dropZone.addEventListener('dragover', (e) => {
  if (!carriesFiles(e)) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'copy'
})
dropZone.addEventListener('dragleave', (e) => {
  if (!carriesFiles(e)) return
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) dropZone.classList.remove('dropping')
})
dropZone.addEventListener('drop', (e) => {
  if (!carriesFiles(e)) return
  e.preventDefault()
  dragDepth = 0
  dropZone.classList.remove('dropping')
  addFiles(e.dataTransfer.files)
})

// ---------- goals ----------

async function loadGoals() {
  try {
    state.goals = await api.get('/api/web/goals')
  } catch (err) {
    if (err.status === 401) return
    note($('goal-note'), 'Could not load goals.')
  }
  renderGoals()
}

async function goalAction(body) {
  note($('goal-note'), '')
  try {
    state.goals = await api.post('/api/web/goals', { ...body, version: state.goals.version })
    renderGoals()
    return true
  } catch (err) {
    if (err.status === 409 && err.body && Array.isArray(err.body.goals)) {
      state.goals = { goals: err.body.goals, version: err.body.version }
      renderGoals()
      note($('goal-note'), 'Your goals changed somewhere else. Here is the latest. Try again.')
    } else {
      note($('goal-note'), friendly(err, 'Could not save that goal.'))
    }
    return false
  }
}

function goalEl(g) {
  const li = h('li', { class: 'goal' + (g.done ? ' done' : '') })
  const box = h('input', { type: 'checkbox', 'aria-label': (g.done ? 'Mark not done: ' : 'Mark done: ') + g.text })
  box.checked = g.done
  box.addEventListener('change', () => goalAction({ action: 'done', index: g.index, done: box.checked }))
  const text = h('button', { type: 'button', class: 'goal-text', text: g.text, title: 'Edit', click: () => editGoal(li, g) })
  const actions = h(
    'span',
    { class: 'goal-actions' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Edit goal', icon: 'edit', click: () => editGoal(li, g) }),
    h('button', {
      type: 'button',
      class: 'icon-btn chat-delete',
      'aria-label': 'Delete goal',
      icon: 'trash',
      click: () => {
        if (window.confirm('Delete this goal?\n\n' + g.text)) goalAction({ action: 'delete', index: g.index })
      },
    })
  )
  li.append(box, text, actions)
  return li
}

function editGoal(li, g) {
  const input = h('input', { type: 'text', class: 'goal-edit', maxlength: '300', 'aria-label': 'Edit goal' })
  input.value = g.text
  let settled = false
  const finish = async (save) => {
    if (settled) return
    settled = true
    const text = input.value.trim()
    if (save && text && text !== g.text) await goalAction({ action: 'update', index: g.index, text })
    else renderGoals()
  }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      finish(true)
    } else if (e.key === 'Escape') finish(false)
  })
  input.addEventListener('blur', () => finish(true))
  li.replaceChildren(input)
  input.focus()
  input.select()
}

function renderGoals() {
  const list = $('goals')
  list.replaceChildren()
  const goals = state.goals.goals || []
  const open = goals.filter((g) => !g.done)
  const done = goals.filter((g) => g.done)
  if (!goals.length) list.append(h('li', { class: 'goal-empty', text: 'No goals yet. Add the few things that matter most right now.' }))
  for (const g of open) list.append(goalEl(g))
  if (done.length) {
    list.append(h('li', { class: 'goal-divider', text: 'Done' }))
    for (const g of done) list.append(goalEl(g))
  }
}

$('goal-add').addEventListener('submit', async (e) => {
  e.preventDefault()
  const input = $('goal-input')
  const text = input.value.trim()
  if (!text) return
  if (await goalAction({ action: 'add', text })) input.value = ''
})

// ---------- file tree and preview ----------

// The panel shows one source at a time: Havn files, or a Google Drive account
// (read only, card #284). Both go through one tree. A tree source has
// load(folder, page) -> { entries, nextPage }, folderOf(e), dirAttrs(e) and
// fileAttrs(e) (what marks a row), entry(e) (its preview entry) and
// problem(err, fallback) (the words for a listing that failed).
const LOCAL_ONLY = { sources: [{ id: 'local', name: 'Havn files' }], canConnectDrive: false, connect: null }
const CONNECT_TEXT = 'See your Google Drive files here, read only. Havn asks Google for permission to view them.'
const POLL_MS = 5000
const POLL_LIMIT_MS = 10 * 60 * 1000

function ensureTree() {
  if (!state.treeLoaded) return loadFiles()
  // A sign-in finished while the panel was closed: check again rather than keep showing Connect.
  if (state.source !== 'local' && !state.connectPoll && viewFor(state.source, state.sources || LOCAL_ONLY) !== 'tree') loadFiles()
}

async function listDir(path) {
  const r = await api.get('/api/web/files?path=' + encodeURIComponent(path))
  return (r && r.entries) || []
}

const localTree = {
  async load(path) {
    return { entries: await listDir(path), nextPage: null }
  },
  folderOf: (e) => e.path,
  dirAttrs: () => ({}),
  fileAttrs: (e) => ({ 'data-path': e.path }),
  entry: (e) => localEntry(e),
  problem: (err, fallback) => friendly(err, fallback),
}

function driveTree(account) {
  return {
    async load(folder, page) {
      const r = await api.get(driveListUrl(account, folder, page))
      return { entries: (r && r.entries) || [], nextPage: (r && r.nextPage) || null, needsSelection: Boolean(r && r.needsSelection) }
    },
    folderOf: (e) => e.id,
    dirAttrs: (e) => ({ 'data-id': e.id }),
    fileAttrs: (e) => ({ 'data-id': e.id }),
    entry: (e) => driveEntry(account, e),
    problem(err, fallback) {
      if (!err || err.status === 401) return ''
      // Google took the permission back: the panel asks to connect again.
      if (err.status === 409) {
        markReconnect(account)
        return errorText('reconnect')
      }
      return err.code ? errorText(err.code) : friendly(err, fallback)
    },
  }
}

function currentTree() {
  return state.source === 'local' ? localTree : driveTree(accountOf(state.source))
}

function treeItems(entries, src = localTree) {
  const frag = document.createDocumentFragment()
  for (const e of entries) {
    if (e.isDir) {
      const li = h('li', { class: 'tree-dir', role: 'treeitem', 'aria-expanded': 'false' })
      const btn = h('button', { type: 'button', class: 'tree-btn', icon: 'folder', ...src.dirAttrs(e) }, h('span', { text: e.name }))
      btn.insertAdjacentHTML('afterbegin', ICON.caret)
      btn.addEventListener('click', () => toggleDir(li, src.folderOf(e), src))
      li.append(btn)
      frag.append(li)
    } else {
      const btn = h('button', { type: 'button', class: 'tree-btn', icon: 'file', title: e.name, ...src.fileAttrs(e) }, h('span', { text: e.name }))
      btn.addEventListener('click', () => preview(src.entry(e), btn))
      frag.append(h('li', { role: 'treeitem' }, btn))
    }
  }
  return frag
}

// One page of a folder, ending in a "Show more" row when there is another.
function pageItems(resp, src, folder) {
  const frag = treeItems(resp.entries, src)
  if (needsMore(resp)) frag.append(moreRow(src, folder, resp.nextPage))
  return frag
}

function listing(resp, src, folder, emptyText) {
  return resp.entries.length || needsMore(resp) ? pageItems(resp, src, folder) : h('li', { class: 'tree-note', text: emptyText })
}

function moreRow(src, folder, page) {
  const li = h('li', { class: 'tree-more' })
  const btn = h('button', { type: 'button', class: 'tree-btn tree-more-btn' }, h('span', { text: 'Show more' }))
  btn.addEventListener('click', async () => {
    btn.disabled = true
    btn.firstChild.textContent = 'Loading...'
    const before = li.previousElementSibling
    if (before && before.classList.contains('tree-more-error')) before.remove()
    try {
      li.replaceWith(pageItems(await src.load(folder, page), src, folder))
    } catch (err) {
      // The note, then Show more again, so the page can be retried.
      li.replaceWith(h('li', { class: 'tree-note tree-more-error', text: src.problem(err, 'Could not load more files.') }), moreRow(src, folder, page))
    }
  })
  li.append(btn)
  return li
}

async function toggleDir(li, folder, src = localTree) {
  const open = li.classList.toggle('open')
  li.setAttribute('aria-expanded', String(open))
  let ul = li.querySelector(':scope > ul')
  if (!open) {
    if (ul) show(ul, false)
    return
  }
  if (ul) return show(ul)
  ul = h('ul', { role: 'group' }, h('li', { class: 'tree-note', text: 'Loading...' }))
  li.append(ul)
  try {
    ul.replaceChildren(listing(await src.load(folder), src, folder, 'Empty'))
  } catch (err) {
    ul.replaceChildren(h('li', { class: 'tree-note', text: src.problem(err, 'Could not open this folder.') }))
  }
}

async function loadTree() {
  state.treeLoaded = true
  const src = currentTree()
  const gen = ++state.treeGen
  const tree = $('tree')
  tree.replaceChildren(h('li', { class: 'tree-note', text: 'Loading...' }))
  try {
    const resp = await src.load('')
    if (gen !== state.treeGen) return
    // Card #315: a Drive with no folders chosen shows nothing but the way to choose.
    if (resp.needsSelection) return tree.replaceChildren(promptRow())
    tree.replaceChildren(listing(resp, src, '', 'No files to show.'))
  } catch (err) {
    if (gen !== state.treeGen) return
    state.treeLoaded = false
    tree.replaceChildren(h('li', { class: 'tree-note', text: src.problem(err, 'Could not load files.') }))
  }
}

// ---------- file sources ----------

function savedSource() {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

function rememberSource(id) {
  try {
    localStorage.setItem(STORAGE_KEY, id)
  } catch {
    // remembered for this visit only
  }
}

async function fetchSources() {
  try {
    const r = await api.get('/api/web/sources')
    return r && Array.isArray(r.sources) ? r : LOCAL_ONLY
  } catch {
    return LOCAL_ONLY
  }
}

// The first connected Drive (for the unconnected entry) or this one, once it works.
function readyDrive(resp, id) {
  const d = resp.sources.find((src) => src.id.startsWith('drive:') && src.state === 'ok' && (id === 'drive:' || src.id === id))
  return d ? d.id : ''
}

// Load the sources and show the chosen one. Havn files never wait for the Drive check.
async function loadFiles() {
  state.treeLoaded = true
  const wanted = state.sources ? state.source : savedSource() || 'local'
  const quick = wanted === 'local'
  if (quick) useSource('local', false)
  else $('tree').replaceChildren(h('li', { class: 'tree-note', text: 'Loading...' }))
  const resp = await fetchSources()
  state.sources = resp
  renderPicker()
  if (quick) return
  let id = resolveSource(wanted, resp)
  if (wanted === 'drive:' && id === 'local') id = readyDrive(resp, 'drive:') || 'local'
  useSource(id, false)
}

function renderPicker() {
  const resp = state.sources || LOCAL_ONLY
  const sel = $('source-picker')
  sel.replaceChildren(...pickerOptions(resp).map((o) => h('option', { value: o.id, text: o.label })))
  sel.value = state.source
  show($('source-bar'), showPicker(resp))
}

function useSource(id, remember) {
  stopConnectPoll()
  const changed = state.source !== id
  state.source = id
  if (remember) rememberSource(id)
  if ($('source-picker').value !== id) $('source-picker').value = id
  if (changed) closePreview()
  const view = viewFor(id, state.sources || LOCAL_ONLY)
  closeFolderPicker()
  show($('tree'), view === 'tree')
  show($('source-connect'), view !== 'tree')
  show($('source-folders'), view === 'tree' && id !== 'local')
  if (view === 'tree') loadTree()
  else renderConnect(view)
}

function markReconnect(account) {
  const d = state.sources && state.sources.sources.find((src) => src.id === 'drive:' + account)
  if (d) d.state = 'reconnect'
  if (state.source === 'drive:' + account) useSource(state.source, false)
}

function renderConnect(view) {
  const btn = h('button', { type: 'button', class: 'small-btn', text: 'Connect Google Drive' })
  btn.addEventListener('click', () => startConnect(btn))
  $('source-connect').replaceChildren(
    h('p', { class: 'source-text', text: view === 'reconnect' ? errorText('reconnect') : CONNECT_TEXT }),
    btn,
    h('p', { class: 'source-note', hidden: true })
  )
}

async function startConnect(btn) {
  const box = $('source-connect')
  const msg = box.querySelector('.source-note')
  btn.disabled = true
  note(msg, '')
  // A tab opened after the wait is blocked as a popup, so open it now and send it on once the link is in.
  const relay = state.sources && state.sources.connect === 'relay'
  const tab = relay ? window.open('', '_blank') : null
  let r
  try {
    r = await api.post('/api/web/sources/drive/connect')
  } catch (err) {
    if (tab) tab.close()
    btn.disabled = false
    note(msg, err.status === 401 ? '' : errorText(err.code || 'unavailable'))
    return
  }
  const signIn = r && r.url ? safeSignInUrl(r.url) : null
  if (signIn) {
    if (tab) {
      tab.opener = null
      tab.location.href = signIn
    }
    box.replaceChildren(
      h('p', { class: 'source-text', text: 'Finish signing in to Google in the new tab. Your Drive shows here once you are done.' }),
      h('a', { class: 'small-btn', href: signIn, target: '_blank', rel: 'noopener', text: 'Open the Google sign-in again' })
    )
    pollForDrive()
  } else if (r && r.url) {
    // Anything but an https link is never opened.
    if (tab) tab.close()
    btn.disabled = false
    note(msg, errorText('unavailable'))
  } else if (r && r.command) {
    if (tab) tab.close()
    box.replaceChildren(
      h('p', { class: 'source-text', text: 'Run this command on the computer Havn runs on, then press Refresh.' }),
      h('pre', { class: 'source-command', text: r.command })
    )
  } else {
    if (tab) tab.close()
    btn.disabled = false
    note(msg, errorText('unavailable'))
  }
}

function filesShowing() {
  return narrow.matches ? $('right').classList.contains('open') : $('app').classList.contains('files-open')
}

// After the sign-in link opens: check every five seconds for up to ten minutes.
// Stops when the panel closes or another source is picked; the Connect view comes back as it was.
function pollForDrive() {
  stopConnectPoll()
  const poll = { from: state.source, until: Date.now() + POLL_LIMIT_MS, timer: 0 }
  state.connectPoll = poll
  const giveUp = () => {
    stopConnectPoll()
    if (state.source === poll.from) renderConnect(viewFor(poll.from, state.sources || LOCAL_ONLY))
  }
  const tick = async () => {
    if (state.connectPoll !== poll) return
    if (state.source !== poll.from || !filesShowing() || Date.now() > poll.until) return giveUp()
    const resp = await fetchSources()
    if (state.connectPoll !== poll) return
    const id = readyDrive(resp, poll.from)
    if (!id) {
      poll.timer = setTimeout(tick, POLL_MS)
      return
    }
    stopConnectPoll()
    state.sources = resp
    renderPicker()
    useSource(id, true)
  }
  poll.timer = setTimeout(tick, POLL_MS)
}

function stopConnectPoll() {
  if (state.connectPoll) clearTimeout(state.connectPoll.timer)
  state.connectPoll = null
}

$('source-picker').addEventListener('change', (e) => useSource(e.target.value, true))

// ---------- choosing which Drive folders show (card #315) ----------

function promptRow() {
  const btn = h('button', { type: 'button', class: 'small-btn', text: 'Choose folders' })
  btn.addEventListener('click', () => openFolderPicker())
  return h('li', { class: 'tree-note' }, h('p', { class: 'source-text', text: PROMPT_TEXT }), btn)
}

// picker: { account, saved, chosen, crumbs: [{id, name}], gen } while the chooser is open.
let picker = null

function closeFolderPicker() {
  picker = null
  show($('folder-picker'), false)
  $('folder-picker').replaceChildren()
}

async function openFolderPicker() {
  const account = accountOf(state.source)
  if (!account) return
  closePreview()
  const box = $('folder-picker')
  show($('tree'), false)
  show(box, true)
  box.replaceChildren(h('p', { class: 'source-text', text: 'Loading...' }))
  let saved
  try {
    saved = ((await api.get(foldersUrl(account))) || {}).folders || []
  } catch (err) {
    box.replaceChildren(h('p', { class: 'picker-error', text: err.code ? errorText(err.code) : friendly(err, 'Could not load your folders.') }), pickerCancel())
    return
  }
  picker = { account, saved, chosen: saved.map((f) => ({ id: f.id, name: f.name })), crumbs: [], gen: 0 }
  renderChooser(null)
  browseTo(null)
}

function pickerCancel() {
  const btn = h('button', { type: 'button', class: 'small-btn ghost', text: 'Cancel' })
  btn.addEventListener('click', () => leaveFolderPicker(false))
  return btn
}

// Back to the tree, with the new choice showing when it was saved.
function leaveFolderPicker(changed) {
  closeFolderPicker()
  show($('tree'), true)
  if (changed) loadTree()
}

function renderChooser(rows, error) {
  const box = $('folder-picker')
  const p = picker
  if (!p) return
  p.rows = rows
  const crumbs = h('ul', { class: 'picker-crumbs', 'aria-label': 'Where you are' })
  const trail = [{ id: null, name: 'Google Drive' }, ...p.crumbs]
  trail.forEach((c, i) => {
    const last = i === trail.length - 1
    const b = h('button', { type: 'button', class: 'small-btn ghost', text: c.name + (last ? '' : ' /'), ...(last ? { 'aria-current': 'location', disabled: true } : {}) })
    b.addEventListener('click', () => {
      p.crumbs = p.crumbs.slice(0, i)
      browseTo(p.crumbs.length ? p.crumbs[p.crumbs.length - 1] : null)
    })
    crumbs.append(h('li', {}, b))
  })

  const chosen = h('ul', { class: 'picker-chosen', 'aria-label': 'Chosen folders' })
  for (const f of p.chosen) {
    const rm = h('button', { type: 'button', class: 'small-btn ghost', text: 'Remove', 'aria-label': 'Remove ' + f.name })
    rm.addEventListener('click', () => {
      p.chosen = toggleChoice(p.chosen, f)
      renderChooser(rows, error)
    })
    chosen.append(h('li', { class: 'picker-row' }, h('button', { type: 'button', class: 'picker-open', icon: 'folder', disabled: true }, h('span', { text: f.name })), rm))
  }

  const list = h('ul', { class: 'picker-list', 'aria-label': 'Folders here' })
  if (rows === null) list.append(h('li', { class: 'tree-note', text: 'Loading...' }))
  else if (!rows.entries.length) list.append(h('li', { class: 'tree-note', text: p.crumbs.length ? 'No folders here.' : 'Nothing to show.' }))
  else {
    for (const e of rows.entries) {
      const row = h('li', { class: 'picker-row' })
      if (isChoosable(e.id)) {
        const box2 = h('input', { type: 'checkbox', 'aria-label': 'Show ' + e.name })
        box2.checked = p.chosen.some((f) => f.id === e.id)
        box2.addEventListener('change', () => {
          const next = toggleChoice(p.chosen, e)
          // Over the cap: nothing changes, and the note says why.
          const refused = next === p.chosen && box2.checked
          p.chosen = next
          if (refused) return renderChooser(rows, 'You can choose up to ' + MAX_FOLDERS + ' folders.')
          renderChooser(rows)
        })
        row.append(box2)
      }
      const open = h('button', { type: 'button', class: 'picker-open', icon: 'folder' }, h('span', { text: e.name }))
      open.addEventListener('click', () => {
        p.crumbs = [...p.crumbs, { id: e.id, name: e.name }]
        browseTo(p.crumbs[p.crumbs.length - 1])
      })
      row.append(open)
      list.append(row)
    }
    if (rows.nextPage) {
      const more = h('button', { type: 'button', class: 'small-btn ghost', text: 'Show more' })
      more.addEventListener('click', () => browseTo(p.crumbs.length ? p.crumbs[p.crumbs.length - 1] : null, rows))
      list.append(h('li', {}, more))
    }
  }

  const save = h('button', { type: 'button', class: 'small-btn', text: 'Save' })
  save.disabled = sameChoice(p.chosen, p.saved)
  save.addEventListener('click', () => saveFolders(save))
  const msg = h('p', { class: 'picker-error', hidden: !error, text: error || '' })
  box.replaceChildren(
    h('h3', { text: 'Folders to show' }),
    chosen,
    h('h3', { text: 'Browse' }),
    crumbs,
    list,
    h('div', { class: 'picker-foot' }, h('span', { class: 'picker-count', text: choiceSummary(p.chosen) }), pickerCancel(), save),
    msg
  )
}

// Load one place in the browser: null is the top (My Drive, Shared drives, Shared with me).
async function browseTo(place, previous) {
  const p = picker
  if (!p) return
  const gen = ++p.gen
  if (place === null) return renderChooser({ entries: PICKER_ROOTS.map((r) => ({ id: r.id, name: r.name })), nextPage: null })
  if (!previous) renderChooser(null)
  try {
    const r = await api.get(browseUrl(p.account, place.id, previous && previous.nextPage))
    if (picker !== p || gen !== p.gen) return
    const entries = [...((previous && previous.entries) || []), ...((r && r.entries) || [])]
    renderChooser({ entries, nextPage: (r && r.nextPage) || null })
  } catch (err) {
    if (picker !== p || gen !== p.gen) return
    if (err.status === 409) markReconnect(p.account)
    renderChooser({ entries: [], nextPage: null }, err.code ? errorText(err.code) : friendly(err, 'Could not open this place.'))
  }
}

async function saveFolders(btn) {
  const p = picker
  if (!p) return
  btn.disabled = true
  try {
    await api.post('/api/web/sources/drive/folders', { account: p.account, folders: p.chosen })
  } catch (err) {
    if (picker !== p) return
    return renderChooser(p.rows, err.code ? errorText(err.code) : friendly(err, 'Could not save your folders.'))
  }
  const resp = await fetchSources()
  state.sources = resp
  leaveFolderPicker(true)
}

$('source-folders').addEventListener('click', () => openFolderPicker())


// ---------- preview ----------

// A local file's preview entry; the kind comes from its name.
function localEntry(e) {
  return { name: e.name, path: e.path, url: '/api/web/files/raw?path=' + encodeURIComponent(e.path), kind: kindFromName(e.name), size: e.size }
}

// A Drive file's preview entry; the server has already decided its kind from the mime type.
// Size and type come along so the preview can tell a file too large or with nothing to fetch.
function driveEntry(account, e) {
  return {
    name: e.name, id: e.id, account, download: downloadName(e), url: driveRawUrl(account, e.id), kind: e.kind,
    openUrl: driveOpenUrl(e.id), size: e.size, mimeType: e.mimeType,
  }
}

// Words for a preview that could not load: Drive says why, local files keep their wording.
function previewProblem(entry, err, fallback) {
  if (entry.openUrl && err && err.status !== 401) {
    // Google took the permission back: the panel asks to connect again.
    if (err.status === 409) {
      if (entry.account) markReconnect(entry.account)
      return errorText('reconnect')
    }
    if (err.status === 413) return errorText('too_large')
    return errorText(err.code)
  }
  return friendly(err, fallback)
}

// An answer that is not OK, as an error carrying its status and the server's code.
async function httpProblem(res) {
  let code = ''
  try {
    code = ((await res.json()) || {}).error || ''
  } catch {
    // no body to read
  }
  return Object.assign(new Error('bad'), { status: res.status, code })
}

function dropPreviewBlob() {
  if (state.previewBlob) URL.revokeObjectURL(state.previewBlob)
  state.previewBlob = ''
}

// A Drive image or PDF (or, in the iPhone app, any picture or PDF): fetched first, so a failure is
// explained in words, then shown from memory.
async function mediaPreview(entry, gen) {
  const bodyEl = $('preview-body')
  // Drive keeps its own words; a file from the box (inside the iPhone app) keeps the viewer's.
  const unavailable = entry.openUrl ? errorText('unavailable') : 'Could not open this file.'
  try {
    const res = await api.apiFetch(entry.url)
    if (res.status === 401) return signedOut('')
    if (!res.ok) throw await httpProblem(res)
    const type = previewBlobType(entry.kind, res.headers.get('content-type'))
    const blob = await res.blob()
    if (gen !== state.previewGen) return
    dropPreviewBlob()
    if (!type) return bodyEl.replaceChildren(h('p', { class: 'preview-note', text: unavailable }))
    // Rebuilt with the type the page chose, so the bytes can never be read as HTML in the frame.
    state.previewBlob = URL.createObjectURL(new Blob([blob], { type }))
    if (entry.kind === 'image') {
      const img = h('img', { src: state.previewBlob, alt: entry.name })
      img.addEventListener('error', () => {
        if (gen === state.previewGen) bodyEl.replaceChildren(h('p', { class: 'preview-note', text: unavailable }))
      })
      bodyEl.replaceChildren(img)
    } else {
      bodyEl.replaceChildren(h('iframe', { src: state.previewBlob, title: entry.name }))
    }
  } catch (err) {
    if (gen !== state.previewGen) return
    bodyEl.replaceChildren(h('p', { class: 'preview-note', text: previewProblem(entry, err, 'Could not open this file.') }))
  }
}

// The viewer covers the chat area (card #285). The chat underneath is only made inert, never
// rebuilt, so its draft, scroll and conversation are exactly as they were when Back is pressed.
function setChatInert(on) {
  const centre = $('preview').parentElement
  centre.classList.toggle('viewer-open', on)
  // Stop (in the header) and the voice call bar (in the composer) stay reachable: they end
  // something that is running and bills or blocks the chat. Everything else, the chat box included, is inert.
  const keep = new Set([$('stop'), $('call-bar')])
  const mark = (el) => {
    if (el === $('preview')) return
    if (!keep.has(el) && [...keep].some((k) => el.contains(k))) {
      for (const child of el.children) mark(child)
      return
    }
    if (!keep.has(el)) el.toggleAttribute('inert', on)
  }
  for (const el of centre.children) mark(el)
}

function openViewerShell() {
  // A narrow window shows the Files panel as a drawer over the chat: put it away while reading.
  state.viewerDrawer = narrow.matches && $('right').classList.contains('open')
  if (state.viewerDrawer) closeDrawers()
  setChatInert(true)
  show($('preview'))
}

// entry: { name, url, kind, size?, openUrl?, download? } (local entries also carry path, Drive entries id).
// opener: the tree button that was clicked, so Back puts focus there again.
async function preview(entry, opener) {
  const url = entry.url
  const bodyEl = $('preview-body')
  if (opener) state.viewerOpener = { path: entry.path, id: entry.id, el: opener }
  const prevUrl = state.previewUrl
  state.previewUrl = url
  const gen = ++state.previewGen
  dropPreviewBlob()
  for (const b of $('tree').querySelectorAll('.tree-btn.current')) b.classList.remove('current')
  const btn = treeButtonFor(entry)
  if (btn) btn.classList.add('current')
  $('preview-name').textContent = entry.name
  state.previewSave = { url, name: entry.download || entry.name }
  $('preview-download').href = api.isAppMode() ? '#' : url
  $('preview-download').setAttribute('download', entry.download || entry.name)
  show($('preview-download'))
  const open = $('preview-open')
  if (entry.openUrl) open.href = entry.openUrl
  else open.removeAttribute('href')
  show(open, Boolean(entry.openUrl))
  const wasHidden = $('preview').hidden
  const same = !wasHidden && prevUrl === url
  if (wasHidden) openViewerShell()
  bodyEl.replaceChildren(h('p', { class: 'preview-note', text: 'Loading...' }))
  bodyEl.scrollTop = 0
  if (!same) $('preview-close').focus()

  const plan = viewerPlan(entry)
  if (plan.mode === 'too_large' || plan.mode === 'no_file') {
    const drive = Boolean(entry.openUrl)
    // Drive offers nothing to download for these; Google Drive is the way to open it.
    if (drive) show($('preview-download'), false)
    const text = plan.mode === 'no_file'
      ? 'This kind of Google file opens in Google Drive.'
      : drive ? errorText('too_large') : 'This file is too large to preview. Use Download to open it.'
    return bodyEl.replaceChildren(h('p', { class: 'preview-note', text }))
  }
  // Inside the iPhone app the raw address carries no sign-in, so a picture or PDF is fetched first
  // and shown from memory, as one of the types previews allow (never the type the box sent).
  if (plan.mode === 'media' || (plan.mode === 'embed' && api.isAppMode())) return mediaPreview(entry, gen)
  if (plan.mode === 'embed') {
    if (entry.kind !== 'image') return bodyEl.replaceChildren(h('iframe', { src: url, title: entry.name }))
    const img = h('img', { src: url, alt: entry.name })
    img.addEventListener('error', () => {
      if (gen === state.previewGen) bodyEl.replaceChildren(h('p', { class: 'preview-note', text: 'Could not open this file.' }))
    })
    return bodyEl.replaceChildren(img)
  }
  if (plan.mode === 'details') {
    const note = entry.openUrl ? 'No preview for this kind of file.' : 'No preview for this kind of file. Use Download to open it.'
    return bodyEl.replaceChildren(...detailLines(entry).map((t, i) => h('p', { class: i ? 'preview-note' : 'preview-detail-name', text: t })), h('p', { class: 'preview-note', text: note }))
  }
  try {
    const res = await api.apiFetch(url)
    if (res.status === 401) return signedOut('')
    if (!res.ok) throw await httpProblem(res)
    if (!(res.headers.get('content-type') || '').startsWith('text/plain')) {
      const text = entry.openUrl ? errorText('too_large') : 'This file is too large to preview. Use Download to open it.'
      return bodyEl.replaceChildren(h('p', { class: 'preview-note', text }))
    }
    const text = await res.text()
    if (state.previewUrl !== url) return
    if (entry.kind === 'markdown') {
      const md = h('div', { class: 'msg-body' })
      md.innerHTML = renderMarkdown(text)
      bodyEl.replaceChildren(md)
    } else {
      bodyEl.replaceChildren(h('pre', { text }))
    }
  } catch (err) {
    if (state.previewUrl !== url) return
    bodyEl.replaceChildren(h('p', { class: 'preview-note', text: previewProblem(entry, err, 'Could not open this file.') }))
  }
}

function treeButtonFor(entry) {
  return [...$('tree').querySelectorAll('.tree-btn[data-path], .tree-btn[data-id]')].find((b) =>
    entry.id ? b.getAttribute('data-id') === entry.id : b.getAttribute('data-path') === entry.path
  )
}

function closePreview() {
  const wasOpen = !$('preview').hidden
  show($('preview'), false)
  $('preview-body').replaceChildren()
  state.previewUrl = ''
  state.previewGen++
  dropPreviewBlob()
  for (const b of $('tree').querySelectorAll('.tree-btn.current')) b.classList.remove('current')
  setChatInert(false)
  if (!wasOpen) return
  if (state.viewerDrawer) openDrawer('right')
  state.viewerDrawer = false
  // Focus goes back to the file that was clicked (its row may have been rebuilt since).
  const o = state.viewerOpener
  state.viewerOpener = null
  const back = o && (o.el.isConnected ? o.el : treeButtonFor(o))
  if (back) back.focus()
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('preview').hidden || e.defaultPrevented) return
  if (document.querySelector('dialog[open]')) return
  closePreview()
})

$('preview-download').addEventListener('click', (e) => {
  if (!api.isAppMode() || !state.previewSave) return // a browser follows the link
  e.preventDefault()
  saveFromBox(state.previewSave.url, state.previewSave.name)
})
$('preview-close').addEventListener('click', closePreview)
$('tree-refresh').addEventListener('click', loadFiles)

// ---------- settings ----------

const PILL = { connected: 'Connected', attention: 'Needs attention', off: 'Off' }

function renderConnections(list) {
  const ul = $('connections')
  ul.replaceChildren()
  if (!list.length) ul.append(h('li', { class: 'muted', text: 'Nothing to show.' }))
  for (const c of list) {
    const status = PILL[c.status] ? c.status : 'off'
    ul.append(
      h(
        'li',
        { class: 'conn' },
        h('span', { class: 'conn-name', text: c.name }),
        h('span', { class: 'pill ' + status, text: PILL[status] }),
        c.detail ? h('span', { class: 'conn-detail', text: c.detail }) : null,
        c.next ? h('span', { class: 'conn-next', text: c.next }) : null
      )
    )
  }
}

async function loadConnections(check) {
  const ul = $('connections')
  ul.replaceChildren(h('li', { class: 'muted', text: check ? 'Checking...' : 'Loading...' }))
  $('conn-check').disabled = true
  try {
    const list = check ? await api.post('/api/web/connections/check') : await api.get('/api/web/connections')
    renderConnections(Array.isArray(list) ? list : [])
  } catch (err) {
    ul.replaceChildren(h('li', { class: 'muted', text: friendly(err, 'Could not load connections.') }))
  } finally {
    $('conn-check').disabled = false
  }
}

async function loadDevices() {
  const ul = $('devices')
  ul.replaceChildren(h('li', { class: 'muted', text: 'Loading...' }))
  try {
    const r = await api.get('/api/web/sessions')
    const sessions = (r && r.sessions) || []
    ul.replaceChildren()
    for (const s of sessions) {
      ul.append(
        h(
          'li',
          { class: 'dev' },
          h(
            'div',
            { class: 'dev-text' },
            h('div', { class: 'dev-label', text: s.label || 'Browser' }),
            h('div', { class: 'dev-meta', text: 'Last used ' + relTime(s.lastSeenAt) + '. Signed in ' + new Date(s.createdAt).toLocaleDateString() + '.' })
          ),
          s.current ? h('span', { class: 'dev-tag', text: 'This device' }) : null
        )
      )
    }
    $('dev-others').disabled = sessions.filter((s) => !s.current).length === 0
  } catch (err) {
    ul.replaceChildren(h('li', { class: 'muted', text: friendly(err, 'Could not load devices.') }))
  }
}

// General settings. Primary chat only; the server says 403 otherwise. Each control posts only its own field.
// Counts every change to the General note, so a save can tell whether what it showed is still there.
let generalNoteSeq = 0
function generalNote(text, warn) {
  generalNoteSeq++
  note($('general-note'), text)
  $('general-note').classList.toggle('warn', Boolean(warn))
}

function fillTimeZones(selected, query = '') {
  const sel = $('general-tz')
  let zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  if (selected && !zones.includes(selected)) zones = [selected, ...zones]
  const q = query.trim().toLowerCase().replace(/ /g, '_')
  const shown = zones.filter((z) => z === selected || !q || z.toLowerCase().includes(q))
  sel.replaceChildren(...shown.map((z) => h('option', { value: z, text: z.replace(/_/g, ' ') })))
  sel.value = selected
}

function renderGeneral(g) {
  const before = state.general ? state.general.timeFormat24h : undefined
  state.general = g
  if (before !== g.timeFormat24h) renderMessages() // sent times follow the clock setting, also on first load
  $('general-autoupdate').checked = Boolean(g.autoUpdate && g.autoUpdate.on)
  $('general-autoupdate').disabled = !(g.autoUpdate && g.autoUpdate.available)
  const help = $('general-autoupdate-help')
  help.textContent = updateHelp(g, g.timeFormat24h)
  help.classList.toggle('warn', Boolean(g.autoUpdate && g.autoUpdate.warning))
  $('general-24h').checked = Boolean(g.timeFormat24h)
  $('general-tz-search').value = ''
  fillTimeZones(g.timeZone)
  $('general-quiet').checked = Boolean(g.quietHours)
  if (g.quietHours) {
    $('general-quiet-start').value = g.quietHours.start
    $('general-quiet-end').value = g.quietHours.end
  } else if (!$('general-quiet-start').value) {
    $('general-quiet-start').value = '22:00'
    $('general-quiet-end').value = '07:00'
  }
  syncGeneralQuiet()
}

function syncGeneralQuiet() {
  const on = $('general-quiet').checked
  $('general-quiet-start').disabled = !on
  $('general-quiet-end').disabled = !on
}

async function loadGeneral() {
  generalNote('')
  if (!state.me || !state.me.isPrimary) return show($('general-section'), false)
  try {
    renderGeneral(await api.get('/api/web/general'))
    loadAiSig()
    loadHoliday()
    show($('general-section'), true)
  } catch (err) {
    // A transient failure keeps the last good state; only a refusal (403) hides the page.
    if (!state.general || (err && err.status === 403)) show($('general-section'), false)
  }
}

async function saveGeneral(change) {
  generalNote('')
  try {
    const r = await api.post('/api/web/general', change)
    renderGeneral(r)
  } catch (err) {
    generalNote((err && err.body && err.body.message) || friendly(err, 'Could not save.'), true)
    try {
      renderGeneral(await api.get('/api/web/general'))
    } catch {}
  }
}

function renderAiSig(v) {
  $('general-aisig').checked = Boolean(v.enabled)
  $('general-aisig-line').textContent = '"' + v.line + '"'
  const box = $('general-aisig-accounts')
  box.replaceChildren()
  for (const a of v.accounts) {
    const sel = h(
      'select',
      { id: 'aisig-' + a.id },
      h('option', { value: 'default' }, 'When enabled'),
      h('option', { value: 'on' }, 'Always add'),
      h('option', { value: 'off' }, 'Never add')
    )
    sel.value = a.override === null ? 'default' : a.override ? 'on' : 'off'
    sel.addEventListener('change', () => saveAiSig({ account: { id: a.id, value: sel.value === 'default' ? null : sel.value === 'on' } }))
    box.append(h('div', { class: 'pro-row' }, h('label', { for: 'aisig-' + a.id }, a.label), sel))
  }
}
async function loadAiSig() {
  try {
    renderAiSig(await api.get('/api/web/ai-signature'))
  } catch {
    // Primary chat only; the General page hides itself for anyone else.
  }
}
async function saveAiSig(change) {
  generalNote('')
  try {
    renderAiSig(await api.post('/api/web/ai-signature', change))
  } catch (err) {
    generalNote(friendly(err, 'Could not save.'), true)
    loadAiSig()
  }
}
$('general-aisig').addEventListener('change', (e) => saveAiSig({ enabled: e.target.checked }))

// Holiday mode (ADO #227). Same state as /holiday in chat.
function holidayDate(ms, tz) {
  if (!ms) return ''
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
}
function renderHoliday(v) {
  state.holiday = v
  $('general-holiday').checked = Boolean(v.on)
  $('general-holiday-until').value = holidayDate(v.until, v.timeZone)
  const keep = $('general-holiday-keep')
  keep.replaceChildren(
    ...v.kinds.map((k) => {
      const box = h('input', { type: 'checkbox', id: 'holiday-keep-' + k.id })
      box.checked = Boolean(k.kept)
      box.addEventListener('change', () => saveHoliday({ keep: { kind: k.id, kept: box.checked } }))
      return h('div', { class: 'pro-row' }, h('label', { class: 'pro-check' }, box, ' ' + k.label.charAt(0).toUpperCase() + k.label.slice(1)))
    })
  )
  const tasks = $('general-holiday-tasks')
  tasks.replaceChildren()
  if (v.tasks.length > 0) {
    tasks.append(h('p', { class: 'pro-hint', text: 'Or only these scheduled tasks:' }))
    for (const t of v.tasks) {
      const box = h('input', { type: 'checkbox', id: 'holiday-task-' + t.id })
      box.checked = Boolean(t.kept)
      box.addEventListener('change', () => saveHoliday({ keepTask: { id: t.id, kept: box.checked } }))
      tasks.append(h('div', { class: 'pro-row' }, h('label', { class: 'pro-check' }, box, ' ' + t.name)))
    }
  }
}
async function loadHoliday() {
  try {
    renderHoliday(await api.get('/api/web/holiday'))
  } catch {
    // Primary chat only; the General page hides itself for anyone else.
  }
}
let holidaySeq = 0
let holidayChain = Promise.resolve()
// A save the box does not answer in this time gives up, so it cannot hold back the ones after it.
const HOLIDAY_SAVE_MS = 15_000
// The note's count when a holiday save last showed a failure: a later holiday save that succeeds
// clears it, but only if nothing else (another setting's error) has replaced it since.
let holidayFailSeq = -1
// One save at a time, in the order they were made, so the last change made is the last one written.
// The note is cleared at the click, so a welcome back from the save before stays until then.
function saveHoliday(change) {
  generalNote('')
  holidayFailSeq = -1
  const mine = ++holidaySeq
  holidayChain = holidayChain.then(() => postHoliday(change, mine))
  return holidayChain
}
async function postHoliday(change, mine) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), HOLIDAY_SAVE_MS)
  try {
    const r = await api.post('/api/web/holiday', change, { signal: ctl.signal })
    if (r.message) generalNote(r.message) // the welcome back, even if a newer change repaints
    else if (holidayFailSeq === generalNoteSeq) generalNote('') // an earlier save failed; this one, made after it, saved
    holidayFailSeq = -1
    if (mine !== holidaySeq) return // a newer change is on its way; it repaints
    renderHoliday(r)
  } catch (err) {
    const late = ctl.signal.aborted
    generalNote((err && err.body && err.body.message) || (late ? 'Your assistant did not answer, so this may not be saved.' : friendly(err, 'Could not save.')), true)
    holidayFailSeq = generalNoteSeq
    // Not waited for, so a slow reload holds nothing back; it repaints only if no newer change came.
    if (mine === holidaySeq) void reloadHoliday(mine)
  } finally {
    clearTimeout(timer)
  }
}
async function reloadHoliday(mine) {
  try {
    const s = await api.get('/api/web/holiday')
    if (mine === holidaySeq) renderHoliday(s)
  } catch {
    // Left as it is; the next change or opening Settings again repaints.
  }
}
$('general-holiday').addEventListener('change', (e) => saveHoliday({ on: e.target.checked, until: $('general-holiday-until').value || null }))
$('general-holiday-until').addEventListener('change', (e) => saveHoliday({ until: e.target.value || null }))
$('general-autoupdate').addEventListener('change', (e) => saveGeneral({ autoUpdate: e.target.checked }))
$('general-24h').addEventListener('change', (e) => saveGeneral({ timeFormat24h: e.target.checked }))
$('general-tz').addEventListener('change', (e) => saveGeneral({ timeZone: e.target.value }))
$('general-tz-search').addEventListener('input', (e) => fillTimeZones($('general-tz').value, e.target.value))
function saveGeneralQuiet() {
  syncGeneralQuiet()
  const problem = quietProblem($('general-quiet').checked, $('general-quiet-start').value, $('general-quiet-end').value)
  if (problem) return generalNote(problem, true) // keep the switch on; nothing is saved until the times differ
  saveGeneral({ quietHours: quietPayload($('general-quiet').checked, $('general-quiet-start').value, $('general-quiet-end').value) })
}
$('general-quiet').addEventListener('change', saveGeneralQuiet)
$('general-quiet-start').addEventListener('change', saveGeneralQuiet)
$('general-quiet-end').addEventListener('change', saveGeneralQuiet)

// Proactive messages (card #262). Primary chat only; the server says 403 otherwise.
function renderProactive(v) {
  const box = $('pro-kinds')
  box.replaceChildren()
  for (const k of v.kinds) {
    box.append(
      h('label', { class: 'pro-check pro-row' }, h('input', { type: 'checkbox', 'data-kind': k.id, checked: k.on }), k.label)
    )
  }
  const lead = $('pro-lead')
  lead.min = v.limits.leadMinutes.min
  lead.max = v.limits.leadMinutes.max
  lead.value = v.leadMinutes
  const t = v.travel
  show(document.querySelector('.pro-travel'), Boolean(t))
  if (t) {
    const buffer = $('pro-buffer')
    buffer.min = v.limits.bufferMinutes.min
    buffer.max = v.limits.bufferMinutes.max
    buffer.value = t.bufferMinutes
    $('pro-mode').value = t.mode
    $('pro-origin').value = t.origin
    $('pro-maps-hint').textContent = t.mapsReady
      ? 'The trip starts at your previous meeting when you come straight from one, else at this address. It is saved on this assistant. To work out travel times, it is sent to Google Maps.'
      : 'Travel times are not set up on this assistant, so travel messages give the place only.'
  }
  show(document.querySelector('.pro-timing'), Boolean(v.timing))
  if (v.timing) {
    const ahead = $('pro-ahead')
    ahead.min = v.limits.aheadHours.min
    ahead.max = v.limits.aheadHours.max
    ahead.value = v.timing.aheadHours
  }
  $('pro-quiet').checked = Boolean(v.quietHours)
  $('pro-quiet-start').value = v.quietHours ? v.quietHours.start : '22:00'
  $('pro-quiet-end').value = v.quietHours ? v.quietHours.end : '07:00'
  syncQuiet()
}

function syncQuiet() {
  const on = $('pro-quiet').checked
  $('pro-quiet-start').disabled = !on
  $('pro-quiet-end').disabled = !on
}

function proNote(text, warn) {
  note($('pro-note'), text)
  $('pro-note').classList.toggle('warn', Boolean(warn))
}

async function loadProactive() {
  proNote('')
  if (!state.me || !state.me.isPrimary) return show($('pro-section'), false)
  try {
    renderProactive(await api.get('/api/web/proactive'))
    show($('pro-section'), true)
  } catch {
    show($('pro-section'), false)
  }
}

$('pro-quiet').addEventListener('change', syncQuiet)
$('pro-form').addEventListener('submit', async (e) => {
  e.preventDefault()
  const on = {}
  for (const c of $('pro-kinds').querySelectorAll('input[data-kind]')) on[c.dataset.kind] = c.checked
  const travel = document.querySelector('.pro-travel').hidden
    ? {}
    : { bufferMinutes: Number($('pro-buffer').value), mode: $('pro-mode').value, origin: $('pro-origin').value }
  const timing = document.querySelector('.pro-timing').hidden ? {} : { aheadHours: Number($('pro-ahead').value) }
  const change = {
    ...travel,
    ...timing,
    on,
    leadMinutes: Number($('pro-lead').value),
    quietHours: $('pro-quiet').checked ? { start: $('pro-quiet-start').value, end: $('pro-quiet-end').value } : null,
  }
  $('pro-save').disabled = true
  try {
    const r = await api.post('/api/web/proactive', change)
    renderProactive(r)
    proNote(r.message, !r.ok)
  } catch (err) {
    proNote(friendly(err, 'Could not save.'), true)
  } finally {
    $('pro-save').disabled = false
  }
})

async function loadUsage() {
  const section = $('usage-section')
  if (!state.me || !state.me.isPrimary) return show(section, false)
  try {
    const meter = voiceMeter(await api.get('/api/web/usage'))
    if (!meter) return show(section, false)
    $('usage-today').textContent = totalLine(meter.today)
    $('usage-week').textContent = totalLine(meter.last7Days)
    $('usage-month').textContent = totalLine(meter.month)
    const none = meter.recent.length === 0
    $('usage-empty').textContent = none ? USAGE_EMPTY : ''
    show($('usage-empty'), none)
    $('usage-recent').replaceChildren(
      ...meter.recent.map((c) => {
        const when = new Date(c.startedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
        const money = formatMoney(c.costUsd)
        return h('li', { text: when + ', ' + formatMinutes(c.seconds) + (money ? ', ' + money : '') })
      }),
    )
    $('usage-note').textContent = USAGE_NOTE
    show(section, true)
  } catch {
    show(section, false)
  }
}

function loadExport() {
  const section = $('export-section')
  const on = Boolean(state.me && state.me.isPrimary)
  if (on) $('export-note').textContent = EXPORT_NOTE
  show(section, on)
  note($('export-status'), '')
}

$('export-download').addEventListener('click', async () => {
  const btn = $('export-download')
  if (btn.disabled) return
  btn.disabled = true
  const label = btn.textContent
  btn.textContent = 'Preparing...'
  note($('export-status'), '')
  $('export-status').classList.remove('warn')
  try {
    const { blob, filename } = await api.getFile('/api/web/export')
    // Saved as plain bytes, never as the type the box sent (the page may be the iPhone app's, ADO #217).
    const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }))
    const a = document.createElement('a')
    a.href = url
    a.download = exportFilename(filename)
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
    note($('export-status'), 'Export downloaded (' + a.download + ').')
  } catch (err) {
    const text = err && err.status === 401 ? '' : exportErrorText(err && err.status)
    note($('export-status'), text)
    $('export-status').classList.add('warn')
  } finally {
    btn.disabled = false
    btn.textContent = label
  }
})

/* Settings pages: the list on the left follows which sections are shown (card: Settings like macOS). */
let settingsPage = ''

function settingsSections() {
  return [...$('settings-body').querySelectorAll(':scope > section[data-page]')]
}

function showSettingsPage(wanted, { focus = false } = {}) {
  const list = $('settings-nav')
  // A rebuild (a page appearing late) must not drop keyboard focus out of the list.
  const hadFocus = list.contains(document.activeElement)
  const before = settingsPage
  const visible = settingsSections().filter((s) => !s.hidden)
  const items = navItems(visible.map((s) => ({ id: s.dataset.page, label: (s.querySelector('h3') || {}).textContent || '' })))
  settingsPage = pickPage(items, settingsPage, wanted)
  for (const s of settingsSections()) s.classList.toggle('settings-off', s.dataset.page !== settingsPage)
  list.replaceChildren(
    ...items.map((it) => {
      const current = it.id === settingsPage
      const btn = h(
        'button',
        { type: 'button', class: 'settings-nav-btn', 'data-page': it.id, 'aria-current': current ? 'page' : null, tabindex: current ? '0' : '-1' },
        h('span', { class: 'settings-nav-icon tint-' + it.tint, icon: 'page-' + it.id }),
        h('span', { text: it.label }),
      )
      btn.addEventListener('click', () => showSettingsPage(it.id, { focus: true }))
      btn.addEventListener('keydown', (e) => {
        const next = stepPage(items, settingsPage, e.key)
        if (next === null) return
        e.preventDefault()
        showSettingsPage(next, { focus: true })
      })
      return h('li', {}, btn)
    }),
  )
  if (settingsPage !== before) $('settings-body').scrollTop = 0
  if (focus || hadFocus) {
    const b = list.querySelector('[aria-current="page"]')
    if (b) b.focus()
  }
}

// A section that appears or goes away (Usage loading, an update arriving) updates the list.
for (const s of settingsSections()) {
  new MutationObserver(() => {
    if ($('settings').open) showSettingsPage()
  }).observe(s, { attributes: true, attributeFilter: ['hidden'] })
}

function openSettings(page) {
  closeDrawers()
  note($('dev-note'), '')
  const s = state.status
  $('settings-version').textContent = s && s.version ? 'Version ' + s.version : ''
  // Build the list before showModal, so the dialog's first focus lands on a button that stays.
  showSettingsPage(typeof page === 'string' ? page : undefined)
  $('settings').showModal()
  loadConnections(false)
  loadGeneral()
  loadProactive()
  loadUsage()
  loadExport()
  loadDevices()
}

$('open-settings').addEventListener('click', openSettings)
// The update icon opens Settings at the update section.
$('update-flag').addEventListener('click', () => openSettings('update'))
const PALETTES = ['havn', 'havn2']
function applyPalette(choice) {
  const root = document.documentElement
  const saved = PALETTES.includes(choice) ? choice : null
  if (saved) root.setAttribute('data-palette', saved)
  else root.removeAttribute('data-palette')
  try {
    if (saved) localStorage.setItem('havn-palette', saved)
    else localStorage.removeItem('havn-palette')
  } catch (e) {}
  for (const b of document.querySelectorAll('[data-palette-choice]')) {
    b.setAttribute('aria-pressed', String(b.dataset.paletteChoice === (saved || 'original')))
  }
}
for (const b of document.querySelectorAll('[data-palette-choice]')) {
  b.addEventListener('click', () => applyPalette(b.dataset.paletteChoice))
}
applyPalette(document.documentElement.getAttribute('data-palette') || 'original')
const projectOrderToggle = $('project-order-toggle')
projectOrderToggle.setAttribute('aria-pressed', String(projectOrderOn))
projectOrderToggle.addEventListener('click', () => {
  projectOrderOn = !projectOrderOn
  saveProjectOrder(localStorage, projectOrderOn)
  projectOrderToggle.setAttribute('aria-pressed', String(projectOrderOn))
  renderProjects()
})
// Search chat history (titles and messages). Opens the chat, then scrolls to the message.
let searchTimer = 0
let searchSeq = 0

function highlight(text, q) {
  const frag = document.createDocumentFragment()
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (at < 0) return frag.append(text), frag
  frag.append(text.slice(0, at), h('mark', { text: text.slice(at, at + q.length) }), text.slice(at + q.length))
  return frag
}

function renderSearch(hits, q) {
  const ul = $('search-results')
  ul.replaceChildren()
  note($('search-note'), q ? (hits.length ? '' : 'Nothing found.') : '')
  for (const x of hits) {
    const when = new Date(x.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    const who = x.role === 'user' ? 'You' : x.role === 'assistant' ? 'Reply' : 'Title'
    const proj = projectName(x.projectId)
    ul.append(
      h(
        'li',
        {},
        h(
          'button',
          { type: 'button', class: 'search-hit', click: () => openHit(x) },
          h('span', { class: 'search-hit-title', text: x.title || 'New chat' }),
          h('span', { class: 'search-hit-meta', text: [proj, who, when].filter(Boolean).join(' \u00b7 ') }),
          h('span', { class: 'search-hit-snippet' }, highlight(x.snippet, q))
        )
      )
    )
  }
}

async function runSearch() {
  const q = $('search-input').value.trim()
  const seq = ++searchSeq
  if (!q) return renderSearch([], '')
  try {
    const r = await api.get('/api/web/search?q=' + encodeURIComponent(q))
    if (seq === searchSeq) renderSearch((r && r.hits) || [], q)
  } catch (err) {
    if (seq === searchSeq) note($('search-note'), friendly(err, 'Search failed. Try again.'))
  }
}

async function openHit(x) {
  $('search-dialog').close()
  await openConversation(x.conversationId)
  if (x.messageId == null) return
  const el = $('messages').querySelector('[data-mid="' + x.messageId + '"]')
  if (!el) return
  el.scrollIntoView({ block: 'center' })
  el.classList.add('found')
  setTimeout(() => el.classList.remove('found'), 2200)
}

$('open-search').addEventListener('click', () => {
  closeDrawers()
  $('search-dialog').showModal()
  $('search-input').select()
  runSearch()
})
$('search-input').addEventListener('input', () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(runSearch, 200)
})
$('search-close').addEventListener('click', () => $('search-dialog').close())
$('search-dialog').addEventListener('click', (e) => {
  if (e.target === $('search-dialog')) $('search-dialog').close()
})
$('settings-close').addEventListener('click', () => $('settings').close())
$('settings').addEventListener('click', (e) => {
  if (e.target === $('settings')) $('settings').close()
})
$('conn-check').addEventListener('click', () => loadConnections(true))
$('dev-others').addEventListener('click', async () => {
  try {
    const r = await api.post('/api/web/sessions/revoke', { others: true })
    note($('dev-note'), r.revoked ? 'Signed out ' + r.revoked + (r.revoked === 1 ? ' other device.' : ' other devices.') : 'No other devices were signed in.')
    loadDevices()
  } catch (err) {
    note($('dev-note'), friendly(err, 'Could not sign out other devices.'))
  }
})
$('dev-signout').addEventListener('click', async () => {
  // Inside the iPhone app: ask first, and sign out even when the box cannot be told (ADO #218).
  if (api.isAppMode()) return appSignOut()
  try {
    await api.post('/api/web/signout')
  } catch {
    // in a browser: signed out either way
  }
  state.me = null
  signedOut('You are signed out.')
})

// ---------- update notice ----------

async function loadStatus() {
  try {
    state.status = await api.get('/api/web/status')
  } catch {
    return
  }
  const s = state.status
  const u = updateInfo(s)
  // The icon and the Settings section stay after the banner is dismissed.
  show($('update-flag'), u.available)
  $('update-detail').textContent = u.text
  show($('update-section'), !!u.text)
  if (u.available && !s.dismissed) {
    $('update-text').textContent = u.text
    show($('update-banner'))
  } else if (s.restartPending) {
    $('update-text').textContent = RESTART_TEXT
    show($('update-banner'))
  }
}

$('update-dismiss').addEventListener('click', async () => {
  show($('update-banner'), false)
  const s = state.status
  if (s && s.updateAvailable && s.latestVersion) {
    try {
      await api.post('/api/web/status/dismiss', { version: s.latestVersion })
    } catch {
      // the banner stays hidden for this visit
    }
  }
})

// ---------- tips ----------

// A quiet card above the chat, never a popup. Answered here or in the chat
// app, it goes from both.
async function loadTip() {
  let tip = null
  try {
    tip = (await api.get('/api/web/tips')).tip
  } catch {
    // no card this visit
  }
  state.tipIds = tip ? tip.ids : []
  $('tip-text').textContent = tip ? tip.text : ''
  $('tip-try').textContent = tip ? tip.tryIt : ''
  show($('tip-card'), !!tip)
}

async function answerTip(action) {
  show($('tip-card'), false)
  try {
    await api.post('/api/web/tips', { action, ids: state.tipIds })
  } catch {
    // hidden for this visit; it comes back on the next load
  }
}

$('tip-ok').addEventListener('click', () => answerTip('ok'))
$('tip-hide').addEventListener('click', () => answerTip('hide'))

// A new link pasted into an open tab only changes the fragment.
window.addEventListener('hashchange', () => {
  if (!api.isAppMode() && /(?:^#|&)token=/.test(location.hash)) boot()
})

boot()

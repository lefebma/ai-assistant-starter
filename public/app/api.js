// Thin client for /api/web/*. JSON bodies. In a browser: same origin, cookie
// auth. Inside the Havn iPhone app (ADO #217) the page comes from the app
// bundle and calls the box across origins with a bearer token instead.

export class ApiError extends Error {
  constructor(status, code, body) {
    super(code || 'http_' + status)
    this.status = status
    this.code = code || ''
    this.body = body
  }
}

let signedOutHandler = () => {}

/**
 * App mode: the iPhone app sets window.__havnApp = { box, token } before the
 * page runs. Without a token (a browser, or an older app build that shows the
 * box's own page) this is null and every call stays same-origin. The box must
 * be https, or http on this device's loopback (a box on the developer's Mac).
 */
export function appMode() {
  const a = typeof window === 'undefined' ? null : window.__havnApp
  if (!a || typeof a.token !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(a.token) || typeof a.box !== 'string') return null
  let url
  try {
    url = new URL(a.box)
  } catch {
    return null
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null
  return { box: url.origin, token: a.token }
}

export function isAppMode() {
  return appMode() !== null
}

/**
 * Every call to the box goes through here. `path` is the box's own path
 * (/api/web/...); in app mode it gets the box's address and the token, and
 * cookies are left out. The token never goes anywhere but the box.
 */
export function apiFetch(path, init = {}) {
  if (typeof path !== 'string' || !path.startsWith('/api/web/')) throw new TypeError('not a box API path')
  const app = appMode()
  if (!app) return fetch(path, { credentials: 'same-origin', ...init })
  return fetch(app.box + path, {
    ...init,
    mode: 'cors',
    credentials: 'omit',
    // Something in front of the box (a captive portal, an edge login) must read as
    // "cannot reach", never as the box's own answer: a 401 there would sign the app out.
    redirect: 'error',
    headers: { ...(init.headers || {}), Authorization: 'Bearer ' + app.token },
  })
}

/** Tell the iPhone app something (app mode only); a no-op in a browser. `detail` rides along (ADO #218). */
export function tellApp(action, detail = {}) {
  if (!isAppMode()) return
  try {
    window.webkit.messageHandlers.havn.postMessage({ ...detail, action })
  } catch {
    // not inside the app after all
  }
}

// What the page last asked the app for: null until the first ask, so the first
// one always goes through (a page loaded after a stuck call lets the screen sleep).
let awake = null

/**
 * Keep the screen on (true) or let it sleep (false), inside the Havn app only
 * (ADO #214): a voice call must not drop or go quiet because the phone locked.
 * Uses the app's keep-awake plugin; tells it only when the wish changes. A
 * browser, an app without the plugin, or a plugin that fails changes nothing.
 */
export function keepAwake(on) {
  const want = Boolean(on)
  if (want === awake || !isAppMode()) return
  awake = want
  try {
    const p = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.KeepAwake
    if (!p) return
    const done = want ? p.keepAwake() : p.allowSleep()
    if (done && typeof done.catch === 'function') done.catch(() => {})
  } catch {
    // the screen just follows its normal timeout
  }
}

/** Tests only: forget what was last asked. */
export function resetKeepAwakeForTest() {
  awake = null
}

/** Called once by the app: what to do when any call comes back 401. */
export function setSignedOutHandler(fn) {
  signedOutHandler = fn
}

async function readBody(res) {
  const type = res.headers.get('content-type') || ''
  if (type.includes('application/json')) {
    try {
      return await res.json()
    } catch {
      return null
    }
  }
  return null
}

async function check(res) {
  if (res.ok) return res
  const body = await readBody(res)
  if (res.status === 401) signedOutHandler()
  throw new ApiError(res.status, body && body.error, body)
}

/**
 * Run `work(signal)` with a time limit (ADO #220). Past `ms` the signal aborts
 * and this rejects with a TypeError, which the page reads as "cannot reach".
 * It races a timer rather than trusting the abort, so it holds even in an
 * engine that does not stop a half-read body when the signal fires.
 */
function timeLimit(ms, work) {
  const ctl = new AbortController()
  let timer
  const late = new Promise((_res, rej) => {
    timer = setTimeout(() => {
      rej(new TypeError('no answer in time'))
      ctl.abort()
    }, ms)
  })
  const run = work(ctl.signal)
  run.catch(() => {}) // settles after the race is lost: nothing to report
  return Promise.race([run, late]).finally(() => clearTimeout(timer))
}

/**
 * GET JSON. `timeout` (ms) is for the page's first call only (ADO #220): a box
 * that takes the connection but never answers would otherwise leave the logo
 * up until the browser gives up, a minute or more. The limit covers the whole
 * answer, body included.
 */
export async function get(path, { timeout = 0 } = {}) {
  const run = async (signal) => {
    const res = await check(await apiFetch(path, { headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) }))
    return readBody(res)
  }
  return timeout ? timeLimit(timeout, run) : run(null)
}

/**
 * Ask the box to end this session (ADO #218): 'told' when the box answered (its
 * 200 { ok: true }, or its own 401, meaning already signed out), 'notTold' for anything
 * else: no connection, no answer within `timeout`, a server error, or a page
 * from something in front of the box. Never runs the 401 handler: the caller
 * signs out either way.
 */
export async function signOutBox({ timeout = 10_000 } = {}) {
  try {
    return await timeLimit(timeout, async (signal) => {
      const res = await apiFetch('/api/web/signout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: '{}',
        signal,
      })
      // Only the box's own answers count: { ok: true }, or its 401 { error: 'unauthorized' }.
      const body = await readBody(res)
      if (res.status === 200 && body && body.ok === true) return 'told'
      if (res.status === 401 && body && body.error === 'unauthorized') return 'told'
      return 'notTold'
    })
  } catch {
    return 'notTold'
  }
}

/** GET a file as a Blob, with the filename the server suggested (card #287). */
export async function getFile(path) {
  const res = await check(await apiFetch(path))
  return { blob: await res.blob(), filename: res.headers.get('content-disposition') || '' }
}

export async function post(path, body = {}, { signal } = {}) {
  const res = await check(
    await apiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  )
  return readBody(res)
}

/** Upload one File to workspace/uploads. Resolves to the stored relative path. */
export async function upload(file) {
  const res = await check(
    await apiFetch('/api/web/files/upload?name=' + encodeURIComponent(file.name), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Havn-Web': '1' },
      body: file,
    })
  )
  const body = await readBody(res)
  return body && body.path
}

/**
 * Send one File as the raw body to an upload route (project files, the
 * Claude import, card #280). Resolves to the JSON answer.
 */
export async function sendFile(path, file) {
  const res = await check(
    await apiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Havn-Web': '1', Accept: 'application/json' },
      body: file,
    })
  )
  return readBody(res)
}

/**
 * Send a dictated recording to the box (card #252). Resolves to the words it
 * heard. The box deletes the recording once it has the words.
 */
export async function transcribe(blob) {
  const res = await check(
    await apiFetch('/api/web/dictation', {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'audio/webm', 'X-Havn-Web': '1', Accept: 'application/json' },
      body: blob,
    })
  )
  const body = await readBody(res)
  return (body && body.text) || ''
}

/**
 * Start a voice call in a conversation (card #248): the browser's WebRTC
 * offer goes to the box, which creates the session. Resolves to { sessionId, sdp }.
 */
export async function startVoiceCall(conversationId, sdp, voice) {
  return post('/api/web/conversations/' + encodeURIComponent(conversationId) + '/voice', voice ? { sdp, voice } : { sdp })
}

/**
 * End a voice call. `wait` holds the answer until the transcript is in the
 * chat. `keepalive` lets the request outlive the page (it is closing).
 */
export async function endVoiceCall(sessionId, { wait = false, keepalive = false } = {}) {
  const res = await apiFetch('/api/web/voice/end', {
    method: 'POST',
    keepalive,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ sessionId, wait }),
  })
  if (keepalive) return null
  await check(res)
  return readBody(res)
}

/** Whether a voice call is still open on the box: { finished, added }. */
export async function voiceCallStatus(sessionId) {
  return get('/api/web/voice/calls/' + encodeURIComponent(sessionId))
}

/**
 * Exchange a one-time link token for a session cookie. Never triggers the
 * signed-out handler. Browser only: the iPhone app exchanges its link natively.
 * `timeout` as for get(): a box that never answers rejects with a TypeError.
 */
export async function exchange(token, { timeout = 0 } = {}) {
  const run = async (signal) => {
    const res = await fetch('/api/web/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
      ...(signal ? { signal } : {}),
    })
    return res.ok
  }
  return timeout ? timeLimit(timeout, run) : run(null)
}

/**
 * Read a server-sent-events response, calling onEvent(name, payload) for each
 * event. Stops after an event for which isLast(name) is true, and resolves to
 * true then; false when the stream was cut off first.
 */
async function readEvents(res, onEvent, isLast) {
  if (!res.body) return false
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let finished = false

  const dispatch = (block) => {
    let name = 'message'
    const data = []
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon < 0 ? line : line.slice(0, colon)
      let value = colon < 0 ? '' : line.slice(colon + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'event') name = value
      else if (field === 'data') data.push(value)
    }
    if (!data.length) return
    let payload
    try {
      payload = JSON.parse(data.join('\n'))
    } catch {
      return
    }
    if (isLast(name)) finished = true
    onEvent(name, payload)
  }

  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n')
      let cut
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        dispatch(buffer.slice(0, cut))
        buffer = buffer.slice(cut + 2)
        if (finished) break
      }
      if (finished) break
    }
  } catch {
    // Connection dropped. The turn keeps running on the box and is stored.
  } finally {
    if (finished) reader.cancel().catch(() => {})
  }
  if (!finished && buffer.trim()) dispatch(buffer)
  return finished
}

/** One turn's events, to the matching handler. */
function turnEvent(handlers, name, payload) {
  switch (name) {
    case 'start':
      // A message's turn has started: the one this send made, or, when
      // following, each waiting message in turn. Names it, never its words.
      if (payload.item) handlers.onStart?.(payload.item)
      break
    case 'user':
      // The owner's message, as stored.
      if (payload.message) handlers.onUser?.(payload.message)
      break
    case 'queued':
      handlers.onQueued?.(payload.ahead || 0)
      break
    case 'delta':
      handlers.onDelta?.(payload.text || '')
      break
    case 'reset':
      // The reply restarted (a retry): replace what was shown so far.
      handlers.onReset?.(payload.text || '')
      break
    case 'tool':
      handlers.onTool?.(payload.tool || '', payload.status || '')
      break
    case 'reply':
      if (payload.message) handlers.onReply?.(payload.message)
      break
    case 'dropped':
      // The command removed the owner's message (it held a key).
      handlers.onDropped?.()
      break
    case 'done':
      handlers.onDone?.(payload)
      break
    case 'paused':
      // The AI limit was reached: the box says when it resumes.
      handlers.onPaused?.(payload.text || '')
      break
    case 'error':
      handlers.onError?.(payload.message || '')
      break
    case 'idle':
      handlers.onIdle?.()
      break
  }
}

/**
 * Send a chat message and read the reply as server-sent events. EventSource
 * cannot POST, so this parses the stream from fetch. handlers: onUser,
 * onQueued, onDelta, onReset, onTool, onReply, onDropped, onDone, onPaused,
 * onError, and onItem. A slash command answers with reply events (one stored
 * message each), and dropped when it removed the owner's message (a pasted key).
 *
 * A message sent while a reply is in progress is not answered here: the box
 * keeps it in the conversation's queue and says so with JSON, which goes to
 * onItem(item) (card #250). extra.clientId names the message, so sending it
 * again finds the same one instead of a second copy.
 *
 * Resolves to true when a terminal event (or the queued answer) arrived,
 * false when the stream was cut off.
 */
export async function streamChat(conversationId, text, handlers, extra = {}) {
  const res = await check(
    await apiFetch('/api/web/conversations/' + encodeURIComponent(conversationId) + '/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      // extra: { attachments: [upload paths], pastes: [text] } (card #249), clientId (card #250)
      body: JSON.stringify({ text, ...extra }),
    })
  )
  if ((res.headers.get('content-type') || '').includes('application/json')) {
    const body = await readBody(res)
    if (body && body.item) handlers.onItem?.(body.item)
    return true
  }
  return readEvents(res, (name, payload) => turnEvent(handlers, name, payload), (name) => name === 'done' || name === 'paused' || name === 'error')
}

/**
 * Follow a conversation: the reply in progress (what it has said so far, then
 * live), then each waiting message as it starts (onStart), until nothing is
 * left (onIdle). Resolves to true when it reached the end, false when the
 * connection dropped or `signal` aborted it.
 */
export async function follow(conversationId, handlers, signal) {
  let res
  try {
    res = await check(
      await apiFetch('/api/web/conversations/' + encodeURIComponent(conversationId) + '/stream', {
        headers: { Accept: 'text/event-stream' },
        signal,
      })
    )
  } catch (err) {
    if (err instanceof ApiError) throw err
    return false
  }
  return readEvents(res, (name, payload) => turnEvent(handlers, name, payload), (name) => name === 'idle')
}

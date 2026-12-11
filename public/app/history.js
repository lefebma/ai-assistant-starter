import { formatClock } from './general.js'
// Recalling what the owner already sent (card #309). Pure rules, no DOM: the
// page feeds in the box's text and cursor and gets back the text to show.

export const MAX_HISTORY = 50

const CLICK_PREFIX = '[button_click]: '
// A pending key is never kept for recall, even though the box deletes it.
const SECRET = /^\/secret(?:@\S+)?(?:\s|$)/i

const keep = (text) => {
  const t = typeof text === 'string' ? text : ''
  return t.trim() !== '' && !t.startsWith(CLICK_PREFIX) && !SECRET.test(t.trim())
}

/**
 * The owner's own sent messages, oldest first: what the chat holds plus what
 * still waits in the queue. Replies, button answers, voice-call transcripts
 * and /secret are left out; so is a repeat of the one before it.
 */
export function historyFrom(messages, queue) {
  const out = []
  const add = (text) => {
    if (!keep(text) || out[out.length - 1] === text) return
    out.push(text)
  }
  for (const m of messages || []) if (m && m.role === 'user' && !m.voice) add(m.content)
  for (const q of queue || []) if (q) add(q.text)
  return out.slice(-MAX_HISTORY)
}

const atFirstLine = (value, start) => !value.slice(0, start).includes('\n')
const atLastLine = (value, end) => !value.slice(end).includes('\n')

/**
 * Up/Down recall over a history array. `up` and `down` return the text to put
 * in the box, or null when the key should do its normal job (move the cursor).
 */
export function createRecall() {
  let index = null // position in the history while recalling
  let draft = '' // what was typed before the first Up
  let shown = '' // the recalled text now in the box

  return {
    up(value, start, end, history) {
      if (start !== end || !history.length) return null
      if (index === null) {
        if (value !== '' && !atFirstLine(value, start)) return null
        draft = value
        index = history.length - 1
      } else {
        if (!atFirstLine(value, start)) return null
        if (index > 0) index -= 1
      }
      shown = history[index]
      return shown
    },
    down(value, start, end, history) {
      if (index === null || start !== end || !atLastLine(value, end)) return null
      if (index + 1 < history.length) {
        index += 1
        shown = history[index]
        return shown
      }
      index = null
      shown = ''
      return draft
    },
    /** The box changed by hand: a recalled message that was edited is a new draft. */
    edited(value) {
      if (index !== null && value !== shown) index = null
    },
    reset() {
      index = null
      draft = ''
      shown = ''
    },
  }
}

/** The copy button's words. */
export const copyLabel = (copied) => (copied ? 'Copied' : 'Copy')

/**
 * When a message was sent. Within a week: the date and time ("Dec 9, 3:42 PM").
 * `h24` true or false forces a 24 or 12 hour clock (Settings > General); unset follows the browser.
 * Older: how many weeks or months ago ("2 weeks ago", "3 months ago").
 */
export function sentLabel(ms, now = Date.now(), h24) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const days = (now - ms) / 86400000
  if (days < 7) {
    const d = new Date(ms)
    const date = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    const time = formatClock(d, h24)
    return date + ', ' + time
  }
  const months = Math.floor(days / 30)
  if (months >= 1) return months + (months === 1 ? ' month ago' : ' months ago')
  const weeks = Math.floor(days / 7)
  return weeks + (weeks === 1 ? ' week ago' : ' weeks ago')
}

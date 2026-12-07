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

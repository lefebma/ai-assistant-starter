// Settings as a two-pane window, like the macOS Settings app: a list of pages
// on the left, the chosen page on the right. Pure rules, no DOM, so tests can
// import them. A page is one <section data-page> in the dialog; a section the
// page hides (hidden attribute: not available for this chat or not needed now)
// is left out of the list.

/** Sidebar order, and each page's label and icon tint. Pages not listed go last, in markup order. */
export const PAGES = [
  { id: 'general', label: 'General', tint: 'gray' },
  { id: 'connections', label: 'Connections', tint: 'blue' },
  { id: 'appearance', label: 'Appearance', tint: 'slate' },
  { id: 'proactive', label: 'Proactive messages', tint: 'orange' },
  { id: 'usage', label: 'Voice usage', tint: 'green' },
  { id: 'export', label: 'Export', tint: 'purple' },
  { id: 'devices', label: 'Signed-in devices', tint: 'teal' },
  { id: 'update', label: 'Update', tint: 'red' },
]

/**
 * The sidebar entries for the pages that are shown, in PAGES order.
 * `pages` is [{ id, label }] in markup order, already filtered to visible ones.
 */
export function navItems(pages) {
  const rank = (id) => {
    const i = PAGES.findIndex((p) => p.id === id)
    return i === -1 ? PAGES.length : i
  }
  return pages
    .map((p, i) => ({ ...p, i }))
    .sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i)
    .map(({ id, label }) => {
      const known = PAGES.find((p) => p.id === id)
      return { id, label: (known && known.label) || label || id, tint: (known && known.tint) || 'slate' }
    })
}

/** The page to show: the one asked for if it is in the list, else the current one, else the first. */
export function pickPage(items, current, wanted) {
  const ids = items.map((i) => i.id)
  if (wanted && ids.includes(wanted)) return wanted
  if (current && ids.includes(current)) return current
  return ids[0] || ''
}

/** Up/Down (Left/Right when the list is a row on a narrow screen) and Home/End; returns the id to move to, or null. */
export function stepPage(items, current, key) {
  const ids = items.map((i) => i.id)
  if (!ids.length) return null
  const at = Math.max(0, ids.indexOf(current))
  if (key === 'ArrowDown' || key === 'ArrowRight') return ids[Math.min(ids.length - 1, at + 1)]
  if (key === 'ArrowUp' || key === 'ArrowLeft') return ids[Math.max(0, at - 1)]
  if (key === 'Home') return ids[0]
  if (key === 'End') return ids[ids.length - 1]
  return null
}

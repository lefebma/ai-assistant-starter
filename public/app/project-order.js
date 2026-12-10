// Order of the projects in the left list. General stays first. With the
// setting on, projects with chats follow, the one with the most recently
// active chat on top; projects without chats keep their usual order below.
// With it off the list keeps the server's order. Pure, no DOM, so tests can
// import it.

export const STORAGE_KEY = 'project-order-recent'

/** On unless the owner turned it off. */
export function loadEnabled(storage) {
  try {
    return storage.getItem(STORAGE_KEY) !== '0'
  } catch {
    return true
  }
}

export function saveEnabled(storage, on) {
  try {
    storage.setItem(STORAGE_KEY, on ? '1' : '0')
  } catch {
    /* private mode */
  }
}

/** projects: [{ id }], conversations: [{ projectId, updatedAt, createdAt }]. Returns a new array. */
export function orderProjects(projects, conversations, enabled) {
  if (!enabled) return projects.slice()
  const newest = new Map()
  for (const c of conversations) {
    const t = c.updatedAt || c.createdAt || 0
    if (t > (newest.get(c.projectId) || 0)) newest.set(c.projectId, t)
  }
  const rank = (p) => (p.id === '' ? Infinity : newest.get(p.id) || 0)
  return projects
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(b.p) - rank(a.p) || a.i - b.i)
    .map((x) => x.p)
}

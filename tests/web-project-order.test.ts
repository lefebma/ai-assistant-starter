/** The project list moves the most recently active project to the top, and Settings can turn that off. */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error plain ES module shipped to the browser, no type declarations
import { orderProjects, loadEnabled, saveEnabled, STORAGE_KEY } from '../public/app/project-order.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const projects = [{ id: '' }, { id: 'a' }, { id: 'b' }, { id: 'c' }]
const ids = (l: { id: string }[]) => l.map((p) => p.id)

function memory(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial))
  return { getItem: (k: string) => (m.has(k) ? m.get(k)! : null), setItem: (k: string, v: string) => void m.set(k, v) }
}

describe('orderProjects', () => {
  it('puts the project with the latest activity first, after General', () => {
    const convs = [
      { projectId: 'a', createdAt: 100, updatedAt: 900 },
      { projectId: 'b', createdAt: 500, updatedAt: 500 },
    ]
    expect(ids(orderProjects(projects, convs, true))).toEqual(['', 'a', 'b', 'c'])
  })
  it('an old chat that gets a new message moves its project up', () => {
    const convs = [
      { projectId: 'a', createdAt: 100, updatedAt: 100 },
      { projectId: 'b', createdAt: 500, updatedAt: 500 },
    ]
    expect(ids(orderProjects(projects, convs, true))).toEqual(['', 'b', 'a', 'c'])
    convs[0].updatedAt = 1000
    expect(ids(orderProjects(projects, convs, true))).toEqual(['', 'a', 'b', 'c'])
  })
  it('keeps the server order when turned off', () => {
    const convs = [{ projectId: 'c', createdAt: 1, updatedAt: 999 }]
    expect(ids(orderProjects(projects, convs, false))).toEqual(['', 'a', 'b', 'c'])
  })
  it('does not change the input', () => {
    const copy = projects.slice()
    orderProjects(projects, [{ projectId: 'c', updatedAt: 5 }], true)
    expect(projects).toEqual(copy)
  })
})

describe('setting', () => {
  it('is on by default and remembers off', () => {
    const s = memory()
    expect(loadEnabled(s)).toBe(true)
    saveEnabled(s, false)
    expect(s.getItem(STORAGE_KEY)).toBe('0')
    expect(loadEnabled(s)).toBe(false)
    saveEnabled(s, true)
    expect(loadEnabled(s)).toBe(true)
  })
  it('survives a storage that throws', () => {
    const bad = { getItem: () => { throw new Error('x') }, setItem: () => { throw new Error('x') } }
    expect(loadEnabled(bad)).toBe(true)
    expect(() => saveEnabled(bad, false)).not.toThrow()
  })
})

describe('page wiring', () => {
  it('has the toggle in Appearance and the app uses the shared ordering', () => {
    const html = readFileSync(join(root, 'public/app/index.html'), 'utf8')
    const js = readFileSync(join(root, 'public/app/app.js'), 'utf8')
    expect(html).toMatch(/id="project-order-toggle"/)
    expect(js).toMatch(/from '\.\/project-order\.js'/)
    expect(js).toMatch(/orderProjects\(state\.projects, state\.conversations, projectOrderOn\)/)
  })
})

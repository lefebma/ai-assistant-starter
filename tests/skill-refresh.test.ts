/**
 * An update refreshes an installed skill only when nobody edited it. Skills
 * were never refreshed at all before, so a correction to one reached new
 * installs only: havn-test kept telling its owner that the starting address
 * stays on the machine, after the release that corrected it.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { recordCurrent } from '../scripts/update-skill-history.js'
import { applyPlan } from '../src/setup/execute.js'
import { buildSkillPlan, type Answers } from '../src/setup/plan.js'
import { listSkillFiles, refreshUneditedSkills, type SkillHistory } from '../src/skills/refresh.js'
import { ALWAYS_ON_SKILLS } from '../src/skills/sync.js'
import { matchTemplate } from '../src/skills/template-match.js'

const REPO = resolve(import.meta.dirname, '..')
const HISTORY = JSON.parse(readFileSync(join(REPO, 'templates', 'skill-history.json'), 'utf-8')) as SkillHistory
const OWNER = 'Mary Ann Lee'

const made: string[] = []
afterEach(() => {
  while (made.length) rmSync(made.pop()!, { recursive: true, force: true })
})

function answers(root: string): Answers {
  return {
    ownerName: OWNER,
    assistantName: 'Avery',
    timezone: 'America/New_York',
    city: 'New York',
    platform: 'Telegram',
    engine: 'subscription',
    personalityVibe: 'Plain.',
    ownerBio: 'Runs a "small" bakery, two shops.',
    emailProvider: 'Skip for now',
    emailAddress: '',
    gmailAddress: 'first@example.com',
    gmailAddress2: 'second@example.com',
    outlookAddress: 'third@example.com',
    outlookAddress2: 'fourth@example.com',
    emailSignature: 'M',
    latitude: '40.7',
    longitude: '-74.0',
    tempUnit: 'fahrenheit',
    skills: { webResearch: true, apollo: true, antilibrary: true, notion: true, kanbanzone: true, wordpress: true },
    keys: { obsidianVaultPath: '/vault/My Notes', wpSiteUrl: 'https://site.example', wpUsername: 'mary' },
    projectPath: root.replace(/\\/g, '/'),
  }
}

/** Put one shipped version of every skill in templates/, the newest by default. */
function writeTemplates(root: string, pick: (count: number) => number = (n) => n - 1): void {
  rmSync(join(root, 'templates', 'skills'), { recursive: true, force: true })
  for (const [id, versions] of Object.entries(HISTORY.skills)) {
    for (const [file, text] of Object.entries(versions[pick(versions.length)])) {
      const path = join(root, 'templates', 'skills', id, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, HISTORY.texts[text])
    }
  }
}

/** A box set up by the real setup plan from that version of the templates. */
function install(pick?: (count: number) => number): string {
  const root = mkdtempSync(join(tmpdir(), 'skill-refresh-'))
  made.push(root)
  writeTemplates(root, pick)
  const plan = buildSkillPlan(answers(root), root).filter(
    (a) => (a.type === 'copy' && a.to.startsWith('skills/')) || (a.type === 'edit' && a.file.startsWith('skills/'))
  )
  applyPlan(plan, root)
  // The rest of the always-on skills arrive on first boot (syncAlwaysOnSkills,
  // which only works on the real project folder).
  for (const id of ALWAYS_ON_SKILLS) {
    const to = join(root, 'skills', id)
    if (existsSync(to)) continue
    cpSync(join(root, 'templates', 'skills', id), to, { recursive: true })
    for (const file of listSkillFiles(to)) {
      const text = readFileSync(join(to, file), 'utf-8')
      writeFileSync(join(to, file), text.replaceAll('{{OWNER_NAME}}', OWNER).replaceAll('{{PROJECT_PATH}}', answers(root).projectPath))
    }
  }
  return root
}

/** The release arrives: today's templates and history, skills/ untouched. */
function update(root: string): void {
  rmSync(join(root, 'templates'), { recursive: true, force: true })
  cpSync(join(REPO, 'templates', 'skills'), join(root, 'templates', 'skills'), { recursive: true })
  cpSync(join(REPO, 'templates', 'skill-history.json'), join(root, 'templates', 'skill-history.json'))
}

const refresh = (root: string) => refreshUneditedSkills({ root, ownerName: OWNER })
const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf-8').replace(/\r\n/g, '\n')
const oldest = (): number => 0

describe('the recorded history', () => {
  it('holds every skill as it ships today (npm run skill-history after changing one)', () => {
    const copy = JSON.parse(JSON.stringify(HISTORY)) as SkillHistory
    expect(recordCurrent(copy, join(REPO, 'templates', 'skills'))).toEqual([])
  })
})

describe('a skill nobody edited', () => {
  const most = Math.max(...Object.values(HISTORY.skills).map((v) => v.length))
  for (let n = 0; n < most; n++) {
    it(`ends up as a fresh install would have it, from shipped version ${n + 1}`, () => {
      const root = install((count) => Math.min(n, count - 1))
      update(root)
      const result = refresh(root)
      expect(result.errors).toEqual([])
      expect(result.edited).toEqual([])
      // The first weather skill held coordinates; today's wants a line setup writes.
      expect(result.needSetup).toEqual(n === 0 ? ['weather'] : [])

      const fresh = install()
      const ids = readdirSync(join(root, 'skills')).sort()
      expect(ids).toEqual(readdirSync(join(fresh, 'skills')).sort())
      expect(ids).toContain('gmail-secondary')
      for (const id of ids) {
        const files = listSkillFiles(join(fresh, 'skills', id))
        expect(listSkillFiles(join(root, 'skills', id))).toEqual(files)
        if (!result.refreshed.includes(id)) continue
        for (const file of files) {
          // Setup leaves some placeholders in as they are; a refresh fills them.
          const expected = read(fresh, `skills/${id}/${file}`)
            .replaceAll('{{OWNER_NAME}}', OWNER)
            .replaceAll('{{PROJECT_PATH}}', fresh.replace(/\\/g, '/'))
            .replaceAll(fresh.replace(/\\/g, '/'), root.replace(/\\/g, '/'))
          expect(read(root, `skills/${id}/${file}`), `${id}/${file}`).toBe(expected)
        }
      }
      expect(refresh(root).refreshed).toEqual([])
    })
  }

  it('gets the corrected starting-address wording, and the old copy is kept', () => {
    const root = install(oldest)
    update(root)
    expect(read(root, 'skills/proactive/SKILL.md')).not.toContain('Google Maps')
    expect(refresh(root).refreshed).toContain('proactive')
    expect(read(root, 'skills/proactive/SKILL.md')).toContain('Google Maps')
    expect(read(root, 'store/skill-backups/proactive/SKILL.md')).not.toContain('Google Maps')
  })

  it('keeps files the owner added next to it', () => {
    const root = install(oldest)
    writeFileSync(join(root, 'skills', 'proactive', 'my-notes.md'), 'mine')
    update(root)
    expect(refresh(root).refreshed).toContain('proactive')
    expect(read(root, 'skills/proactive/my-notes.md')).toBe('mine')
  })

  it('is recognised through the old folder of a box that moved', () => {
    const root = install(oldest)
    const link = `${root}-old`
    made.push(link)
    symlinkSync(root, link, 'junction')
    const path = join(root, 'skills', 'proactive', 'SKILL.md')
    const slashed = (p: string): string => p.replace(/\\/g, '/')
    for (const f of ['SKILL.md', 'manifest.json']) {
      const p = join(root, 'skills', 'proactive', f)
      writeFileSync(p, readFileSync(p, 'utf-8').replaceAll(slashed(root), slashed(link)))
    }
    expect(readFileSync(path, 'utf-8')).toContain(slashed(link))
    update(root)
    expect(refresh(root).refreshed).toContain('proactive')
    expect(readFileSync(path, 'utf-8')).not.toContain(slashed(link))
  })
})

describe('a skill the owner edited', () => {
  function edited(change: (dir: string) => void, id = 'proactive'): void {
    const root = install(oldest)
    const dir = join(root, 'skills', id)
    change(dir)
    const before = Object.fromEntries(listSkillFiles(dir).map((f) => [f, readFileSync(join(dir, f), 'utf-8')]))
    update(root)
    const result = refresh(root)
    expect(result.refreshed).not.toContain(id)
    expect(result.edited).toContain(id)
    expect(Object.fromEntries(listSkillFiles(dir).map((f) => [f, readFileSync(join(dir, f), 'utf-8')]))).toEqual(before)
    expect(existsSync(join(root, 'store', 'skill-backups', id))).toBe(false)
  }
  const rewrite = (file: string, from: string | RegExp, to: string) => (dir: string): void => {
    const text = readFileSync(join(dir, file), 'utf-8')
    const next = text.replace(from, to)
    expect(next).not.toBe(text)
    writeFileSync(join(dir, file), next)
  }

  it('is left alone after one added line', () => edited(rewrite('SKILL.md', /$/, 'Always be brief.\n')))
  it('is left alone after one changed letter', () => edited(rewrite('SKILL.md', 'Before', 'before')))
  it('is left alone when switched off in its manifest', () =>
    edited((dir) => {
      const path = join(dir, 'manifest.json')
      writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf-8')), enabled: false }, null, 2))
    }))
  it('is left alone when a file was deleted', () => edited((dir) => rmSync(join(dir, 'SKILL.md'))))
  it('is left alone when a command points somewhere else', () =>
    edited(rewrite('SKILL.md', /node \S+\/dist/, 'node /somewhere/else/dist')))
  it('is left alone when one of several addresses was changed', () =>
    edited(rewrite('SKILL.md', 'first@example.com', 'other@example.com'), 'gmail'))

  it('does not stop the others, and a skill of their own is never considered', () => {
    const root = install(oldest)
    writeFileSync(join(root, 'skills', 'proactive', 'SKILL.md'), 'mine now')
    mkdirSync(join(root, 'skills', 'invoices'))
    writeFileSync(join(root, 'skills', 'invoices', 'SKILL.md'), 'my own skill')
    update(root)
    const result = refresh(root)
    expect(result.edited).toEqual(['proactive'])
    expect(result.refreshed).toContain('email-alerts')
    expect(read(root, 'skills/invoices/SKILL.md')).toBe('my own skill')
  })

  it('is left alone when it is a link to somewhere else', () => {
    const root = install(oldest)
    const elsewhere = `${root}-mine`
    made.push(elsewhere)
    cpSync(join(root, 'skills', 'proactive'), elsewhere, { recursive: true })
    rmSync(join(root, 'skills', 'proactive'), { recursive: true })
    symlinkSync(elsewhere, join(root, 'skills', 'proactive'), 'junction')
    const before = readFileSync(join(elsewhere, 'SKILL.md'), 'utf-8')
    update(root)
    expect(refresh(root).refreshed).not.toContain('proactive')
    expect(readFileSync(join(elsewhere, 'SKILL.md'), 'utf-8')).toBe(before)
  })
})

describe('when something is missing', () => {
  it('does nothing without a history file', () => {
    const root = install(oldest)
    update(root)
    rmSync(join(root, 'templates', 'skill-history.json'))
    expect(refresh(root)).toEqual({ refreshed: [], edited: [], needSetup: [], errors: [] })
  })

  it('puts every file back when a write fails halfway', () => {
    const root = install((n) => Math.min(2, n - 1))
    update(root)
    const dir = join(root, 'skills', 'wordsmith')
    const files = ['SKILL.md', 'manifest.json', 'wordsmith.mjs']
    const before = files.map((f) => readFileSync(join(dir, f), 'utf-8'))
    // A folder where the last file's temporary copy goes: the others are written first.
    mkdirSync(join(dir, 'wordsmith.mjs.refresh-tmp', 'x'), { recursive: true })
    const result = refresh(root)
    expect(result.refreshed).not.toContain('wordsmith')
    expect(result.errors.join()).toContain('wordsmith')
    expect(files.map((f) => readFileSync(join(dir, f), 'utf-8'))).toEqual(before)
  })
})

describe('matchTemplate', () => {
  const ctx = { ownerNames: ['Ann'], isThisInstall: (p: string) => p === '/box' }
  it('ignores line endings', () => expect(matchTemplate('a\n{{EMAIL_ADDRESS}}\n', 'a\r\nx@y.z\r\n', ctx)).toEqual({ EMAIL_ADDRESS: 'x@y.z' }))
  it('accepts a placeholder that was never filled, or blanked', () => {
    expect(matchTemplate('Hi {{OWNER_NAME}}.', 'Hi {{OWNER_NAME}}.', ctx)).toEqual({})
    expect(matchTemplate('Hi {{OWNER_NAME}}.', 'Hi .', ctx)).toEqual({})
  })
  it('refuses a name it does not know', () => expect(matchTemplate('Hi {{OWNER_NAME}}.', 'Hi Annie.', ctx)).toBeNull())
  it('refuses text after the end', () => expect(matchTemplate('Hi {{OWNER_NAME}}.', 'Hi Ann.!', ctx)).toBeNull())
  it('refuses text added to a file with nothing to fill in', () => {
    expect(matchTemplate('Plain.\n', 'Plain.\n', ctx)).toEqual({})
    expect(matchTemplate('Plain.\n', 'Plain.\nMine.\n', ctx)).toBeNull()
  })
  it('refuses another folder', () => expect(matchTemplate('cd {{PROJECT_PATH}}/x', 'cd /tmp/x', ctx)).toBeNull())
})

describe('boot', () => {
  it('refreshes after installing missing skills, and reloads the registry', () => {
    const index = readFileSync(join(REPO, 'src', 'index.ts'), 'utf-8')
    const call = index.indexOf('refreshUneditedSkills()')
    expect(call).toBeGreaterThan(index.indexOf('syncAlwaysOnSkills()'))
    expect(index.slice(call, call + 120)).toContain('reloadSkills()')
  })
})

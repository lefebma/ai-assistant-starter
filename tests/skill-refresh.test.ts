/**
 * An update refreshes an installed skill only when nobody edited it. Skills
 * were never refreshed at all before, so a correction to one reached new
 * installs only: havn-test kept telling its owner that the starting address
 * stays on the machine, after the release that corrected it.
 */
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { recordCurrent, recordVersion } from '../scripts/update-skill-history.js'
import { applyPlan } from '../src/setup/execute.js'
import { buildSkillPlan, type Answers } from '../src/setup/plan.js'
import { saveSetupAnswers } from '../src/setup/saved.js'
import { REFRESH_DELAY_MS, listSkillFiles, refreshUneditedSkills, type SkillHistory } from '../src/skills/refresh.js'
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
    ownerBio: 'Runs a "small" bakery.\nTwo shops, one van.',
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
    keys: { obsidianVaultPath: `${root.replace(/\\/g, '/')}/My Notes`, wpSiteUrl: 'https://site.example', wpUsername: 'mary' },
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
function install(pick?: (count: number) => number, change: Partial<Answers> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'skill-refresh-'))
  made.push(root)
  writeTemplates(root, pick)
  mkdirSync(join(root, 'My Notes'))
  const given = { ...answers(root), ...change }
  saveSetupAnswers(root, given, false)
  const plan = buildSkillPlan(given, root).filter(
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

  it('is refreshed when setup had no bio and no site to fill in', () => {
    const root = install(oldest, { ownerBio: '', keys: {}, city: '' })
    update(root)
    const result = refresh(root)
    expect(result.edited).toEqual([])
    expect(result.refreshed).toEqual(expect.arrayContaining(['web-research', 'wordpress']))
  })

  it.each([
    ['plain city', { city: 'St. Louis' }],
    ['city with brackets', { city: 'Victoria (BC)' }],
    ['no coordinates', { city: 'Washington, D.C.', latitude: '', longitude: '' }],
  ])('recognises unusual answers setup accepts: %s', (_, place) => {
    const odd = {
      ...place,
      gmailAddress: "o'brien@example.com",
      keys: { wpSiteUrl: 'bücher.example/?site=1', wpUsername: 'Mary Lee', obsidianVaultPath: '~/not made yet' },
    }
    // Version 2 of the weather skill is the first with a home line.
    const root = install((n) => Math.min(1, n - 1), odd)
    update(root)
    expect(refresh(root).edited).toEqual([])
  })

  it('recognises an install from before setup kept its answers', () => {
    const root = install(oldest, { ownerBio: '' })
    rmSync(join(root, 'store', 'setup-answers.json'))
    update(root)
    const result = refresh(root)
    expect(result.edited).toEqual([])
    expect(result.refreshed).toContain('gmail')
  })

  it('tries again after the backup itself could not be written', () => {
    const root = install(oldest)
    update(root)
    // A full backup and no journal: what a full disk or a crash leaves there.
    cpSync(join(root, 'skills', 'proactive'), join(root, 'store', 'skill-backups', 'proactive'), { recursive: true })
    expect(refresh(root).refreshed).toContain('proactive')
  })

  it.skipIf(process.platform === 'win32')('keeps the permissions each file had', () => {
    const root = install(oldest)
    const path = join(root, 'skills', 'proactive', 'SKILL.md')
    chmodSync(path, 0o664)
    update(root)
    refresh(root)
    expect(statSync(path).mode & 0o777).toBe(0o664)
  })

  describe('over several releases', () => {
    /** Ship made-up versions of one skill, one release at a time. */
    function shipped(root: string, versions: Array<Record<string, string>>): void {
      rmSync(join(root, 'templates'), { recursive: true, force: true })
      const history: SkillHistory = { version: 1, texts: {}, skills: {} }
      for (const files of versions) recordVersion(history, 'demo', files)
      for (const [file, text] of Object.entries(versions.at(-1)!)) {
        const path = join(root, 'templates', 'skills', 'demo', file)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, text)
      }
      writeFileSync(join(root, 'templates', 'skill-history.json'), JSON.stringify(history))
    }
    function box(): { root: string; dir: string } {
      const root = mkdtempSync(join(tmpdir(), 'skill-refresh-'))
      made.push(root)
      const dir = join(root, 'skills', 'demo')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'SKILL.md'), 'one')
      return { root, dir }
    }
    const v1 = { 'SKILL.md': 'one' }
    const v2 = { 'SKILL.md': 'one', 'references/a.md': 'a' }
    const v3 = { 'SKILL.md': 'three', 'references/a.md': 'a' }

    it('a release that only adds a file does not block the next', () => {
      const { root, dir } = box()
      shipped(root, [v1, v2])
      expect(refresh(root).refreshed).toEqual(['demo'])
      shipped(root, [v1, v2, v3])
      expect(refresh(root).refreshed).toEqual(['demo'])
      expect(readFileSync(join(dir, 'SKILL.md'), 'utf-8')).toBe('three')
    })

    it('one put back stays put back, with files added since still there', () => {
      const { root, dir } = box()
      shipped(root, [v1, v3])
      refresh(root)
      cpSync(join(root, 'store', 'skill-backups', 'demo'), dir, { recursive: true })
      shipped(root, [v1, v3, { 'SKILL.md': 'four' }])
      expect(refresh(root).edited).toEqual(['demo'])
      expect(readFileSync(join(dir, 'SKILL.md'), 'utf-8')).toBe('one')
    })

    it('adds nothing through a folder the owner linked, or over a file of theirs', () => {
      const { root, dir } = box()
      const elsewhere = `${root}-mine`
      made.push(elsewhere)
      mkdirSync(elsewhere)
      symlinkSync(elsewhere, join(dir, 'references'), 'junction')
      shipped(root, [v1, v3])
      expect(refresh(root).edited).toEqual(['demo'])
      expect(readdirSync(elsewhere)).toEqual([])
      rmSync(join(dir, 'references'), { recursive: true })
      writeFileSync(join(dir, 'references'), 'a file')
      expect(refresh(root)).toMatchObject({ edited: ['demo'], errors: [] })
    })
  })

  it('is recognised when CLAUDE.md no longer says the name setup was given', () => {
    const root = install(oldest)
    update(root)
    const result = refreshUneditedSkills({ root, ownerName: 'User' })
    expect(result.edited).toEqual([])
    expect(result.refreshed).toContain('exec-interview')
    expect(read(root, 'skills/exec-interview/SKILL.md')).toContain(OWNER)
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

  it('is left alone when a note was typed after the account', () =>
    edited(rewrite('SKILL.md', 'third@example.com', 'third@example.com (read only, never send)'), 'outlook'))
  it('is left alone when a sentence was added to the bio', () =>
    edited(rewrite('SKILL.md', 'one van.', 'one van. Prefers short answers.'), 'web-research'))

  it('stays on the old version when the owner puts that back', () => {
    const root = install(oldest)
    const old = read(root, 'skills/proactive/SKILL.md')
    update(root)
    expect(refresh(root).refreshed).toContain('proactive')
    cpSync(join(root, 'store', 'skill-backups', 'proactive'), join(root, 'skills', 'proactive'), { recursive: true })
    expect(refresh(root).refreshed).toEqual([])
    expect(read(root, 'skills/proactive/SKILL.md')).toBe(old)
  })

  it('never takes a copy they made themselves for ours', () => {
    const root = install(oldest)
    const mine = join(root, 'skills', 'proactive-secondary')
    cpSync(join(root, 'skills', 'proactive'), mine, { recursive: true })
    const before = readFileSync(join(mine, 'SKILL.md'), 'utf-8')
    update(root)
    const result = refresh(root)
    expect([...result.refreshed, ...result.edited]).not.toContain('proactive-secondary')
    expect(readFileSync(join(mine, 'SKILL.md'), 'utf-8')).toBe(before)
  })

  it('is left alone when the whole skills folder is a link', () => {
    const root = install(oldest)
    const elsewhere = `${root}-shared`
    made.push(elsewhere)
    cpSync(join(root, 'skills'), elsewhere, { recursive: true })
    rmSync(join(root, 'skills'), { recursive: true })
    symlinkSync(elsewhere, join(root, 'skills'), 'junction')
    update(root)
    expect(refresh(root).refreshed).toEqual([])
    expect(readFileSync(join(elsewhere, 'proactive', 'SKILL.md'), 'utf-8')).not.toContain('Google Maps')
  })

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
    const result = refreshUneditedSkills({
      root,
      ownerName: OWNER,
      write: (path, text) => {
        if (path.endsWith('wordsmith.mjs')) throw new Error('disk full')
        writeFileSync(path, text)
      },
    })
    expect(result.refreshed).not.toContain('wordsmith')
    expect(result.errors.join()).toContain('wordsmith')
    expect(files.map((f) => readFileSync(join(dir, f), 'utf-8'))).toEqual(before)
    // and the next start tries again
    expect(refresh(root).refreshed).toContain('wordsmith')
  })

  describe('after the machine died halfway', () => {
    function cutOff(): { root: string; skill: string } {
      const root = install(oldest)
      update(root)
      const journal = join(root, 'store', 'skill-backups', 'proactive.in-progress.json')
      let kept = ''
      refreshUneditedSkills({
        root,
        ownerName: OWNER,
        write: (path, text) => {
          if (existsSync(journal)) kept = readFileSync(journal, 'utf-8')
          writeFileSync(path, text)
        },
      })
      expect(kept).toContain('before')
      const skill = join(root, 'skills', 'proactive', 'SKILL.md')
      const manifest = join(root, 'skills', 'proactive', 'manifest.json')
      const { files } = JSON.parse(kept) as { files: Record<string, { before: string; after: string }> }
      // SKILL.md was written; manifest.json was next and is still the old one.
      const now = readFileSync(manifest, 'utf-8')
      files['manifest.json'] = { before: now, after: `${now} ` }
      writeFileSync(journal, JSON.stringify({ files }))
      // Written last, so a run that was cut off has none.
      rmSync(journal.replace('in-progress', 'done'))
      return { root, skill }
    }

    it('undoes the half that was written, then refreshes properly', () => {
      const { root, skill } = cutOff()
      expect(refresh(root).errors).toEqual([])
      expect(readFileSync(skill, 'utf-8')).toContain('Google Maps')
      expect(read(root, 'store/skill-backups/proactive/SKILL.md')).not.toContain('Google Maps')
      expect(existsSync(join(root, 'store', 'skill-backups', 'proactive.in-progress.json'))).toBe(false)
    })

    it('leaves it alone when someone changed it since', () => {
      const { root, skill } = cutOff()
      writeFileSync(skill, 'mine now')
      expect(refresh(root).edited).toContain('proactive')
      expect(readFileSync(skill, 'utf-8')).toBe('mine now')
    })
  })
})

describe('matchTemplate', () => {
  const ctx = { ownerNames: ['Ann'], known: {}, isFolder: () => false, isThisInstall: (p: string) => p === '/box' }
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
    expect(index.slice(call, call + 500)).toContain('reloadKeepingSwitches()')
    expect(index.slice(call, call + 1200)).toContain('}, REFRESH_DELAY_MS)')
  })

  it('waits until a hosted box has decided to keep the new version', () => {
    const root = readFileSync(join(REPO, 'deploy', 'root', 'havn-root.mjs'), 'utf-8')
    const giveUp = Number(/HEALTH_GIVE_UP_MS = ([\d_]+)/.exec(root)![1].replaceAll('_', ''))
    expect(REFRESH_DELAY_MS).toBeGreaterThan(giveUp + 60_000)
  })
})

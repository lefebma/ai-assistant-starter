import { describe, it, expect } from 'vitest'
import { setupLauncherFiles, installLauncherFiles, resolveAppName } from '../src/service/launcher.js'

describe('resolveAppName', () => {
  // The setup launcher is named at build time and the restart launcher at run
  // time. Nothing carried the name between them, so a Havn bundle shipped
  // "Setup Havn.command" next to "Restart AI Assistant.app".
  it('prefers an explicit APP_NAME from the environment', () => {
    expect(resolveAppName('Havn', 'Something Else')).toBe('Havn')
  })

  it('falls back to the name stamped in at build time', () => {
    expect(resolveAppName(undefined, 'Havn')).toBe('Havn')
  })

  it('trims the trailing newline a file read leaves behind', () => {
    // Otherwise the launcher becomes "Restart Havn\n.app".
    expect(resolveAppName(undefined, 'Havn\n')).toBe('Havn')
  })

  it('ignores blank values rather than producing an empty name', () => {
    expect(resolveAppName('', '  ')).toBe('AI Assistant')
  })

  it('defaults to the generic name when nothing is set', () => {
    expect(resolveAppName(undefined, undefined)).toBe('AI Assistant')
  })
})

describe('setupLauncherFiles on macOS', () => {
  const files = setupLauncherFiles('darwin', { appName: 'Havn' })
  const script = files.find((f) => f.path.endsWith('/Contents/MacOS/setup'))!
  const plist = files.find((f) => f.path.endsWith('/Contents/Info.plist'))!

  it('ships a Setup .app that opens the browser, not a Terminal .command (#215)', () => {
    expect(files.map((f) => f.path).sort()).toEqual([
      'Setup Havn.app/Contents/Info.plist',
      'Setup Havn.app/Contents/MacOS/setup',
    ])
    expect(script.content).toContain('dist/scripts/setup-web.js" --background')
    expect(script.content).not.toContain('setup.js"')
  })

  it('never scripts Terminal, so there is no automation consent prompt', () => {
    expect(script.content).not.toMatch(/Terminal/)
  })

  it('names its executable in the plist and marks it executable', () => {
    expect(plist.content).toContain('<string>setup</string>')
    expect(plist.content).toContain('com.havn.setup')
    expect(script.executable).toBe(true)
  })

  it('resolves the install folder from its own location', () => {
    // The installer decides where this lands, and the customer can move the
    // folder afterwards. Baking an absolute path in at build time breaks both.
    expect(script.content).toContain('dirname "$0")/../../..')
    expect(script.content).not.toMatch(/\/Users\/|\/Applications\//)
    expect(script.content).toContain('runtime/bin/node')
  })

  it('passes dialog text to osascript as an argument, never spliced in', () => {
    expect(script.content).toContain('item 1 of argv')
    expect(script.content).toContain('"$MSG"')
    expect(script.content).toMatch(/3\) MSG=.*already set up/)
    expect(script.content).toMatch(/4\) MSG=.*setup port/)
  })
})

describe('setupLauncherFiles on Windows', () => {
  const files = setupLauncherFiles('win32', { appName: 'Havn' })

  it('ships a double-clickable command file', () => {
    expect(files).toHaveLength(1)
    expect(files[0].path).toBe('Setup Havn.cmd')
  })

  it('starts the web setup in the background with the bundled runtime', () => {
    expect(files[0].content).toContain('%~dp0')
    expect(files[0].content).toContain('runtime\\node.exe')
    expect(files[0].content).toContain('setup-web.js" --background')
  })

  it('only keeps the window open when something went wrong', () => {
    // errorlevel N means "N or higher", so the specific codes come first.
    const c = files[0].content
    expect(c.indexOf('errorlevel 4')).toBeLessThan(c.indexOf('errorlevel 3'))
    expect(c.indexOf('errorlevel 3')).toBeLessThan(c.indexOf('errorlevel 1'))
    expect(c.match(/pause/gi)).toHaveLength(3)
  })

  it('exits with its own code for each outcome, so the Windows installer can tell them apart', () => {
    const c = files[0].content
    for (const code of ['exit /b 4', 'exit /b 3', 'exit /b 1']) expect(c).toContain(code)
    expect(c.trimEnd().endsWith('exit /b 0')).toBe(true)
  })
})

describe('setupLauncherFiles on Linux', () => {
  it('keeps the terminal wizard as an executable shell script', () => {
    const files = setupLauncherFiles('linux', { appName: 'Havn' })
    expect(files).toHaveLength(1)
    expect(files[0].path).toBe('setup-havn.sh')
    expect(files[0].executable).toBe(true)
  })
})

describe('installLauncherFiles (#123)', () => {
  const files = installLauncherFiles('win32', { appName: 'Havn' })
  const c = files[0]?.content ?? ''

  it('gives the Windows bundle a double-click installer named for the product', () => {
    expect(files).toHaveLength(1)
    expect(files[0].path).toBe('Install Havn.cmd')
  })

  it('runs install.mjs with the bundled runtime and opens the web setup', () => {
    expect(c).toContain('"%HERE%runtime\\node.exe" "%HERE%install.mjs"')
    expect(c).toContain('--open-setup')
  })

  it('installs into a folder named for the product in the user profile', () => {
    expect(c).toContain('--dir "%USERPROFILE%\\Havn"')
  })

  it('checks for the runtime first, so a copy run from inside the zip says to extract', () => {
    expect(c.indexOf('if not exist "%HERE%runtime\\node.exe"')).toBeGreaterThan(-1)
    expect(c.indexOf('if not exist')).toBeLessThan(c.indexOf('install.mjs'))
    expect(c).toContain('Extract All')
  })

  it('never puts a closing parenthesis inside a block, which would end it early', () => {
    // Text inside if ( ... ) blocks: a stray ")" there ends the block in cmd.
    const blocks = c.split('\n').filter((l) => l.startsWith('  '))
    for (const line of blocks) expect(line).not.toContain(')')
  })

  it('adds nothing when setup already said what happened, and pauses on a failed install', () => {
    // install.mjs exits 2 after "Setup <App>.cmd" ran with its own message;
    // errorlevel N means N or higher, so 2 is tested before 1.
    expect(c).toContain('if "%RC%"=="2" exit /b 0')
    expect(c.indexOf('"%RC%"=="2"')).toBeLessThan(c.indexOf('Setup is open'))
  })

  it('treats every code but 0 and 2 as a failure, so a crash never reads as success', () => {
    // "if errorlevel N" is N or higher; a crash code like 9 or a negative one
    // must not fall through to "Setup is open".
    expect(c).not.toMatch(/if errorlevel/i)
    expect(c).toContain('set "RC=%ERRORLEVEL%"')
    expect(c).toContain('if not "%RC%"=="0" (')
    expect(c.indexOf('if not "%RC%"=="0"')).toBeLessThan(c.indexOf('Setup is open'))
  })

  it('quotes the install folder when it prints it, so & in a user name is not run', () => {
    expect(c).toContain('installed in "%USERPROFILE%\\Havn"')
  })

  it('reads its own folder once, before the cd changes what %~dp0 means', () => {
    expect(c.indexOf('set "HERE=%~dp0"')).toBeLessThan(c.indexOf('cd /d'))
    expect(c.split('%~dp0')).toHaveLength(2)
  })

  it('is Windows only: macOS has the .pkg, Linux the terminal', () => {
    expect(installLauncherFiles('darwin', { appName: 'Havn' })).toEqual([])
    expect(installLauncherFiles('linux', { appName: 'Havn' })).toEqual([])
  })
})

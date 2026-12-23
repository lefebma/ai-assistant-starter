/**
 * Web routes for file sources other than the local folder. Today that is
 * Google Drive, read only, and only for the main chat: any other signed-in
 * chat gets the same 404 as a route that does not exist. Logs carry counts
 * only (drive.ts logs them); no id, name or account is written here.
 */
import { createReadStream, statSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { pipeline } from 'node:stream'
import { logger } from '../logger.js'
import { REVIEW_LINK } from '../config.js'
import { registerWebRoutes, type WebRoute } from './http.js'
import { sendJson, sendError, readJsonCapped, BodyError } from './respond.js'
import { isMainChat } from './file-access.js'
import { kindFromMime, rawHeaders, type FileKind } from './file-kind.js'
import {
  DRIVE_ID, DriveFailure, PICKER_SHARED_DRIVES, PICKER_SHARED_WITH_ME, driveAccounts, driveConnectMode, fetchFile, getFile, listFolder,
  listSharedDrives, listSharedWithMe, listSubfolders, resetDriveAccounts, type DriveDeps, type DriveEntry, type DriveError,
} from './drive.js'
import { cleanFolders, getScope, isWithinScope, learn, setScope, type ScopeFolder } from './drive-scope.js'
import { getConnectFlow } from '../connect/instance.js'

const STATUS: Record<DriveError, number> = { not_connected: 409, reconnect: 409, not_found: 404, too_large: 413, unavailable: 503 }

/** The gog command a box without the relay shows for connecting Drive. */
const GOG_CONNECT_COMMAND =
  'gog auth add <your Gmail address> --services gmail,calendar,drive --drive-scope readonly --gmail-scope send --extra-scopes https://www.googleapis.com/auth/gmail.modify'

let testDeps: DriveDeps | undefined

/** Test hook: the Drive dependencies every route uses. Pass null to restore the real ones. */
export function setDriveDepsForTests(deps: DriveDeps | null): void {
  testDeps = deps ?? undefined
}

function fail(res: ServerResponse, err: unknown): void {
  const code: DriveError = err instanceof DriveFailure ? err.code : 'unavailable'
  sendError(res, STATUS[code], code)
}

type Ctx = Parameters<WebRoute['handler']>[0]

interface Source {
  prefix: string
  list(ctx: Ctx): Promise<void>
  raw(ctx: Ctx): Promise<void>
}

/** The account a request names, when this box has it connected. Null otherwise. */
async function knownAccount(raw: string): Promise<string | null> {
  const found = (await driveAccounts(testDeps)).find((a) => a.account.toLowerCase() === raw.toLowerCase())
  return found ? found.account : null
}

const withKind = (entries: DriveEntry[]) => entries.map((e) => ({ ...e, kind: (e.isDir ? 'other' : kindFromMime(e.mimeType).kind) as FileKind }))

/** The chosen folders as the top level of the panel, so what is shown is exactly what was picked. */
const scopeEntries = (folders: ScopeFolder[]): DriveEntry[] =>
  folders.map((f) => ({ id: f.id, name: f.name, isDir: true, mimeType: 'application/vnd.google-apps.folder' }))

const drive: Source = {
  prefix: 'drive',
  async list(ctx) {
    try {
      const q = ctx.url.searchParams
      const account = await knownAccount(q.get('account') ?? '')
      if (!account) throw new DriveFailure('not_connected')
      const folder = q.get('folder') ?? ''
      const scope = getScope(account)
      // Nothing chosen: nothing shown, and the page asks the owner to choose.
      if (!scope.length) return sendJson(ctx.res, 200, { entries: [], nextPage: null, needsSelection: true })
      // The top level is the chosen folders themselves.
      if (!folder) return sendJson(ctx.res, 200, { entries: withKind(scopeEntries(scope)), nextPage: null, needsSelection: false })
      if (!DRIVE_ID.test(folder) || folder === 'root') throw new DriveFailure('not_found')
      if (!(await isWithinScope(account, folder, testDeps))) throw new DriveFailure('not_found')
      const page = q.get('page')
      const { entries, nextPage } = await listFolder(account, folder, page || undefined, testDeps)
      learn(account, entries.map((e) => e.id))
      sendJson(ctx.res, 200, { entries: withKind(entries), nextPage, needsSelection: false })
    } catch (err) {
      fail(ctx.res, err)
    }
  },
  async raw(ctx) {
    const { res } = ctx
    let file: Awaited<ReturnType<typeof fetchFile>>
    try {
      const account = await knownAccount(ctx.url.searchParams.get('account') ?? '')
      if (!account) throw new DriveFailure('not_connected')
      const id = ctx.url.searchParams.get('id') ?? ''
      // Outside the chosen folders is "not found", the same as an id that does not exist.
      if (!(await isWithinScope(account, id, testDeps))) throw new DriveFailure('not_found')
      file = await fetchFile(account, id, testDeps)
    } catch (err) {
      return fail(res, err)
    }
    let done = false
    const cleanup = () => {
      if (done) return
      done = true
      file.cleanup()
    }
    res.on('finish', cleanup)
    res.on('close', cleanup)
    res.on('error', cleanup)
    let size: number
    try {
      size = statSync(file.path).size
    } catch {
      cleanup()
      return sendError(res, 503, 'unavailable')
    }
    const { kind, mime } = kindFromMime(file.mimeType)
    res.writeHead(200, rawHeaders(kind, mime, file.name, size))
    // pipeline destroys the file stream when the browser hangs up, so no descriptor outlives the download.
    pipeline(createReadStream(file.path), res, () => cleanup())
  },
}

const SOURCES: Source[] = [drive]

const OWNER_ONLY = (ctx: Ctx): boolean => isMainChat(ctx.chatId)

registerWebRoutes([
  {
    method: 'GET',
    pattern: /^\/api\/web\/sources$/,
    auth: true,
    async handler(ctx) {
      const sources: unknown[] = [{ id: 'local', name: 'Havn files' }]
      if (!OWNER_ONLY(ctx)) return sendJson(ctx.res, 200, { sources, canConnectDrive: false, connect: null })
      // A reviewer must not leave a Google sign-in behind on the demo box (ADO #223).
      const connect = REVIEW_LINK ? null : driveConnectMode(testDeps)
      let accounts: Awaited<ReturnType<typeof driveAccounts>> = []
      try {
        accounts = await driveAccounts(testDeps)
      } catch {
        // A failing check shows no Drive rather than breaking the panel. Count only: no account or error text.
        logger.warn({ event: 'drive sources failed' }, 'drive accounts check failed')
      }
      for (const a of accounts) sources.push({ id: `drive:${a.account}`, name: 'Google Drive', account: a.account, state: a.state, folders: getScope(a.account).length })
      sendJson(ctx.res, 200, { sources, canConnectDrive: connect !== null, connect })
    },
  },
  ...SOURCES.flatMap((s): WebRoute[] => [
    {
      method: 'GET',
      pattern: new RegExp(`^/api/web/sources/${s.prefix}/list$`),
      auth: true,
      handler: (ctx) => (OWNER_ONLY(ctx) ? s.list(ctx) : sendError(ctx.res, 404, 'not_found')),
    },
    {
      method: 'GET',
      pattern: new RegExp(`^/api/web/sources/${s.prefix}/raw$`),
      auth: true,
      handler: (ctx) => (OWNER_ONLY(ctx) ? s.raw(ctx) : sendError(ctx.res, 404, 'not_found')),
    },
  ]),
  {
    // The folder picker: sub-folders of any folder, the shared drives, or what was shared with this account.
    // Not limited to the chosen folders, since choosing them is the point. Folders only, owner only.
    method: 'GET',
    pattern: /^\/api\/web\/sources\/drive\/browse$/,
    auth: true,
    async handler(ctx) {
      if (!OWNER_ONLY(ctx)) return sendError(ctx.res, 404, 'not_found')
      try {
        const q = ctx.url.searchParams
        const account = await knownAccount(q.get('account') ?? '')
        if (!account) throw new DriveFailure('not_connected')
        const parent = q.get('parent') || 'root'
        const page = q.get('page') || undefined
        const r =
          parent === PICKER_SHARED_DRIVES ? await listSharedDrives(account, page, testDeps)
          : parent === PICKER_SHARED_WITH_ME ? await listSharedWithMe(account, page, testDeps)
          : await listSubfolders(account, parent, page, testDeps)
        sendJson(ctx.res, 200, { entries: r.entries.map((e) => ({ id: e.id, name: e.name })), nextPage: r.nextPage })
      } catch (err) {
        fail(ctx.res, err)
      }
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/web\/sources\/drive\/folders$/,
    auth: true,
    async handler(ctx) {
      if (!OWNER_ONLY(ctx)) return sendError(ctx.res, 404, 'not_found')
      const account = await knownAccount(ctx.url.searchParams.get('account') ?? '')
      if (!account) return sendError(ctx.res, 409, 'not_connected')
      sendJson(ctx.res, 200, { folders: getScope(account) })
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/web\/sources\/drive\/folders$/,
    auth: true,
    async handler(ctx) {
      if (!OWNER_ONLY(ctx)) return sendError(ctx.res, 404, 'not_found')
      let body: unknown
      try {
        body = await readJsonCapped(ctx.req)
      } catch (err) {
        if (err instanceof BodyError) return sendError(ctx.res, err.status, err.code)
        throw err
      }
      const b = typeof body === 'object' && body !== null ? (body as { account?: unknown; folders?: unknown }) : {}
      const folders = cleanFolders(b.folders)
      // 'root' is My Drive itself: choosing it would show everything, which is what this setting prevents.
      if (typeof b.account !== 'string' || !folders || folders.some((f) => f.id === 'root')) return sendError(ctx.res, 400, 'bad_request')
      try {
        const account = await knownAccount(b.account)
        if (!account) throw new DriveFailure('not_connected')
        // Only folders already chosen pass without a look; anything new must be a folder this account can open.
        const have = new Set(getScope(account).map((f) => f.id))
        for (const f of folders) {
          if (have.has(f.id)) continue
          const meta = await getFile(account, f.id, testDeps)
          if (!meta.isDir) return sendError(ctx.res, 400, 'not_a_folder')
        }
        setScope(account, folders)
        logger.info({ event: 'drive folders saved', count: folders.length })
        sendJson(ctx.res, 200, { folders })
      } catch (err) {
        fail(ctx.res, err)
      }
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/web\/sources\/drive\/connect$/,
    auth: true,
    handler(ctx) {
      const mode = OWNER_ONLY(ctx) && !REVIEW_LINK ? driveConnectMode(testDeps) : null
      if (!mode) return sendError(ctx.res, 404, 'not_found')
      if (mode === 'gog') {
        // The next sources check asks gog again, so Refresh after the sign-in shows Drive.
        resetDriveAccounts()
        return sendJson(ctx.res, 200, { command: GOG_CONNECT_COMMAND })
      }
      const flow = getConnectFlow()
      if (!flow) return sendError(ctx.res, 503, 'unavailable')
      sendJson(ctx.res, 200, { url: flow.startLink(ctx.chatId, 'drive') })
    },
  },
])

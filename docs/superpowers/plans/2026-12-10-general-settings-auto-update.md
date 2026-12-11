# General Settings and Overnight Auto-Update Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A General page in Settings with an overnight auto-update switch and a Date & Time block, where a box installs eligible releases inside quiet hours and sends a "what's new" message when quiet hours end.

**Architecture:** A pure decision function (`src/update/auto.ts`) says whether to install now. A timer service calls it every 30 minutes inside quiet hours and, on yes, calls the existing `requestRootUpdate`. A small state file remembers the attempt; on the next boot the bot compares it with root's status file and queues one morning message. Settings live in `app_state`; quiet hours reuse the proactive/email-alert setting; time zone reuses `setTimezoneOverride`.

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), vitest, better-sqlite3 `app_state`, plain-JS web UI in `public/app/`.

**Spec:** `docs/superpowers/specs/2026-12-10-general-settings-auto-update-design.md`

## Global Constraints

- Auto-update switch is **off by default** and shown on every box. No existing box changes. No release and no box update without Marc's go.
- Install only when: switch on; update available; inside quiet hours; quiet window at least 2 hours; no turn, queued web message, scheduled task, run-obligation job or unsent outbox entry running; no restart pending; release `published_at` at least **48 hours** old; changelog section has no `manual update` marker; no attempt in the last **20 hours**; fewer than **2** consecutive failures for that version.
- Check cadence inside quiet hours: **30 minutes**. Outside quiet hours the existing 6-hour notice tick is unchanged.
- One quiet-hours setting only: `getQuietHours()` in `src/proactive/settings.ts` (default 22:00 to 07:00; same start and end means none).
- Morning message: once per version, includes up to **6** bullets (newest release first across skipped releases), or the single line "Updated overnight to vX.Y" when there are no user-facing bullets.
- Never edit `deploy/root/havn-root.mjs`; the root helper stays as is.
- No em dashes in any copy. User-facing text is plain language.
- Starter and Umi web UIs stay in parity (Umi gets General minus the Updates group).
- Run `npx tsc --noEmit` and the task's vitest file before every commit.

## Review Focus

1. Quiet hours set to "none" or under 2 hours: switch shows a warning, box never installs, morning message still correct if an update happened by hand. Test in Task 1 and Task 6.
2. Two releases land while the box is installing: failure count and "already attempted" must key on version, not on time alone. Test in Task 3.
3. Bot crashes between sending the root request and writing the attempt file: ordering must write the attempt record first. Test in Task 4.
4. Owner changes time zone while a morning message is pending: delivery uses the new zone's quiet-end and still sends once. Test in Task 5.
5. Status file missing, stale (`running` older than `STALE_RUNNING_MS`), or from a manual `/update apply`: must not produce an "overnight" message. Test in Task 5.

---

### Task 1: Install decision (pure)

**Files:**
- Create: `src/update/auto.ts`
- Test: `tests/update-auto-decide.test.ts`

**Interfaces:**
- Produces:
  - `export interface AutoInstallInput { enabled: boolean; currentVersion: string; latestVersion: string | null; updateAvailable: boolean; publishedAt: number | null; manual: boolean; now: number; timeZone: string; quiet: QuietHours | null; busy: boolean; restartPending: boolean; lastAttemptAt: number | null; failure: { version: string; count: number } | null }` (`QuietHours` from `../proactive/settings.js`)
  - `export type AutoInstallDecision = { install: true; version: string } | { install: false; reason: string }`
  - `export function decideAutoInstall(i: AutoInstallInput): AutoInstallDecision`
  - `export function quietWindowHours(q: QuietHours | null): number` (0 for null; handles windows crossing midnight)
  - `export const SOAK_MS = 48 * 3600_000`, `export const MIN_WINDOW_HOURS = 2`, `export const RETRY_GAP_MS = 20 * 3600_000`, `export const MAX_FAILURES = 2`

- [ ] **Step 1: Write failing tests**, one per refusal reason, each asserting `{ install: false, reason }` with a distinct reason string containing: `off`, `no update`, `not in quiet hours`, `no quiet hours`, `quiet window shorter than 2 hours`, `busy`, `restart pending`, `too new` (47h59m old), `manual update`, `tried recently` (19h old attempt), `failed twice`. Plus: happy path returns `{ install: true, version }`; `quietWindowHours({start:'22:00',end:'07:00'}) === 9`; `{start:'01:00',end:'02:00'}` is 1; failure for an older version does not block a newer `latestVersion`.
- [ ] **Step 2: Run** `npx vitest run tests/update-auto-decide.test.ts`. Expected: FAIL, module missing.
- [ ] **Step 3: Implement** in `src/update/auto.ts`. Use `inQuietHours(new Date(now), timeZone, q.start, q.end)` from `../email-alerts/rules.js`. Check order is the order of the Global Constraints list so reasons are deterministic.
- [ ] **Step 4: Run** the test file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(update): pure overnight auto-install decision`.

### Task 2: Release facts (published time and manual marker)

**Files:**
- Modify: `src/updater.ts` (near `latestReleaseTag`, line ~131), `src/update/changelog.ts`
- Test: `tests/update-release-facts.test.ts`

**Interfaces:**
- Produces:
  - `export function isManualRelease(section: string | null): boolean` in `src/update/changelog.ts`: true when any line, ignoring case and surrounding `**`, starts with `manual update`.
  - `export function userFacingBullets(section: string | null, max: number): string[]` in `changelog.ts`: top-level `-`/`*` bullets, trimmed, markdown emphasis kept, at most `max`.
  - `export async function latestReleaseInfo(f?: typeof fetch): Promise<{ tag: string; publishedAt: number | null }>` in `updater.ts`, reading `published_at` from the same `/releases/latest` response; refactor `latestReleaseTag` to call it, behaviour unchanged.

- [ ] **Step 1: Write failing tests**: `isManualRelease('**Manual update:** moves the store')` true; `'Manual update'` true; a section mentioning "manual updates are never needed" in the middle of a sentence false; null false. `userFacingBullets` returns 6 of 8 bullets and skips nested ones. `latestReleaseInfo` with a stub fetch returns `publishedAt` as epoch ms, and `null` when the field is absent or unparsable; a tag that is not plain `vX.Y.Z` still throws.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement** the three functions as specified.
- [ ] **Step 4: Run** the file plus `npx vitest run tests/updater*.test.ts`. Expected: PASS (no regression).
- [ ] **Step 5: Commit** `feat(update): release published time, manual marker, changelog bullets`.

### Task 3: Auto-update state

**Files:**
- Create: `src/update/auto-state.ts`
- Test: `tests/update-auto-state.test.ts`

**Interfaces:**
- Consumes: `getAppState`, `setAppState` from `../db.js`.
- Produces (all keys in `app_state`; every read tolerates missing or corrupt values):
  - `getAutoUpdate(): boolean` / `setAutoUpdate(on: boolean): void` (key `general.autoUpdate`, default false)
  - `getFailure(): { version: string; count: number; at: number } | null`; `recordFailure(version: string, now: number): void` (same version increments, a different version resets to 1); `clearFailure(): void`
  - `getAttempt(): { at: number; from: string; to: string } | null`; `recordAttempt(a: { at: number; from: string; to: string }): void` (key `general.autoUpdateAttempt`)
  - `getPendingMorning(): { version: string; from: string; at: number; failed?: string } | null`; `setPendingMorning(p): void`; `clearPendingMorning(): void`

- [ ] **Step 1: Write failing tests** for: defaults (off, nulls); failure count increments for the same version and resets for a newer one (Review Focus 2); corrupt JSON in each key reads as null/default; attempt round-trips.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement** with JSON strings in `app_state`.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(update): auto-update state in app_state`.

### Task 4: Install service and notice suppression

**Files:**
- Create: `src/update/auto-service.ts`
- Modify: `src/update/notice.ts` (`NoticeInput`, `decideNotice`), `src/update/notice-service.ts` (pass the new input), `src/index.ts:394` (start the service next to `initUpdateNotice`, stop it in the cleanup near line 496)
- Test: `tests/update-auto-service.test.ts`, extend `tests/update-notice*.test.ts` if present

**Interfaces:**
- Consumes: `decideAutoInstall`, `latestReleaseInfo`, `isManualRelease`, `extractChangelogSection`, the Task 3 state functions, `requestRootUpdate(storeDir)`, `getQuietHours()`, `installTimezone()`, `onLockedLayout()`.
- Produces:
  - `export interface AutoUpdateDeps { check(): Promise<{currentVersion: string; latestVersion: string | null; updateAvailable: boolean}>; release(): Promise<{publishedAt: number | null}>; changelog(v: string): Promise<string | null>; busy(): boolean; restartPending(): boolean; requestInstall(): void; now?(): number }`
  - `export async function runAutoUpdateOnce(deps: AutoUpdateDeps): Promise<AutoInstallDecision>`: reads state, calls `decideAutoInstall`; on install it **writes `recordAttempt` first**, then calls `requestInstall` (Review Focus 3).
  - `export const AUTO_CHECK_INTERVAL_MS = 30 * 60_000`; `initAutoUpdate(deps)` / `stopAutoUpdate()` mirroring `initUpdateNotice`. The timer runs every 30 minutes and does nothing outside quiet hours.
  - `NoticeInput` gains `autoWillInstall: boolean`; `decideNotice` returns `{ announce: false, reason: 'auto-update will install it' }` when true. The service sets it from the same gate (switch on and not manual and failure count under `MAX_FAILURES`).
  - On an unlocked layout, `requestInstall` runs the in-process `applyUpdate()` instead of `requestRootUpdate`; wiring picks by `onLockedLayout()`.
  - `busy()` in `index.ts` = `isChatBusy(PRIMARY_CHAT_ID) || webTurnBusy(PRIMARY_CHAT_ID)` plus scheduled-task running, run-obligation running and unsent outbox entries (find these in `src/scheduler.ts`, `src/runs/`, `src/outbox`; add a small exported `anyWorkRunning()` where each lives if none exists).

- [ ] **Step 1: Write failing tests** with fake deps: eligible state calls `requestInstall` once and `recordAttempt` before it (assert call order); each refusal never calls it; the notice is suppressed only while auto will install and returns after two failures.
- [ ] **Step 2: Run** the files. Expected: FAIL.
- [ ] **Step 3: Implement** the service and the notice change; wire in `index.ts` guarded by `PRIMARY_CHAT_ID && UPDATE_NOTICE_ENABLED`.
- [ ] **Step 4: Run** the new tests, the existing notice tests, and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(update): overnight auto-install service`.

### Task 5: Morning message

**Files:**
- Create: `src/update/morning.ts`
- Modify: `src/index.ts` (call `queueMorningMessage` once at boot after the notice init; start `initMorningMessage`)
- Test: `tests/update-morning.test.ts`

**Interfaces:**
- Consumes: Task 3 state, `readRootUpdateStatus`, `runningIsStale`, `getChangelog`, `userFacingBullets`, `getQuietHours`, `quietUntil`, `installTimezone`.
- Produces:
  - `export function classifyBoot(status: RootUpdateStatus | null, attempt: Attempt | null, now: number): { kind: 'none' } | { kind: 'updated'; version: string; from: string } | { kind: 'failed'; version: string; reason?: string }`: `updated` only when `status.state === 'updated'`, `status.at >= attempt.at`, `status.to === attempt.to`; `rolled_back` or `failed` with the same match is `failed`; a missing status, a stale `running`, or no attempt is `none` (Review Focus 5, manual `/update apply` has no attempt record).
  - `export function renderMorning(p: { version: string; bullets: string[]; failed?: string }): string`: "Updated overnight to vX.Y" plus a bullet list when present, ending "You can turn overnight updates off in Settings, General."; a failure variant says what failed and that `/update apply` installs by hand.
  - `export async function queueMorningMessage(deps): Promise<void>`: runs `classifyBoot`; on `updated` stores pending (and `clearFailure`); on `failed` calls `recordFailure` and stores pending with `failed`; clears the attempt.
  - `export async function runMorningOnce(deps: { notify(text: string): Promise<void>; changelog(v: string): Promise<string | null>; now?(): number }): Promise<boolean>`: if pending exists and `quietUntil(now, installTimezone(), getQuietHours()) === null` (computed fresh, Review Focus 4), builds bullets for every release from `from` (exclusive) to `version`, newest first, max 6, sends, then `clearPendingMorning`. Send failure leaves pending for the next tick.
  - `initMorningMessage(deps)` / `stopMorningMessage()` on a 5-minute timer.

- [ ] **Step 1: Write failing tests**: `classifyBoot` rows for each Review Focus 5 case; `renderMorning` exact strings for bullets, no bullets (single line "Updated overnight to vX.Y"), and failed; `runMorningOnce` holds inside quiet hours, sends once after, sends nothing the second time, honours a time zone changed between queue and send.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement.** Multi-release bullets: for each skipped version fetch `getChangelog(v)`; if a changelog fetch fails use only the versions that returned.
- [ ] **Step 4: Run** the file and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(update): morning what's-new message after an overnight update`.

### Task 6: General settings API

**Files:**
- Create: `src/web/general-routes.ts`
- Modify: `src/web/` route registration (same place `proactive-routes.ts` registers), `src/hosted/timezone.ts` (apply the stored time zone on every layout, not only locked ones), `src/onboarding/profile.ts` (export `TIMEZONE_STATE_KEY` already exists; reuse)
- Test: `tests/web-general.test.ts`

**Interfaces:**
- Consumes: `getAutoUpdate/setAutoUpdate`, `getQuietHours`, `applyChange`/`SettingsChange` from `../proactive/settings.js` for quiet hours, `setTimezoneOverride`, `TIMEZONE_STATE_KEY`, `installTimezone`, `quietWindowHours`.
- Produces: `GET /api/web/general` returns `{ autoUpdate: { on: boolean; available: boolean; warning: string | null }, timeFormat24h: boolean, timeZone: string, quietHours: QuietHours | null }` (`available` is always true in the starter; `warning` is "Needs quiet hours of at least 2 hours to install." when `quietWindowHours < MIN_WINDOW_HOURS`). `POST /api/web/general` accepts any subset of `{ autoUpdate: boolean, timeFormat24h: boolean, timeZone: string, quietHours: {start,end} | null }`.
  - `export function parseGeneralChange(b: unknown): GeneralChange | null` (type-checks only) and `export function isValidTimeZone(tz: string): boolean` (`Intl.DateTimeFormat(undefined, { timeZone: tz })` in try/catch).
  - Primary chat only; any other chat gets 403 like the proactive routes. Setting `timeZone` stores `TIMEZONE_STATE_KEY` and calls `setTimezoneOverride`. `timeFormat24h` is stored as `general.timeFormat24h` (`'1'`/`'0'`); with no stored value the GET returns `false`.

- [ ] **Step 1: Write failing tests** (follow `tests/web-proactive*.test.ts` harness): GET defaults; POST each field round-trips; `timeZone: 'Mars/Olympus'` returns 400 and changes nothing; non-primary chat 403; quiet hours `{start:'01:00',end:'02:00'}` returns the warning; quiet hours null returns the warning; time zone change is visible to `installTimezone()` immediately.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement.** Quiet-hours writes go through `applyChange` so limits and replies match the Proactive page.
- [ ] **Step 4: Run** the file, `tests/web-proactive*.test.ts`, `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): General settings API`.

### Task 7: General page UI

**Files:**
- Create: `public/app/general.js` (pure helpers: `timeFormatLabel`, `quietSummary`)
- Modify: `public/app/index.html` (new `<section id="general-section" data-page="general" aria-labelledby="general-title">` first in the dialog), `public/app/settings-nav.js` (add `{ id: 'general', label: 'General', tint: 'gray' }` first in `PAGES`), `public/app/app.js` (load and save, mirror the `pro-*` handlers near line 3600), `public/app/app.css` (gray tile tint and grouped-row styling like the existing settings rows)
- Test: `tests/web-general-ui.test.ts`, extend `tests/web-settings-nav*.test.ts` for order

**Interfaces:**
- Consumes: `GET/POST /api/web/general` from Task 6.
- Produces: a page with three grouped blocks: **Updates** (switch "Install updates overnight", help line "Uses your quiet hours, <start> to <end>." or the warning), **Time** (switch "24-hour time"), **Region** (searchable time zone select from `Intl.supportedValuesOf('timeZone')`, "Quiet hours" with an on switch and two time inputs, same-start-and-end explained in a hint). Hidden for non-primary chats like `pro-section`. The 24-hour setting changes how `public/app/app.js` formats message times (find the existing sent-time formatter from v1.100.0 and read the setting there).

- [ ] **Step 1: Write failing tests** for `settings-nav` (General is first, tint `gray`), `quietSummary({start:'22:00',end:'07:00'}, true)` and `false` (12-hour: "10:00 PM to 7:00 AM"), `quietSummary(null, true)` returns "Not set".
- [ ] **Step 2: Run** the files. Expected: FAIL.
- [ ] **Step 3: Implement** the markup, helpers and handlers. Saving a control posts only that field and shows the server's `warning` inline.
- [ ] **Step 4: Run** the files. Then verify in a browser on a local dev box: page renders first in Settings, switch persists across reload, bad time zone is not selectable, under 640 px it appears in the pills row.
- [ ] **Step 5: Commit** `feat(web): General settings page`.

### Task 8: Release process, changelog, tip

**Files:**
- Modify: `CHANGELOG.md`, `VERSION` (next minor), the release-process doc (find with `grep -ril 'release' docs/*.md | head`), tip catalog in `src/tips/` (new feature, so a tip)
- Test: existing tip catalog and changelog tests

**Interfaces:** none new.

- [ ] **Step 1: Write failing test** extending the tip catalog test with the new tip id.
- [ ] **Step 2: Run** `npx vitest run tests/tips*.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** CHANGELOG entry (Added: General settings page, overnight updates, morning what's-new message; Changed: update notice now follows your quiet hours); release doc line: "Add a `**Manual update:** <reason>` line to the changelog section of any release with a data migration or layout change; boxes will not install it by themselves."
- [ ] **Step 4: Run** the full suite `npx vitest run` and `npx tsc --noEmit`. Expected: PASS (known Windows-only flake in `web-project-import` aside).
- [ ] **Step 5: Commit** `docs: changelog, release process and tip for overnight updates`.

### Task 9: Umi port (separate repo, separate PR)

**Files:** in `/Users/marclefebvre/Projects/ClaudeClaw`, a worktree under `ClaudeClaw-worktrees/general-settings`: `public/app/general.js`, `index.html`, `settings-nav.js`, `app.js`, `src/web/general-routes.ts`, `tests/web-general.test.ts`

**Interfaces:** same API shape as Task 6 with the **Updates group omitted** and `autoUpdate` absent from GET. Confirm first that Umi's `getQuietHours` binding exists (`src/proactive/settings.ts`); if not, stop and ask Marc.

- [ ] **Step 1:** Write failing tests mirroring Task 6 minus auto-update.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Port routes and UI; reuse the starter's helper file unchanged.
- [ ] **Step 4:** Run `npx tsc --noEmit`, the new test, and `umi-tester`. Expected: PASS.
- [ ] **Step 5:** Commit; open the PR with the proof bundle. Do not deploy without Marc's go (small UI changes may merge and deploy unasked per standing rule, but this adds a route, so ask).

### Task 10: Proof

- [ ] **Step 1:** Fresh-context review of the whole branch (`code-review` skill, high effort) and a Codex second opinion on Tasks 4 and 5 (`gpt-5.6-sol`). Fix findings first with a failing test each.
- [ ] **Step 2:** Open the starter PR with the proof bundle: checks run with output, CI green on three OSes, review result, door classification "one-way: changes what runs on client boxes; default off".
- [ ] **Step 3:** After Marc's go: merge, release, update havn-test only, turn the switch on with quiet hours covering now (releases must be 48 hours old, so pick a release that is at least 48 hours old and newer than havn-test's version, which means this feature's own release cannot be its own proof; so prove the path first with a script that calls `runAutoUpdateOnce` against havn-test with a stubbed `release()` returning an old `publishedAt`, then let the next real release age 48 hours for the true run), and watch `update-request.json`, the status file and the morning message arrive after quiet hours end. Record the result in `projects/personal/havn-dev/STATE.md`.

# General settings page and overnight auto-update (design)

Date: 2026-12-10. Status: draft for Marc's approval. Repo: starter, mirrored to Umi where it applies.

## Intent and why

Owners of Havn boxes forget to update, and run old builds until they hit a fixed bug. Today an update happens only when the owner runs `/update`. Marc wants a box to update itself overnight, during quiet hours, and to tell the owner what is new when quiet hours end. The same change adds a **General** page to Settings so this, the timezone and the clock format live in one obvious place, in the style of macOS System Settings > General > Date & Time.

## Goals

- A new **General** page, first in the Settings list, holding a list of settings.
- **Updates**: one switch, "Install updates overnight". Off by default.
- **Date & Time**: time zone, 24-hour time, and the owner's quiet hours.
- Overnight install through the existing root update path, with the existing rollback.
- One "what's new" message when quiet hours end, once per version, in plain language.

## Non-goals

- No "set time automatically" or time source rows: the box clock is the host's job.
- No new quiet-hours concept. The owner already has one (see Constraints); General only gives it a visible home.
- No auto-update for Umi itself (it updates by git on Marc's Mac mini). Umi gets the Date & Time and quiet-hours parts only.
- No model turn to decide anything. All of it is plain code.

## Anti-goals (a failure even if it technically works)

- An update that interrupts a running reply or a voice call.
- A box that updates, breaks, and keeps retrying all night.
- A morning message nobody reads because it is a changelog dump.
- Two different quiet-hours settings that disagree.

## Constraints (found in the code)

- **One quiet-hours setting already exists**: default 22:00 to 07:00, kept with email alerts, read by proactive messages and the privacy finder (`src/proactive/settings.ts`, `getQuietHours`, `quietUntil`, `nextQuietEnd`). The update notice in `src/update/notice.ts` ignores it and hard-codes 08:00 to 21:00. This design makes the update code use the one setting and removes the hard-coded hours.
- The install path is `requestRootUpdate` (writes `update-request.json`), picked up by `havn-update.path`; root installs, restarts, rolls back on failure and writes `/run/havn-update/status.json`, which the bot reads on boot (`src/update/root-request.ts`). The web app never gets root.
- `installTimezone()` (`src/env.ts`) already gives the install timezone; guard times use it (#318).
- The notice timer (`src/update/notice-service.ts`) runs in process every six hours at no token cost and records what it announced in `store/update-notice.json`.
- Settings pages are `<section data-page>` blocks ordered in `public/app/settings-nav.js`.
- Starter and Umi web UIs must stay in parity (standing rule).

## Approaches considered

1. **Extend the in-process notice timer** (chosen by Marc, 2026-12-10). Inside quiet hours, with the switch on, an update available, nothing running, and no restart pending, the bot calls `requestRootUpdate`. After the restart it sees the version changed and queues the morning message. Reuses the tested install and rollback, knows timezone and idle state, costs no tokens.
2. **A systemd timer on the root side.** Works if the bot is wedged, but root knows nothing about timezone, quiet hours or open chats, and the bot must still send the message. Rejected.
3. **A scheduled model task.** Spends tokens to compare version strings and dies on restart. Rejected.

## Design

**Settings storage.** `app_state` keys, so they survive updates: `general.autoUpdate` (bool, default false), `general.timeFormat24h` (bool, default follows the locale of the first browser, stored per box), `general.timeZone` (IANA name; unset means `installTimezone()`). Quiet hours stay where they are; the General page reads and writes them through the same function the Proactive page uses, so the two pages show one value.

**Routes.** `GET/POST /api/web/general` in a new `src/web/general-routes.ts`, web session auth, main chat only, one validation function shared with any chat command. Time zone must be a valid IANA name (checked with `Intl`). Changing time zone or quiet hours takes effect on the next timer pass without a restart.

**Install rules** (pure function in `src/update/auto.ts`, like `decideNotice`): install only when all hold: switch on; update available; local time inside quiet hours; no turn, queued web message or voice call running; no restart pending; the release is at least 48 hours old and not marked `manual update`; no install attempted in the last 20 hours; fewer than 2 consecutive failures. Every "no" carries a reason for the log. Check cadence drops to every 30 minutes inside quiet hours, so the install lands soon after quiet hours start and finishes well before they end.

**Failure.** A rolled-back or failed install is recorded (version, reason, time). One retry the next night. After two failures it stops, turns nothing off, and the morning message says what failed and that `/update apply` is the manual path.

**Morning message.** On boot, if the status file shows `updated` from an automatic request, the bot stores `{version, at, auto: true}` in `store/update-pending-message.json`. When quiet hours end (checked on the same timer, and on boot if already outside quiet hours) it sends one message to the owner's main chat, then deletes the file; once per version, even across restarts. Content: "Updated overnight to vX.Y", then the release's user-facing changelog bullets in plain language (reusing `getChangelog` and the summary rule in `notice.ts`, extended to include up to six bullets), and a line saying where to turn it off. Delivery goes through the same outbound path as the existing update notice.

**Interaction with the existing notice.** While the switch is on, the "a new version is available, run /update apply" notice is suppressed for versions the box will install itself, since it would contradict the plan. It still fires when auto-update is off or after two failures.

**UI.** General page: grouped rows like the screenshot. Group 1 Updates: switch "Install updates overnight" with a line "Uses your quiet hours, 10:00 PM to 7:00 AM." Group 2: "24-hour time" switch. Group 3: Time zone (searchable select, defaults to the install's) and Quiet hours (two time pickers, "same start and end means none" explained). Icon tile tint: gray. Under 640 px it follows the existing pill layout.

**Umi port.** Same page, routes and the same quiet-hours binding; the Updates group is hidden (Umi updates by git). Flag it in the port PR.

## Left to the builder

Exact copy; the searchable time zone control; where `getQuietHours` is imported from so the web route stays small; test layout; the CHANGELOG entry and tip (this is a new feature, so likely a tip).

## Proof plan

Unit tests for the install decision (every refusal reason), the message-once rule, time zone validation, and parity between the Proactive and General quiet-hours values. A fake-clock end-to-end test of install request then boot then morning message. Live check on havn-test: switch on, set quiet hours to include now, watch the update request and the morning message. Door: two-way for the UI; the auto-install itself changes what runs on client boxes, so treat it as a one-way door: default off, no box updated and no release without Marc's go.

## Calls made after the builder check (Claude's, not yet confirmed by Marc)

- **Time zone.** `general.timeZone` becomes the source for `installTimezone()` when set, so quiet hours, the update timer, guard times and proactive messages all move together. The builder lists every call site in the plan. `general.timeFormat24h` changes how the web UI and bot-written times display; stored times are untouched.
- **"Nothing running"** also covers a scheduled task mid-run, a run-obligation job, and an unsent outbox entry. "Restart pending" is read from the persisted status file, not memory.
- **Failure record.** `app_state` key `general.autoUpdateFailure` holds `{version, count, at}`. A root `rolled_back` or `failed` status counts as one failure. A newer release resets the count. A missing or stale status file counts as no change. Crash loops stay with the root recovery unit.
- **Quiet hours "none" or shorter than 2 hours.** The switch shows a plain warning ("Needs quiet hours of at least 2 hours to install") and the box never installs. The morning message goes out on the first timer pass after the install, outside quiet hours.
- **Morning message.** After a multi-release jump it lists up to six bullets across the skipped releases, newest first. With no user-facing bullets it sends one line, "Updated overnight to vX.Y", since the box did restart.
- **Umi port.** Umi has the proactive quiet-hours setting (ported earlier); the builder confirms the binding before the port.

## Decided by Marc (2026-12-10)

Which releases a box may install by itself: **soak plus manual flag**. A box only installs a release whose GitHub `published_at` is at least 48 hours old, and never one whose changelog section carries a `manual update` marker (data migration, layout change); for those the existing "run /update apply" notice still fires. The switch is off by default and shown on every box; no existing box is changed by this work. Both rules are checks inside the install decision function, each with its own refusal reason, and the release process doc gains a line on when to add the marker.

## Follow-ups and notes (final review, 2026-12-10)

- **Time zone precedence on unlocked boxes.** The store (`app_state`, key `timezone`) is the one source of truth on every layout. On an unlocked box, after the first time zone change made in General settings or through the profile, the stored zone beats a `TIMEZONE` later edited by hand in `.env`. The profile path still keeps the `.env` line in step; General does not write `.env`. To move the zone, change it in General settings.
- **Parked (not fixed in this release):** quiet-window length is measured on the wall clock, so a DST spring-forward night is an hour shorter than it looks; a corrupt auto-update state JSON reads as absent (fails open on the retry gap and failure count); a `* * *` rule line in a changelog section can read as a bullet; time zone validation accepts `Intl` aliases such as `EST`.

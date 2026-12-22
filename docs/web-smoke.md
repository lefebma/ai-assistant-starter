# Web app smoke suite

A real browser drives the real web app the way a person does: sign in with the
one-time link, chat, queue a message mid-reply, use the slash menu, attach files,
open the Files panel, open Settings. Names for everything on screen are in
[feature-map.md](feature-map.md).

## Run it

```
npx playwright install chromium     # once per machine
npm run test:web-smoke              # the suite
npm run web-smoke:proof             # suite + screenshots + summary.md
node scripts/web-smoke-proof.mjs --runs 10   # repeat it and report the flake rate
```

The proof bundle lands in `artifacts/web-smoke/<timestamp>/` (gitignored):
`run-N/*.png` screenshots, `run-N/results.json`, and `summary.md`, which is
written to paste into a PR comment. Exit code is non-zero if any run failed.

It is not part of `npm test`: it needs a browser, and `npm test` stays fast and
browser-free.

## Why it is safe to run anywhere

- **No new dependency.** `playwright` is already a dependency (used by the
  browser tools). Its assertion library (`@playwright/test`) is not, so
  `tests/web-smoke/harness.ts` has a few small polling matchers instead.
- **Random free port, loopback only.** The server listens on `127.0.0.1:0`, so
  the OS picks the port. It never touches `HTTP_PORT` (3030 on a live install)
  and is not reachable from the network.
- **Temp data.** `AGENT_STORE_DIR` is a fresh temp dir (SQLite store, sessions),
  and the Files panel root and uploads dir are a temp fixture, both deleted at
  the end. `AGENT_VAULT_DIR` points at a path that does not exist, so no vault
  secret can be read.
- **No `.env` is read.** The primary chat id is mocked, as in the other web tests.
- **No model.** The agent runtime is replaced with `StubRuntime`: it answers
  `Stub reply for <smoke-tag>` from the text of the message, and a message
  containing `HOLD` waits until the test releases it, which is how "mid-reply"
  is made deterministic.
- **Own client addresses.** The link exchange rate-limits per client address
  (on purpose). Each browser profile sends its own `X-Forwarded-For`, as the
  tunnel would, so the suite does not trip a limiter it is not testing.

## What could not be stubbed or is not exercised

- **The Telegram/Teams side.** `/app` is not sent through a chat; the harness
  mints the same one-time link the command does (`mintWebLink`). The `/app`
  command itself has its own unit test.
- **The real model, tools and session resume.** Everything below `AgentRuntime`
  is skipped on purpose. Streaming is a single partial, not a token stream.
- **The HTTP server in `src/http-server.ts`.** The harness mounts the web
  dispatcher (`handleWebRequest`) on its own loopback server rather than
  starting the full server, which binds all interfaces and a fixed port. Static
  files, security headers, auth and every `/api/web/*` route are the real ones;
  CORS, the voice page, cockpit and other registered routes are not mounted.
- **A few directories are still created under the checkout.** Importing
  `src/media.ts` makes `workspace/uploads/` (gitignored). Test uploads go to the
  temp dir, not there.
- **PROFILE.md goals.** They read the project root, which has no seam, so the
  suite does not write goals.
- **Network-backed panels:** Google Drive, mail/calendar connections (Settings
  shows them as not connected), proactive messages, update check, voice calls,
  dictation (needs a microphone and HTTPS), project import.
- **The tunnel and HTTPS.** Cookies are exercised over plain http on loopback.
- **The iPhone app (ADO #217), `app-mode.smoke.ts`.** Chromium cannot load the
  app's `capacitor://localhost` page, so the bundle is served from a stand-in
  site (`http://app.test`, straight from `public/app/`) and every request to the
  box is passed on with the app's `Origin`. The box's CORS answer is checked,
  then pointed at the stand-in site so Chromium accepts it. Playwright answers
  CORS preflights for routed requests itself, so the box's preflight answer is
  covered by `tests/web-app-origin.test.ts` instead, and in WKWebView on the
  simulator. The native side (`window.__havnApp`, the `havn` message handler) is
  a stand-in too.
- **Real data volume.** Fixtures are three files and a project.

## Known gap the suite surfaced

The page logs `<path> attribute d: Expected number, "M9 4v16MM16 10l-2 2 2 2"`
to the console: a doubled `M` in the side-panel collapse and expand icon paths in
`public/app/app.js`. Cosmetic (those icons render without the chevron), not fixed
here to keep this PR to tests and docs.

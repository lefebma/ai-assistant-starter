# Web app feature map

The web app (`/app`) described the way a person using it would describe it. The
names here are the ones on screen, and the ones the smoke suite
(`tests/web-smoke/`) uses. Longer explanations live in [WEB-UI.md](WEB-UI.md).
If you rename something on screen, change it here in the same PR.

## Getting in

| You see | What it is |
|---|---|
| **Sign in** screen | Shown when the browser has no session. It says to send `/app` to your assistant. |
| **Sign-in link** | What `/app` in your chat replies with: `.../app#token=...`. Works once, expires in 15 minutes. Opening it signs this browser in for 30 days (each visit extends it) and removes the token from the address bar. A used or expired link lands back on Sign in with "That link has expired or was already used." |

## Layout

Three columns on a wide window; on a narrow one the side panels become drawers
opened from the top bar buttons.

### Left: the side panel

- **Brand name.** Your assistant's name, top left. The square icon beside it hides the panel; a matching icon in the top bar shows it again.
- **Projects.** A list of projects, each with a caret to open it and a **+** to start a chat inside it. **General** is the default project. The big **+** next to the heading makes a new project (name, instructions, files). The pencil on a project edits it.
- **Chats.** The conversations under each project, newest first. The one you are in is highlighted. A bin icon deletes a chat. Chats in the web app are separate from your messaging app thread.
- **Goals.** The Priorities list from your profile. **Add a goal** box plus **Add**; click a goal to edit, tick it off, or delete it.
- **Settings** (bottom left). Opens the Settings dialog.
- **Search** (magnifier, bottom right). Searches chat titles and messages.
- **Update icon** (download arrow, only when a newer version is waiting). Opens Settings at the Update section.

### Middle: the chat

- **Top bar.** Project name (small, above), **chat title** (click to rename), **Model** picker, **Effort** picker, **Stop** (only while a reply is being written), and the **folder** button that shows or hides the Files panel.
- **Messages.** Your messages on the right, the assistant's on the left, in markdown. While a reply is being written you see its text so far and three dots.
- **Empty state.** "What can I help with?" with no chat open. Pick a chat on the left or just type.
- **Tip card.** An occasional suggestion with **Got it** and **Not for me**.
- **Update banner.** "N commits behind" style notice with **Dismiss**.

### The chat box (bottom)

| Control | What it does |
|---|---|
| **Paperclip** (Attach a file) | Pick files. You can also paste a screenshot or drop files on the chat. |
| **Message box** | Type here. Enter sends, Shift+Enter is a new line. Long pastes (over about 4,000 characters) become a "Pasted text" chip instead of filling the box. |
| **Up / Down in the message box** | Up in an empty box (or with the cursor on the first line) recalls the message you sent before, Up again goes further back, Down comes forward and finally gives back what you were typing. Slash commands and queued messages count; replies, button answers, voice-call transcripts and `/secret` do not. Kept for the last 50 messages of the chat and survives a reload. Editing a recalled message makes it a new draft. |
| **Microphone** (Dictate a message) | Speech to text into the box. Only appears where the browser or the box can transcribe. |
| **Waveform** (Start a voice chat) | Starts a live voice call in this chat. Only in the main chat, only with a voice key set. |
| **Send** (arrow) | Sends. Stays available while a reply is being written. |
| **Slash menu** | Typing `/` opens a list of commands (`/newchat`, `/model`, `/cancel`, ...) with a one-line description. Arrow keys and Enter pick one. |

### Above the chat box

- **Tray.** Files and pasted text waiting to go with your next message, each with an **x** to remove it. Shows "Uploading" until the file is safely on the box, and a red note if one fails. Up to 10 per message, 25 MB each.
- **Voice bar.** While a voice call is on: a clock, **Mute**, **End call**.

### Copy button on messages

Hover over (or tab to, or on a touch screen just look under) any past message, yours or the assistant's, to get a **Copy** button. One click copies the full text and the button says **Copied** for a moment.

## Sending while a reply is still being written

- Press **Send** during a reply and your message appears with a **Queued** label ("Queued, runs next", then position) instead of running.
- A queued message shows **Edit** and **Remove** until it starts. Once it starts it can no longer be changed.
- Queued messages run one at a time, in the order sent.
- **Stop** ends the reply in progress only; the queue carries on.
- `/cancel` stops everything in the chat, including every queued message.

## Right: the Files panel

- **Source picker** at the top: your assistant's files (named after the install), and Google Drive when it is connected.
- **Tree.** Folders (click to open) and files. **Refresh** reloads it. A file you just attached shows up after its upload.
- **File viewer.** Clicking a file (in Havn files or Google Drive) opens it full page over the chat: text and markdown, images, PDFs. Anything else shows its name, type and size, and a file too large to preview says so; both keep **Download** (Drive adds **Open in Google Drive**). **Back** or Escape returns to the chat and the panel as they were (draft, scroll, open folders, source), with focus back on the file you clicked. Read only.
- Hidden on purpose: dot files, secrets, the database and code folders. The panel is for the main chat only.
- The left edge drags to resize; double-click resets it.

## Settings

Opened from **Settings** in the side panel. Sections, top to bottom:

- **Update** (only when behind): what version is waiting.
- **Usage** (main chat only): what voice calls cost. Totals for **Today**, **Last 7 days** and **This month** (calls, minutes, dollars), then the most recent calls with their length and cost, or "No voice calls yet." Dollars are estimates (billed seconds times one fixed rate, `VOICE_USD_PER_MINUTE` in `src/web/usage.ts`) and the note under the list says so. Never shows what was said. More metered use can be added as further meters.
- **Export** (main chat only): **Download export** saves one zip with your web chats (`conversations.json` plus a readable `.md` per chat), memories, goals, pinned decisions, `manifest.json` and a `README.md` describing the layout (`format_version` 1). Read only. Left out: passwords, keys, tokens, sessions, logs, usage, attached files, Drive files, other chats (Telegram, Teams) and the privacy name list. Not masked by the privacy filter (the manifest says so). One export at a time, refused over 100 MB. `/export` in any chat points here and sends no file. Route `GET /api/web/export` (`src/web/export-routes.ts`).
- **General > Outgoing messages** (main chat only): **Add an AI assistant line** (off by default) puts "Sent by <your name>'s AI assistant." after the signature, once, on email drafts and sends and Slack posts to other people (the line shows in drafts; never added to a message only to you). Each connected mailbox and Slack can be set to follow the switch, always add or never add. Route `/api/web/ai-signature` (`src/web/ai-signature-routes.ts`), logic in `src/ai-signature.ts`; skills that send outside the app run `node dist/scripts/ai-signature.js apply`.
- **Appearance:** light, dark or follow the system.
- **Connections:** what is connected (AI provider, messaging, mail and calendar, voice), with **Check now**.
- **Proactive messages:** when the assistant may message you first (lead time, quiet hours, travel origin). Shown when enabled.
- **Signed-in devices:** each browser signed in, plus the Havn iPhone app as "Havn app (iPhone)" once it is signed in, with **Sign out other devices** and **Sign out** (this browser).
- Version line at the bottom.

## Slash commands

The same commands as the messaging app, run from the chat box. A command answers
from the app itself (no model call) except where noted. Typing `/` shows the menu
(also served at `/api/web/commands`). `/newchat` clears this chat's session and
`/model` sets this chat's Model picker; `/cancel` and `/steer` act immediately
even mid-reply, other commands wait their turn like any message.

## What the smoke suite covers

| Area | Scenario in `tests/web-smoke/web-app.smoke.ts` |
|---|---|
| Sign-in link | signs in, token leaves the address bar, session survives reload, link cannot be reused |
| Signed out | Sign in screen with no session |
| Chat | send, reply shows, chat listed and reopens after reload |
| Message history | Up/Down recall, multi-line cursor left alone, copy button copies and confirms, history survives reload |
| Queue | message sent mid-reply shows Queued with Edit and Remove, runs in order after the first |
| Queue | Remove drops a waiting message and the model never sees it |
| Stop | ends the reply in progress |
| Slash | `/` menu lists commands, `/decisions` runs |
| Attachments | tray shows files, one is removed, the rest are sent and reach the model |
| Files panel | lists the folder, opens a folder, opens a file in the viewer, Back closes it |
| File viewer | markdown, text, image, PDF, too-large and other-type files open full page; Escape and Back restore the chat draft and the panel; focus returns to the clicked file |
| Settings | opens, shows Connections and Signed-in devices, closes |
| Voice usage | Settings > Voice usage shows a seeded call in Today, Last 7 days, This month and the recent list, with the estimate note and no transcript text |
| Export | Settings > Export downloads a zip (PK signature, dated name) and says it finished |
| Sign out | Settings sign out returns to Sign in, a reload stays signed out |
| Projects | a project can be created from the side panel and is listed |

Not yet covered: editing a queued message, `/cancel`, goals (they live in
`PROFILE.md`), Drive, project import, voice, dictation, update banner, tips,
proactive settings, the narrow-window drawers, search.

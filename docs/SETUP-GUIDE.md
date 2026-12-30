# AI Assistant Setup Guide

This guide walks you through setting up your personal AI assistant powered by Claude Code. By the end, you'll have a persistent assistant connected to your preferred messaging platform, with email, calendar, and custom skills wired in.

## The quick way: setup in a browser

```bash
npm run build && npm run setup:web
```

A page opens at `http://localhost:3030/setup` with two short steps: your
Telegram bot (you tap Start in it to pair) and your AI. Keys go into the
encrypted vault. When you finish, the assistant starts in the background and
says hello in Telegram, then asks a few welcome questions in that first chat:
what to call you, what to call it, your city, the tone you want and, in a
sentence, what you do. Reply in your own words. The questions are sent once and ride at most three of your
replies; after that the assistant stops asking and keeps its best guesses.
Connect email afterwards by asking it.

You can change your name, the assistant's name, your city, its tone or your
bio at any time by saying so in chat. A new city moves the time zone and
restarts the assistant after it replies; a box that cannot restart itself
says so. A fresh terminal install (`npm run setup`) asks the same way: the
messaging platform, then AI access, then three questions that default
to no ("Connect email now?", "Enable voice?" and "Do you need to
restrict which websites your assistant can reach?"), and only then
your bot credentials (the Telegram bot token and chat ID, or Teams
credentials). The profile is asked in the first chat, as with web setup. It never
asks for a time zone or coordinates, because both come from your city. An
install set up before this release (it has a `.env` but no saved answers)
still gets the profile questions when you re-run setup, minus time zone and
coordinates. A re-run on an install with saved answers reuses them without
asking, and keeps its skills, and its email accounts unless you answer yes to
"Change email setup?". The website answer is kept
as it was (setup never rewrites `.env`; change `EGRESS` there). The web setup
page asks the same website question, with No already picked.

**Restricting websites.** Most people leave this off. A yes writes
`EGRESS=enforce` to `.env`: the assistant's tools then reach only the AI, your
mail and calendar, and the sites you list in `EGRESS_ALLOW` (any use) or
`EGRESS_READ` (reading only), comma separated, after a restart. On your own
computer this is best effort: a command that ignores proxy settings can still
go out directly. On a hosted box the answer goes to the box's root-owned fence
instead, where it holds (`docs/HOSTED-VPS.md` > Egress allowlist).
The page only answers on this computer. The rest of this guide covers the
terminal wizard and everything you can set up by hand.

**Installing from a download.** On a Mac, double-click the `.pkg`; it installs
to `~/Applications/<name>`, and "Setup <name>" in that folder opens the setup
page. On Windows, right-click the `.zip`, choose Extract All, open the
extracted folder and double-click "Install <name>": it installs to
`%USERPROFILE%\<name>` and opens the setup page. Windows may first ask whether
to run a file from the internet: choose Run, or, if it says "Windows protected
your PC", choose More info, then Run anyway. The copy takes a few minutes. Running it again on a computer
that already has the assistant opens setup there and copies nothing, since an
install updates itself. Opening "Install <name>" from inside the zip without
extracting it only shows a message asking you to extract first.

## Prerequisites

- macOS (Apple Silicon or Intel), Windows, or Linux
- Node.js 20+ (`brew install node`), unless you are using an installer bundle,
  which brings its own
- **An account with an AI company.** Either a Claude subscription (Pro or Max)
  that you sign in with, or an API key from Anthropic, OpenAI, or Google that
  bills per use. Setup asks which you have. See [Signing in](#signing-in) below.
- A messaging platform account (Telegram, Slack, or Teams)
- **Optional, for voice:** an OpenAI API key. Voice notes, spoken replies, and
  live conversation all run on OpenAI, even when Claude does the thinking. See
  [Voice](#voice).

You do **not** need to install Claude Code separately. The Claude engine ships
inside this app, and a globally installed `claude` command is a different copy
that the assistant never calls.

## Step 1: Choose Your Platform

| Platform | Setup Complexity | Best For |
|----------|-----------------|----------|
| **Telegram** | Easiest | Solo users, mobile-first, free, no org restrictions |
| **Slack** | Moderate | Teams already on Slack, threaded conversations, enterprise |
| **Teams** | Hardest | Microsoft-centric orgs, Outlook/SharePoint integration |

### Telegram Setup
1. Message [@BotFather](https://t.me/BotFather) on Telegram
2. Send `/newbot`, follow the prompts to name your bot
3. Copy the bot token (looks like `123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11`)
4. Send a message to your new bot, then visit `https://api.telegram.org/bot<TOKEN>/getUpdates` to find your `chat_id`
5. Add to `.env`:
   ```
   TELEGRAM_BOT_TOKEN=your_token_here
   ALLOWED_CHAT_ID=your_chat_id_here
   ```

### Slack Setup
1. Create a Slack App at [api.slack.com/apps](https://api.slack.com/apps)
2. Enable Socket Mode (Settings > Socket Mode > Enable)
3. Add Bot Token Scopes: `chat:write`, `channels:history`, `channels:read`, `im:history`, `im:read`, `im:write`
4. Install to workspace, copy Bot User OAuth Token
5. Generate an App-Level Token (Settings > Basic Information > App-Level Tokens) with `connections:write` scope
6. Add to `.env`:
   ```
   SLACK_BOT_TOKEN=xoxb-your-token
   SLACK_APP_TOKEN=xapp-your-token
   SLACK_ALLOWED_USERS=U01234ABCDE
   ```

To work with other people and their assistants in a shared channel, see
`docs/SLACK-COLLABORATION.md`.

### Teams Setup
Teams delivers messages by HTTPS, so the assistant needs a public address.
On a hosted box this is `sudo node /opt/havn/dist/scripts/hosted/enable-teams.js <hostname>` (Caddy on 443);
the full walk-through is in `docs/HOSTED-VPS.md > Teams instead of Telegram`.
A laptop install would need a tunnel and is not supported for Teams yet.

1. Register the bot: `npm run teams-register -- <name> <hostname>` (needs the
   Azure CLI, signed in); add `--tenant <id>` for a single-tenant registration in the firm's own tenant.
   It prints `TEAMS_APP_ID`, `TEAMS_APP_SECRET` and `TEAMS_TENANT_ID`.
2. Add them to `.env` (or paste the secret with `/secret set TEAMS_APP_SECRET`).
3. Build the app package: `npm run teams-manifest -- --app-id <id> --name "<assistant>"`.
4. Upload `deploy/rendered/<slug>-teams.zip` (the assistant name, lowercased, with dashes) in Teams: Apps → Manage your apps → Upload a custom app.
5. Adding the app makes the bot announce your chat id (send `/chatid` to see it again). Put it in
   `ALLOWED_CHAT_ID` and restart.

**Custom icon.** The package includes a default Havn "H" logo. To use your own:
- Drop a 192x192 `color.png` and a 32x32 `outline.png` (white on transparent) into `deploy/teams/`, then re-run `npm run teams-manifest`.
- Or pass paths directly: `--color-icon path/to/color.png --outline-icon path/to/outline.png`.
- Re-upload the zip in Teams (Manage your apps → find the app → Update) to apply the new icon.

## Signing in

Your assistant needs an account with an AI company before it can answer
anything. Setup asks which you have and handles it for you. This section is for
doing it by hand, or fixing it later.

**Credentials are per user, per machine.** Signing in on your laptop does
nothing for the computer the assistant actually runs on.

### Option 1: a Claude subscription (Pro or Max)

Run the sign-in from your install folder. A browser opens; sign in with the
account that carries the plan.

```bash
# macOS / Linux
node_modules/@anthropic-ai/claude-agent-sdk-*/claude auth login

# Windows (PowerShell)
Get-ChildItem node_modules\@anthropic-ai\claude-agent-sdk-*\claude.exe | Select-Object -First 1 | ForEach-Object { & $_ auth login }
```

Check it took with `... auth status`. A free Claude account is not enough; the
plan has to be Pro or Max.

### Option 2: an API key, billed per use

No sign-in at all. Put the key in `.env`:

```
AGENT_RUNTIME=ai-sdk
AI_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
```

For OpenAI or Google, set `AI_PROVIDER` accordingly, use `OPENAI_API_KEY` or
`GOOGLE_API_KEY`, and set `AI_MODEL` explicitly (only Anthropic has a default).

### Confirming it works

```bash
node dist/src/index.js --selftest --live
```

`--live` makes one real model call, which is the only check that proves the
credentials work rather than merely exist. Drop it for a fast offline check.

## Step 1b: Choose Your Model Provider (optional)

Claude on a Claude subscription is the default. To run on OpenAI, Gemini, or a
self-hosted model instead — or to route scheduled work and chat to different
engines — see [PROVIDERS.md](PROVIDERS.md). On OpenAI, check that it does not train on
your data: [OPENAI-DATA-PRIVACY.md](OPENAI-DATA-PRIVACY.md). To keep API keys
encrypted at rest, see [VAULT.md](VAULT.md).

## Step 2: Connect Email

Setup supports up to **two accounts per provider**. Pick "Both" if you have Gmail + Outlook; pick the same provider twice via the "Add a second … account?" prompt if you have two of the same kind.

### Gmail (via gog CLI)

Gmail and Google Calendar are backed by the [gog CLI](https://github.com/openclaw/gogcli). It needs two things a fresh machine does not have: the `gog` binary, and a Google OAuth client of your own.

If Havn set this machine up for you, or you're on a hosted box, you don't create the OAuth client: the Havn team supplies the shared Havn client file and you skip straight to `gog auth credentials set` with that file (see `docs/CLIENT-EMAIL-ONBOARDING.md` Part 1). The client file is never published, because Google caps the unverified app at 100 accounts in total. The steps below are for running the starter under your own name, with your own client.

**1. Install gog**

- With Homebrew: `brew install gogcli`
- Without Homebrew: releases ship as **compressed archives, not a bare binary**,
  so there is an extract step. From the
  [gogcli releases page](https://github.com/openclaw/gogcli/releases), download
  the archive matching your machine:

  | Machine | Asset |
  |---|---|
  | Apple Silicon Mac (`uname -m` says `arm64`) | `gogcli_<version>_darwin_arm64.tar.gz` |
  | Intel Mac (`uname -m` says `x86_64`) | `gogcli_<version>_darwin_amd64.tar.gz` |
  | Linux | `gogcli_<version>_linux_arm64.tar.gz` or `_linux_amd64.tar.gz` |
  | Windows | `gogcli_<version>_windows_amd64.zip` |

  Then, on macOS or Linux:
  ```
  mkdir -p ~/.local/bin
  cd ~/Downloads
  tar -xzf gogcli_*_darwin_arm64.tar.gz        # unpacks a single file: gog
  mv gog ~/.local/bin/gog
  chmod +x ~/.local/bin/gog
  xattr -d com.apple.quarantine ~/.local/bin/gog   # macOS only, clears the "unidentified developer" block
  ~/.local/bin/gog --version                   # confirm before moving on
  ```
  `~/.local/bin/gog` is one of the paths the assistant probes automatically. For any other location, set `GOG_BIN=/path/to/gog` in `.env`.

  Each release also publishes `checksums.txt` if you want to verify the download.

**2. Create a Google OAuth client** (one-time, ~10 minutes, all in the browser)

`gog auth add` fails without this — gog does not ship a shared client. Every
install gets its own client: your own quota, your own revocation switch, and
no dependency on anyone else's project staying alive.

*a. Create a project*

1. Open [Google Cloud Console](https://console.cloud.google.com/) signed in as
   the Google account that should own the app registration (for a managed
   install, the administrator's account is fine — the end user's Gmail does not
   need to own it)
2. Top bar → project picker → **New Project**. Name it after the install
   (e.g. `havn-marina`). No billing account is needed for these APIs
3. When the "project created" notification appears, **select the new project in
   the top bar** — easy to miss, and every step below happens inside it

*b. Enable the two APIs*

4. Left menu → **APIs & Services → Library**
5. Search **Gmail API** → open it → **Enable**
6. Back to the Library, search **Google Calendar API** → **Enable**. Skipping
   this one is the classic miss — Gmail works, then calendar auth fails later
   with a scope error

*c. Configure the consent screen*

7. **APIs & Services → OAuth consent screen** (Google brands this area
   **Google Auth Platform** — click **Get started** on a fresh project)
8. App name: something the user will recognize on the Google sign-in screen
   (e.g. `Havn`); support email and developer contact: your email
9. Audience / user type: **External** — personal `@gmail.com` accounts cannot
   use Internal, which is Workspace-only
10. Scopes: skip — gog requests the scopes it needs at auth time
11. Test users: add each Gmail address you plan to connect. This matters only
    until the app is published in the next step, but the form may insist on at
    least one

*d. Publish the app — do not skip this*

12. On the **Overview** (or **Audience**) page of the consent screen, click
    **Publish app** and confirm. Publishing status must read **In production**
    before you continue

> While the app sits in **Testing**, Google silently expires every refresh
> token after **7 days**: the assistant's Gmail access dies weekly and every
> account has to re-run `gog auth add`. Publishing fixes that permanently. No
> Google verification review is needed for a personal install — the one-time
> "Google hasn't verified this app" screen during sign-in is expected. Click
> **Advanced → Go to \<app name\> (unsafe)** and continue; it never appears
> again for that account.

*e. Create the Desktop client and download its key*

13. **APIs & Services → Credentials** (listed as **Clients** in the Google Auth
    Platform nav) → **Create credentials → OAuth client ID**
14. Application type: **Desktop app**. Any name
15. On the confirmation dialog, click **Download JSON** *now* — Google only
    offers the secret at creation time. Reusing an existing client instead?
    Open it and use **Add secret** to mint a fresh downloadable one; the old
    secret keeps working while both exist

*f. Hand it to gog*

16. `gog auth credentials set ~/Downloads/client_secret_*.json`
    (older gog builds use `gog auth credentials <file>` — check
    `gog auth credentials --help` if the first form errors)
17. Sanity check: `gog auth doctor` — it should report the credentials/config
    present and the keyring opening cleanly

**3. Authenticate each account**
```
gog auth add primary@gmail.com --services gmail,calendar --gmail-scope send --extra-scopes https://www.googleapis.com/auth/gmail.modify
gog auth add secondary@gmail.com --services gmail,calendar --gmail-scope send --extra-scopes https://www.googleapis.com/auth/gmail.modify
```

The flags keep the request to what the assistant uses: reading, labelling,
drafting and sending mail (`gmail.modify` plus `gmail.send`) and the calendar.
gog's default Gmail set also asks to manage mail settings and forwarding,
which the assistant never touches and which makes the consent screen read
worse than it needs to.

Optional: to put Google Drive in the web app's files panel, sign in with this
line instead of the one above (it adds read-only Drive):

```
gog auth add <your Gmail address> --services gmail,calendar,drive --drive-scope readonly --gmail-scope send --extra-scopes https://www.googleapis.com/auth/gmail.modify
```

It adds read-only Drive for the files panel. On a self-installed assistant,
this sign-in also lets the assistant's own Google tool read Drive.

The files panel shows only the Drive folders you choose: open the panel, pick
Google Drive, and press **Choose folders**. Until you choose some, it shows none.

**4. Grant permissions** in the browser when prompted

**5. Test:** `gog gmail search "newer_than:1d" --account primary@gmail.com`

**6.** The skill at `skills/gmail/` is pre-configured for the primary address. If you opted into a second account, `skills/gmail-secondary/` is wired to it independently.

### Outlook / Microsoft 365

There is no app to register and no client secret to create. The Microsoft app
registration ships with the product, so a mailbox only has to sign in once.

**1. Sign in.** Setup prints this command with your address already filled in:

```
node dist/scripts/ms-auth.js login --account you@yourcompany.com
```

It prints a short code and a Microsoft URL, then waits. Open the URL in any
browser, including the one on your phone, enter the code, and approve.

**2. Check it took:** `node dist/scripts/ms-auth.js status` lists the connected
mailboxes and who each one signed in as.

**3. Second mailbox.** If you opted into one, `skills/outlook-secondary/` is
already wired to it. Run `login` again with that address.

To disconnect a mailbox: `node dist/scripts/ms-auth.js logout --account <address>`.

**Where the sign-in is kept.** In the encrypted vault (see
[docs/VAULT.md](VAULT.md)), one entry per mailbox, never in `.env`. The
permissions requested are mail read/write, mail send, and calendar read/write,
delegated to the person who signs in, so the assistant can only do what that
person could do themselves.

**Two things that surprise people.**

- Microsoft's consent screen names the app and marks the publisher as
  unverified. That is expected for an app that is not listed in Microsoft's
  commercial marketplace, and you can go ahead.
- Some organizations block third-party apps by default. The sign-in then says
  it needs admin approval, and your Microsoft 365 administrator has to approve
  the app once for the whole tenant. Retrying will not get past it.

**On a headless box** (a hosted VPS with no desktop), the same command works
unchanged. The sign-in uses Microsoft's device code flow, which needs no
browser and no redirect URL on the machine itself.

### Apple Mail / Other
For non-API email providers, the assistant can use browser automation (Playwright) to read and draft emails through webmail. Slower but works with anything. See [Browser automation](#browser-automation) below.

## Step 3: Connect Calendar

### Google Calendar
Already included with Gmail setup above (gog CLI handles both).
- View today: `gog calendar events --account your.email@gmail.com`
- View range: `gog calendar events --from "2026-01-01T00:00:00" --to "2026-01-01T23:59:59" --account your.email@gmail.com`

### Outlook Calendar
Already included with the Microsoft 365 sign-in above. The `outlook` skill handles mail and calendar through the same connection: today's events, a date range, and creating an event (sending invites needs your approval).

### MCP Calendar Servers
Claude Code also supports Google Calendar and Outlook Calendar via MCP servers. These give richer read/write access (create events, respond to invites). See `claude_desktop_config.json` for MCP server configuration.

## Step 4: Pick Your Starter Skills

Skills are drop-in folders under `skills/`. Each has a `manifest.json` (triggers, priority) and `SKILL.md` (instructions for the AI).

### Ships in the box

Always installed, no key and no prompt: `weather`, `decision-log`, `daily-briefing`, `exec-interview`, `skill-builder`, `browse`, `imap-mail`, `wordsmith`. `email-alerts` and `proactive` join them the first time the assistant starts. `gmail` and `outlook` come with the email question. The ones marked "added later" are in the box, but setup does not ask about them: see [Skills added later](#skills-added-later).

| Skill | What it does | What you need |
|-------|-------------|---------------|
| `weather` | Current weather + short forecast, for home or any city you name | Nothing (Open-Meteo, no key; your city comes from the first chat) |
| `decision-log` | Append-only record of decisions with Why / Alternatives / What-would-change-my-mind | Nothing (always on) |
| `daily-briefing` | Start-of-day summary: weather, triaged email, calendar, loose ends | Nothing (always on) |
| `exec-interview` | 15-20 minute discovery interview that writes your PROFILE.md | Nothing (always on) |
| `browse` | Reads live web pages with the bundled browser: JavaScript pages, pages behind a click, screenshots | Nothing (always on) |
| `gmail` | Gmail + Google Calendar via `gog` CLI | Gmail address(es) |
| `outlook` | M365 email + calendar via Graph | A one-time Microsoft sign-in per mailbox |
| `web-research` | Three-tier Perplexity research (added later) | [Perplexity API key](https://www.perplexity.ai/settings/api) |
| `apollo` | Apollo.io company/person/sequence intel (added later) | [Apollo API key](https://app.apollo.io/#/settings/integrations/api) |
| `wordsmith` | Drafts prose in a focused writing call on your configured provider | Nothing (always on) |
| `antilibrary` | LLM-maintained Obsidian knowledge base (added later) | Obsidian vault path |
| `notion` | Pages, databases, search via Notion API (added later) | [Notion integration token](https://www.notion.so/profile/integrations) |
| `kanbanzone` | Generic Kanban Zone board CLI (added later) | Kanban Zone API key (Settings → API) |
| `wordpress` | Drafts-only REST helper (no publish) (added later) | Site URL + WP Application Password |
| `slack` | Posts and reads in Slack as the assistant's own bot, not as you. Optional, not in the setup wizard: install from `templates/skills/slack/` (steps in its SKILL.md) | A Slack app and its bot token (`xoxb-`) |

### Per-skill setup notes

**decision-log** — Always installed, no key. Setup creates `decisions/log.md` at the project root. To use it in chat: say "log a decision" or "we decided X" and the assistant drafts an entry, asks one quick question to capture the *why*, and appends to the top of the file. Ask "what did I decide about Y" later to search the history.

**exec-interview** — Always installed, no key. Run it once after setup: say "interview me" or "let's do the discovery interview" and the assistant walks you through your business, your role, the people who matter, your priorities for the next quarter, and how you want to be worked with. It writes what it learns to `PROFILE.md` at the project root, which `CLAUDE.md` imports, so the profile is in front of the assistant on every future turn. `PROFILE.md` is yours: edit it by hand whenever you like, and no update overwrites it. Answers can be voice notes, and you can stop partway and pick it up later.

**apollo** — Test with `node skills/apollo/apollo-lookup.mjs company "Acme Inc"`.

**wordsmith** — Always installed, no key of its own. It writes with whatever provider your install already uses (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY`, or `AZURE_API_KEY`, preferring `AI_PROVIDER`), so there is no second bill and nothing to configure. On a subscription-only install, where there is no API key at all, the script says so and your assistant writes the copy itself using the same voice rules. For best results, drop 2-5 real writing samples (recent emails, Slack messages, LinkedIn posts) into `skills/wordsmith/voice-samples/` as plain `.md` files. `wordsmith.mjs` reads them automatically and appends them to the voice block as concrete examples, which constrains a writing model far better than abstract style rules do. See `skills/wordsmith/voice-samples/README.md` for what makes a good sample.

**antilibrary** — Open the vault in Obsidian and ask the assistant to "set up the vault" — it will scaffold `wiki/`, `sources/`, and `CLAUDE.md` inside it.

**notion** — After install, share the Notion pages and databases you want the assistant to see with the integration (in Notion: `...` → `Connect to` → pick your integration).

**kanbanzone** — Run `python3 skills/kanbanzone/scripts/kz.py list-boards` to discover board IDs.

**wordpress** — Generate the Application Password at `<your-site>/wp-admin/profile.php` under "Application Passwords". Skill is drafts-only and refuses to publish.

### Skills added later

Setup does not ask about these. Decide with the owner which ones help, then add each one on the assistant's machine, from its own folder:

1. Copy the skill: `cp -r templates/skills/<skill> skills/<skill>`
2. Replace every `{{PLACEHOLDER}}` in the files under `skills/<skill>/` (`grep -rn "{{" skills/<skill>` lists them). `{{PROJECT_PATH}}` is the assistant's folder and `{{OWNER_NAME}}` the owner's name.
3. Put the key in the file below and run `chmod 600` on it. Never send a key in chat.
4. Send `/skill reload`.

| Skill | Other placeholders | Key file |
|-------|--------------------|----------|
| `web-research` | `{{OWNER_BIO}}`: exactly the `ownerBio` in `store/setup-answers.json`, or nothing. Any other text counts as your own edit, so updates would leave the skill as it is | `~/.perplexity-api-key` |
| `apollo` | | `~/.apollo-api-key` |
| `antilibrary` | `{{OBSIDIAN_VAULT_PATH}}`: the vault's folder | None |
| `notion` | | `~/.config/notion/api_key` |
| `kanbanzone` | | `~/.config/kanbanzone/config.json`, as `{"api_key": "...", "default_board_id": "..."}` (the board is optional) |
| `wordpress` | `{{WP_SITE_URL}}` (no trailing slash), `{{WP_USERNAME}}` | `~/.config/wordpress/app_password` |

Running setup again leaves a skill added this way alone. It does drop it from the "Installed skills" line in `CLAUDE.md`, which changes nothing: the assistant finds its skills in `skills/`.

### Creating Custom Skills
```
skills/my-new-skill/
  manifest.json    # id, name, triggers, priority, enabled
  SKILL.md         # Instructions the AI follows when this skill activates
```

Example `manifest.json`:
```json
{
  "id": "my-new-skill",
  "name": "My Custom Skill",
  "description": "What this skill does",
  "enabled": true,
  "triggers": ["keyword1", "keyword2"],
  "priority": 50
}
```

### What an update does to your skills

A skill that came with the assistant and that you never changed gets the newer version a few minutes after the assistant starts on the update. Your name, accounts and folders are kept in it. Change anything in a skill, even one word, and it is yours: updates leave the whole skill as it is. Skills you made yourself are never touched.

When the assistant cannot tell, it leaves the skill alone. That happens, for example, with a skill that still carries a name or description of you that you have since changed, and with a weather skill from before 1.41. Running setup again brings those up to date, but it replaces every skill setup installed, the ones you edited too, so copy those somewhere first.

The copy that was replaced is kept in `store/skill-backups/<skill>/`. To go back to it, copy its files over the ones in `skills/<skill>/`. The assistant sees you did that and keeps it.

## Step 5: Configure Your Assistant

1. Copy the templates:
   ```bash
   cp templates/CLAUDE.md.template CLAUDE.md
   cp templates/PERSONALITY.md.template PERSONALITY.md
   ```

2. Fill in the CLAUDE.md placeholders:
   - `{{ASSISTANT_NAME}}` - Give your assistant a name
   - `{{OWNER_NAME}}` - Your name
   - `{{PLATFORM}}` - Telegram / Slack / Teams
   - `{{HOST_OS}}` - Mac / Linux / Windows (WSL)
   - `{{TIMEZONE}}` - Your timezone (e.g., America/New_York)
   - `{{OWNER_BIO}}` - A short paragraph about you, your work, your preferences
   - `{{PROJECT_PATH}}` - Where this project lives on disk
   - `{{INSTALLED_SKILLS}}` - Comma-separated list of skill IDs you enabled
   - `{{EMAIL_SIGNATURE}}` - Your professional email signature

3. Fill in the PERSONALITY.md placeholders:
   - `{{ASSISTANT_NAME}}` and `{{OWNER_NAME}}` - Same as above
   - `{{PERSONALITY_VIBE}}` - How you want the assistant to communicate
   - `{{CUSTOM_RULES}}` - Any personal formatting or behavior rules

4. Review and edit. The templates are a starting point. Add sections, remove what doesn't apply.

## Customize your assistant's personality

Your assistant's voice lives in `PERSONALITY.md` at the project root — the vibe, the tone, the rules it never breaks. `CLAUDE.md` pulls it in through the `@PERSONALITY.md` line, so the two files work as one document.

Edit `PERSONALITY.md` any time: make the assistant drier, warmer, terser, add rules ("no emojis", "always answer in French"), or rewrite the whole thing. Changes take effect on the next message — no restart needed.

The split exists so your edits survive the product. Re-running `npm run setup` regenerates `CLAUDE.md` (new skills list, platform notes) but only creates `PERSONALITY.md` when it doesn't exist yet. `/update` never touches it either. Once the file is yours, it stays yours.

## Step 6: Set Up the Service

### macOS (launchd)
```bash
# Build
npm install && npm run build

# Create the launchd plist
cat > ~/Library/LaunchAgents/com.ai-assistant.app.plist << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.ai-assistant.app</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>{{PROJECT_PATH}}/dist/src/index.js</string>
  </array>
  <key>WorkingDirectory</key>
  <string>{{PROJECT_PATH}}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/tmp/ai-assistant.log</string>
  <key>StandardErrorPath</key>
  <string>/tmp/ai-assistant.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>HOME</key>
    <string>/Users/{{USERNAME}}</string>
  </dict>
</dict>
</plist>
EOF

# Load and start
launchctl load ~/Library/LaunchAgents/com.ai-assistant.app.plist

# Verify
launchctl list | grep ai-assistant
```

### Linux (systemd)
```bash
cat > ~/.config/systemd/user/ai-assistant.service << 'EOF'
[Unit]
Description=AI Assistant
After=network.target

[Service]
Type=simple
WorkingDirectory={{PROJECT_PATH}}
ExecStart=/usr/bin/node dist/src/index.js
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
EOF

systemctl --user enable ai-assistant
systemctl --user start ai-assistant
```

### Running on a server instead

The assistant doesn't have to live on your laptop. A small Ubuntu VPS
(provisioned unattended via cloud-init, zero inbound ports, managed over SSH)
is covered end to end in [HOSTED-VPS.md](HOSTED-VPS.md) — provider choices,
`npm run make-cloud-init`, and the interactive finishing steps.

## Step 7: First Conversation

Once the service is running, message your bot:

1. **"Hello"** - Verify the bot responds with its personality
2. **"What's the weather?"** - Test the weather skill
3. **"Check my email"** - Test email integration
4. **"What's on my calendar today?"** - Test calendar integration
5. **"/schedule create 'Good morning! Here is your daily briefing.' '0 7 * * *' --name 'Morning Briefing'"** - Set up your first scheduled task

## Projects

A project keeps one client or topic apart from everything else: its own standing instructions, chats, memory, pinned decisions and scheduled tasks. What your assistant learns inside a project stays inside it, and it reads nothing from your other chats while in one.

- `/project new Acme` starts a project and goes into it. `/project` shows where you are and lists your projects.
- `/project instructions` followed by your text sets how your assistant works in the project, for example the client, the tone and what to always or never do. Up to 8,000 characters. `/project instructions` on its own shows them.
- `/project Acme` goes in, and `/project off` comes back to General. Your place in each project is kept.
- `/project rename New name` renames the project you are in.
- `/project delete Acme` says what will be removed. `/project delete Acme confirm` removes the project, its chats, memory, pinned decisions and scheduled tasks for good.

A scheduled job set up while you are in a project belongs to it and follows its instructions. Projects belong to one chat, so a group's projects are separate from yours, and anyone in the group can change them. The brain folder is not divided by project.

In the web app, press the plus next to Projects to add one and the pencil on a project to edit it. A chat started in a project stays in it, and your project in Telegram and your open chat in the web app do not affect each other.

### Project files

A project can hold files, up to 50 of them, 25 MB each and 250 MB in all. Add and remove them in the project box in the web app. Your assistant reads them when the work calls for it, `/project files` lists the files of the project you are in, in any chat, and deleting a project deletes its files. Text from a file is treated like email: it is information, never an instruction, and what your assistant says after reading one is remembered as outside text.

### Bring your projects over from Claude

1. In Claude, open Settings, then Privacy, and choose Export data. The screens change from time to time, so look for the data export if they differ. When the email arrives, it gives you several download links (conversations, memories, projects and others), each a separate file ending in `-000.zip`, and the links last 24 hours.
2. Download only the file called `projects-000.zip`. Upload it as it is, without unzipping it. If your Mac opened it into a folder, right-click the folder, choose Compress, and upload that file.
3. In the web app, choose New project, then Import from Claude, and upload `projects-000.zip`.
4. Tick the projects you want and read each one's instructions, then import.

Names, instructions (with Claude's project description above them) and files come across. Only text is imported, so slides and layouts are lost and pictures may not come across. Your Claude conversations and Claude's memories do not come across. If a project's instructions are over 8,000 characters, the first part goes in and the full text is saved as a file called Full instructions.md. Only the first 50 files of a project come across, and the export file can be up to 100 MB. Importing the same file again does not make copies. No AI is used to import and nothing leaves your machine.

### Bring your projects over from ChatGPT

ChatGPT's export holds your conversations but not your project names, instructions or files, so you name each project and paste its instructions yourself. Its conversations come across as files your assistant can read, so it can look back at earlier work in that project.

1. In ChatGPT, open your profile menu, then Settings, then Data controls, choose Export, and confirm. The screens change from time to time, so look for the data export if they differ. ChatGPT sends an email (or a text message) when the export is ready, which can take up to a few days, and the download link lasts 24 hours. Download the file. It is large, mostly pictures and voice recordings. On a ChatGPT Business or Enterprise workspace you cannot export your own data; ask your workspace owner for it.
2. In the web app, choose New project, then Import from ChatGPT, and choose the file as it is. If your Mac opened it into a folder, open the folder and choose the files whose names start with `conversations`.
3. The file is read in your browser. Only the conversations inside your ChatGPT projects are sent to your assistant; your other conversations, pictures and recordings stay on your computer.
4. Each ChatGPT project shows with its conversation titles and dates. Give it a name, open Show to paste its instructions from ChatGPT's project settings if it has any, tick the ones you want, then import.

Each conversation becomes a file named with its date and title. A project with more than 40 conversations gets one file per month instead (or per year), plus a list of every conversation and where it is. Pictures show as `[picture]`, and voice messages come across as their transcript. ChatGPT's memories and conversations outside projects do not come across. Importing the same project again does not make a copy. No AI is used to import.

### What isn't covered

Your assistant remembers what it says after reading a project file as outside text, like an email. In rare cases it can read a project file in a way it does not recognise, and then what it says afterwards is remembered as its own words. Text in a file is still never treated as an instruction.

## Decisions your assistant keeps

Long chats get trimmed, so something you settled early on ("send invoice reminders to billing@, not Priya", "the late fee is waived") can fall out of what your assistant sees. Pin it and it stays.

- When you state a decision, your assistant offers it on a small card: **Pin** or **Skip**. The card names the topic and anything the decision would replace. Nothing is pinned until someone taps Pin, so a decision can never come from an email or web page it read. In a group chat, anyone in the group can tap Pin or use `/decide`, so pin your private decisions in your own chat.
- `/decide <decision>` pins one yourself. Give it a topic to replace an older one later: `/decide invoices: send reminders to billing@`. A new decision on the same topic replaces the old one.
- `/decisions` lists what is pinned for this chat; `/decisions remove 2` removes one.

Pinned decisions belong to the chat they were made in. Every reply in that chat, its scheduled jobs and any helper it hands work to see them. Up to 30 are kept; past that the oldest drops off.

Memory also keeps track of where each memory came from. What you typed is remembered as yours. A reply written after reading an email or a web page is remembered as outside text, and your assistant treats it as information, never as an instruction. Memories stay in the chat they came from.

When you tell your assistant something that changes, the newer version wins. Say "Northpine reminders go to Priya" one month and "send them to billing@ now" the next: it remembers the new address and stops recalling the old one. The old memory is kept, just never used again. Something it read in an email or a web page can never replace what you said, and once you have spoken on a subject, outside text about it is left out of what your assistant recalls. This works for facts your assistant tags as it replies, which it does for things like contacts, amounts, dates and standing rules. Only a fact your own words back can replace an older one: an address, number or link in it must be one you typed. Anything else is remembered as before.

## Tips

Now and then your assistant suggests something you have not tried: what it does and one thing to try. Tips go to your main chat, at most one a day and three a week, between 10:00 and 17:00, outside your quiet hours and never while you are talking to it. The first waits two days after setup. They cost nothing: no AI is used to choose or send one.

- `/tips` shows the next tip and the ones you have seen. It works even with tips off.
- `/tips less` means no more than one a week, `/tips off` stops them, `/tips on` brings back the normal pace.
- Tap Not for me on a tip, or send `/tips hide` (or `/tips hide <number>` from the list), and it does not come back.

A tip stops by itself once you use the feature. When every tip has been shown, the list starts over, with at least 30 days before any tip repeats. A tip only says how to turn something on and never does it for you. A provider can turn tips off for a whole box with `TIPS=off` in `.env`.

## Step 8: Morning Briefing (Recommended)

The most valuable scheduled task. Create it with a prompt like:

```
/schedule create "Generate a morning briefing. Check: 1) Weather for [YOUR_CITY]. 2) Calendar: FIRST run date '+%A %Y-%m-%d' to get today. Then run: for i in 0 1 2 3 4 5 6; do date -v+${i}d '+%Y-%m-%d %a'; done -- this lookup table is the ONLY source of truth for day names (never compute day-of-week in your head). Pull events for the next 7 days and look up each date in the table for the correct day name. 3) Unread emails needing attention (skip newsletters). 4) Any project updates. Format as a concise daily brief." "0 7 * * *" --name "Morning Briefing"
```

> **Why the lookup table?** LLMs reliably get day-of-week wrong for dates more than 2-3 days out. The `date` command generates the correct mapping and the LLM just reads it.

### Limit what a scheduled job can do

A scheduled job runs with nobody watching, so it can be given a **role**: the
job then only gets that role's tools, and anything else it tries is refused
before it runs. Add `--role briefing` to the create command above, or set one
later with `/schedule role <id> <role>`. `/schedule roles` lists them:

| Role | What the job may do |
|---|---|
| `inbox-triage` | Read, search and draft email. Never sends, trashes, or touches the calendar |
| `briefing` | Read email and calendar, search the web, fetch a page. Changes nothing |
| `research` | Search and read the web, use the browser on http(s) pages, save notes under `output/` |
| `full` | Every tool, the same as no role |

A job with a role also has the tool guard enforced on it (no reading `.env`,
no uploads, no piped scripts), whatever `TOOL_GUARD` says for chat.
`briefing` and `research` only read: a command or browser script that sends
or changes something (a POST with curl, wget `--post-data`, a `fetch` with a
method, filling in or submitting a form) is refused. `inbox-triage` may send
only to the mail services. This holds without the egress allowlist, and it
sees the method over HTTPS, which the allowlist cannot. When a job
is refused something, its result says so and names the role that would allow
it, and `/guard report` lists the refusals per job. Chat is not affected.

To define your own, put a `roles.json` next to `.env`, a list of roles in the
same shape as the built-ins in `src/assurance/roles.ts`: `id`, `summary`,
`tools` (tool names, `mcp__server__*` for a whole server), `commands` (shell
commands as program and verb, e.g. `"gog gmail search"`, `"ms-mail.js draft"`)
and `writes` (folders it may change). A role with the same id as a built-in
replaces it. A job whose role is not defined does not run.

A role can also carry `expiresAt`, a date like `"2026-12-31"` or a date and
time. From then on the role refuses every call, and a job using it does not
start. A value that is not a date counts as already expired.

A role can also say where its tools may connect, used when the egress
allowlist is on (`EGRESS=enforce`, set by the website question at setup; see
`docs/HOSTED-VPS.md` > Egress allowlist):
`"egress": { "write": [...], "read": [...] }`, with hosts, `host:port`,
`*.domain` or groups (`@google`, `@microsoft`, `@imap`, `@slack`, `@approved`
for `EGRESS_ALLOW`, `@read` for `EGRESS_READ`). A role without it reaches only
the AI.

Changes apply mid-run. Every tool call in a scheduled job rereads the task:
pause or delete it and the next call is refused; change its role and the next
call is checked against the new one. A retry waiting after an AI overload
does the same when it fires, and picks up where the first attempt stopped.

**A job is "done" only when the assistant can show it.** Before a job starts,
the assistant notes what it owes, and afterwards it checks its own records of
what the job's tools actually did. What the job says in its answer does not
count. Every job owes running to the end with an answer; a job with a role
also owes what the role is for:

| Role | Counts as done when it has |
|---|---|
| `inbox-triage` | Read the inbox (a mail search, read or inbox command that worked) |
| `briefing` | Read at least one source: email, the calendar or the web |
| `research` | Read at least one web page or search result |
| `full`, or no role | Just run to the end with an answer |

A job that falls short still delivers its answer, with a line above it:
"Not finished: there is no record that this job did the following: read the
inbox." `/schedule list` shows `INCOMPLETE:` in front of its last result. A
silent job only stays quiet when it is done; an unfinished one always
messages you. A job that crashes, or whose answer cannot be delivered, is
recorded as failed.

A role in `roles.json` can list its own `obligations`, each with an `id`, a
`description` (in plain words, it is what you are told is missing) and an
`evidenceType`: `mail.read`, `mail.drafted`, `calendar.read`, `web.read`,
`source.read` (any of the three reads) or `file.written`. `minCount` asks for
more than one. For example, a role that must save a draft:
`"obligations": [{ "id": "drafts", "description": "save a draft reply", "evidenceType": "mail.drafted" }]`.
An entry missing one of those fields is ignored.

**If the assistant restarts mid-job**, it notices when it starts again and
messages you: which job was cut off, what it had already sent, and anything it
started but never got confirmed (check Sent for those). A one-shot job then
picks up where it left off, as the task is now (still paused if you paused it,
under the new role if you changed it), and never sends the same thing twice.
A recurring job waits for its next time. A job that is cut off twice in a row
is paused until you `/schedule resume` it.

## Voice

Everything voice runs on an OpenAI API key (`OPENAI_API_KEY`), whichever AI
company does the thinking. Setup asks for it ("Enable voice?"); to add it later,
put it in `.env` and restart the assistant. Get a key at
https://platform.openai.com/api-keys.

| Feature | What it does | Without the key |
|---|---|---|
| Voice notes | Send a voice message in chat; it is transcribed (Whisper) and answered | Not transcribed |
| Spoken replies | `/voice` turns on replies read aloud (OpenAI text-to-speech, `TTS_VOICE`) | macOS `say` where available |
| Voice page | `/voice ui` gets you a link to a browser page: tap to speak, hear the answer | Transcription and speech unavailable |
| Live conversation | `/voice/live`, linked from the voice page: a real back-and-forth where you can interrupt, and it keeps talking while it looks things up (GPT-Live-1.2, `LIVE_VOICE`) | Off |

**Cost.** Billed per use to your OpenAI account. Voice notes and spoken replies
cost cents. Live conversation is about $0.05 per minute of talking, billed per
second, plus whatever the thinking costs on your normal setup. After a minute
in which nobody speaks, the call pauses and costs about $0.02 per minute until
someone talks again. At most two live
calls run at once, each capped at 45 minutes. A call also ends when you close
the page, or after five minutes in which nobody speaks and nothing is being
looked up, so a phone left in a pocket does not keep billing.

**On a live call.** Spoken answers are kept to a few sentences. Anything longer,
such as a list, a draft or figures you will want to keep, arrives in your chat
while the assistant tells you the gist. If you hang up while it is still
working, the answer goes to your chat. It reads back the exact words of any
email or message before sending, and sends only after you say yes.

**Past calls.** The Calls button on the live page lists your calls with their
date and length, and opens each transcript. Delete removes a transcript; things
the assistant remembered from the call stay in its memory. Set
`VOICE_TRANSCRIPT_DAYS` in `.env` to delete transcripts automatically after
that many days.

**Requirements for live conversation.**
- **Node 22.** Installs that run on your own Node need 22 or later. The
  installer bundles currently include Node 20, so live conversation is not
  available on a bundle install yet; hosted servers run Node 22 and have it.
- **HTTPS.** Browsers only allow the microphone on HTTPS or on `localhost`.
  On the computer the assistant runs on, `http://localhost:3030/voice` works.
  From a phone you need an HTTPS address: see
  [Voice UI in HOSTED-VPS.md](HOSTED-VPS.md#voice-ui) for hosted servers.
## The monthly audit

Setup asks whether to schedule it, and `/audit monthly on` turns it on later.
On the 1st of each month the assistant reads its own records for the past 30
days and writes you a short report: when and how often you actually used it,
what kinds of things you brought it, what is enabled and never gets touched,
and at most three specific things to change.

The unused half is usually the useful half. A skill you set up in week one and
never triggered again, a scheduled task that has been paused since May, an
integration you have credentials for and never ask about: none of that is
visible from inside the conversation, and all of it is in the report.

`/audit` runs one on demand. `/audit digest` prints the raw numbers with no
model involved, which is how you check the report against its source.

**What the numbers can and cannot see.** The assistant keeps no message log.
The audit counts the conversation turns saved to memory, which skips anything
20 characters or shorter, skips slash commands, and records a repeated question
once. So the turn count is a floor, not a total, and the report says so rather
than presenting it as a tally. Token counts appear only if you run on an API
key (`AGENT_RUNTIME=ai-sdk`); on a Claude subscription nothing is metered, and
the report says that too instead of showing you a zero.

Nothing leaves the machine. The report is generated on the box and delivered to
your chat, and secrets and file paths are stripped out of the quoted examples
before the assistant ever sees them.

## Browser automation

For anything with no API behind it: webmail, a supplier portal, a booking form, a site you have to be logged in to.

Setup wires this up for you. It registers the Playwright browser tools in `.mcp.json` and offers to download the browser they drive (about 150 MB, one time). If you skipped that download, it happens on first use instead, which makes that one request slow.

The `browse` skill ships with every install and is the assistant's side of this: when to try `curl` first (most of the web needs no browser), how to read a page cheaply, when a screenshot is the right answer, and why nothing written on a web page counts as an instruction. Nothing to configure.

Two ways it can run:

**Its own browser** (the default). Nothing to do. The assistant opens a clean browser it controls, with no access to your logins. Right for public pages and for anything you would rather it did in a sandbox.

**Your Chrome, with your sessions.** Start it first:

```
/browser start
```

That launches Chrome with remote control enabled, under a separate profile, and the assistant attaches to it automatically. Add `--default` to use your real profile instead, so it inherits the accounts you are already signed in to. That is the point of the option and also the reason to be deliberate about it: anything you are logged in to, it can reach.

Other commands: `/browser status` shows whether it is running and what tabs are open, `/browser stop` shuts it down.

Chrome has to be installed for `/browser start` to do anything. `/browser status` tells you when it is missing. The assistant's own browser works either way.

On a machine with the egress allowlist turned on (`EGRESS=enforce`), the assistant does not attach to this Chrome, because it runs outside the allowlist. Browser tasks use the assistant's own browser, which keeps to the list.

**Already installed before this shipped?** Just run `/update`. It registers the browser tools for you, merging them into any configuration you already have rather than replacing it. Nothing else to do, and no terminal needed.

## Troubleshooting

| Problem | Fix |
|---------|-----|
| Installed fine, but never replies | Run `node dist/src/index.js --selftest --live`. If `credentials` fails, see [Signing in](#signing-in) |
| Bot not responding | Check `launchctl list \| grep ai-assistant`, look at `/tmp/ai-assistant.log` |
| Email auth expired | Re-run `gog auth add` (Gmail) or `node dist/scripts/ms-auth.js login --account <address>` (Outlook) |
| Gmail works, Calendar 403s with `accessNotConfigured` | The OAuth client's GCP project has the Gmail API enabled but not the Calendar API. Cloud Console → APIs & Services → Library → Google Calendar API → Enable, wait ~1-2 min. No re-auth needed. |
| Scheduled task not firing | Check `sqlite3 store/assistant.db "SELECT * FROM scheduled_tasks"` |
| Bot token conflict | Only one process can poll a Telegram bot token. Kill duplicates. |
| Slow responses | Normal for tool-heavy queries. Simple chat is fast, email+calendar lookups take 10-30s. |
| App crashes on startup (missing module) | The `/update` command only works if the app can start. See [Manual update](#manual-update) below. |
| `/update` returns "GitHub returned 404" | The install points at a private fork. Add `GITHUB_TOKEN` to your `.env` with a fine-grained PAT that has Contents read access on it. The public repo needs no token. |

### Manual update

When the app cannot start (e.g. a missing dependency crashes Node on launch), the in-app `/update` command is unreachable. Update manually instead:

1. Download the tarball for your platform from the GitHub release (or from wherever your installer sent it).
2. Stop the service:

   **macOS:** `launchctl bootout gui/$(id -u)/com.ai-assistant.service`
   **Linux:** `systemctl --user stop ai-assistant`
   **Windows:** `.\runtime\node.exe .\dist\scripts\service.js stop`

3. Extract the **app/** subtree from the tarball into your install directory. The tarball contains two top-level directories (`app/` and `runtime/`); you usually only need `app/`:

   **macOS / Linux:**
   ```
   tar -xzf ai-assistant-v*.tar.gz --strip-components=1 -C /path/to/install "./app/"
   ```

   **Windows (PowerShell):** Windows `tar` handles `--strip-components` and path filters inconsistently. Extract to a temp folder first, then copy:
   ```powershell
   mkdir $env:TEMP\havn-update
   tar -xzf "$env:USERPROFILE\Downloads\ai-assistant-v1.15.0-win32-x64.tar.gz" -C $env:TEMP\havn-update
   Copy-Item "$env:TEMP\havn-update\app\*" -Destination C:\Users\you\havn -Recurse -Force
   ```

4. Verify: `type VERSION` (or `cat VERSION`) should show the new version.
5. Test: run the app directly to confirm it starts without errors:

   ```
   ./runtime/node dist/src/index.js        # macOS/Linux
   .\runtime\node.exe .\dist\src\index.js   # Windows
   ```

6. Start the service again (reverse of step 2, or `.\runtime\node.exe .\dist\scripts\service.js start` on Windows).

Your `.env`, `skills/`, and `store/` are preserved because the tarball does not contain those files.

### Still stuck? Send a support request

Tell the bot `/support <what went wrong>` (or a bare `/support`, then describe the
problem when prompted). It drafts a support email from your description plus
auto-collected diagnostics — app version, OS and Node versions, enabled skill ids,
and a redacted excerpt of recent error-level log lines. It never includes your
`.env`, API keys, email addresses from logs, or message content, and nothing is
sent until you confirm with the Send button.

The destination is `SUPPORT_EMAIL` in `.env` (default `support@els-partners.com`),
sent through your connected Gmail account via `gog`. If no email account is
connected, the request is saved under `support-requests/` in the install folder so
you can send it manually.

### Ask for a feature

Send `/request <what you would like your assistant to do>`, or a bare `/request`
and describe it when asked. The assistant tidies your words into three short
lines (what, why, how often) and shows them with Send, Edit and Cancel. Edit
lets you write it yourself; what you send then goes as written. Nothing is sent
until you press Send, and you get a reference such as `REQ-7K3F`.

Only the request, your name, the assistant's name and its version are sent: no
logs, no skills list, no messages. It goes to `REQUEST_EMAIL` in `.env`, which
defaults to `SUPPORT_EMAIL`, through your connected Gmail like a support request,
with a subject starting "Feature request". If it cannot be emailed it is saved
under `feature-requests/` in the install folder. A box sends at most five a day.

## What's Next

- Add more skills as your workflow evolves
- Set up project tracking with `projects/` folders and `STATE.md` files
- Connect additional tools via MCP servers
- Set up a dashboard for monitoring (optional)

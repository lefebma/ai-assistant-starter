# AI Assistant Starter

A personal AI assistant that runs on Claude by default, or bring your own LLM (OpenAI, Gemini, Azure, self-hosted). Connects to Telegram (or Slack, Teams), reads your email and calendar, runs scheduled tasks, and learns your preferences over time.

Built and maintained by [ELS Partners](https://www.els-partners.com).

## What You Get

- A persistent AI assistant on your phone (via Telegram or other platform)
- Email and calendar awareness (Gmail, Outlook, or both — up to 2 of each)
- Scheduled tasks (morning briefing, reminders, monitoring)
- Drop-in skills system — see the matrix below
- Voice: send voice notes, get spoken replies, or have a live back-and-forth conversation on the voice page (needs an OpenAI API key, see [Voice](docs/SETUP-GUIDE.md#voice))
- Memory that persists across conversations
- Browser automation for web tasks
- A monthly audit of how you actually use it, and what you set up and never touched

### Skill matrix

Ships with these skills. The always-on ones need no key and no decision at setup; the rest are opt-in:

| Skill | What it does | What you need |
|---|---|---|
| **weather** | Current conditions + short forecast, for home or any city you name | Nothing (your city comes from the first chat) |
| **decision-log** | Append-only record of decisions — captures Why, Alternatives, What would change my mind | Nothing (always on) |
| **daily-briefing** | Start-of-day summary: weather, triaged email, calendar, loose ends | Nothing (always on) |
| **exec-interview** | Discovery interview that teaches the assistant your business, role, priorities and preferences | Nothing (always on) |
| **browse** | Reads live web pages with the bundled browser: pages that need JavaScript, pages behind a click, screenshots | Nothing (always on) |
| **gmail** | Read inbox, search, calendar via `gog` CLI | Gmail address (up to 2 accounts) |
| **outlook** | Microsoft 365 / Outlook.com mail and calendar via Microsoft Graph: inbox, search, read, drafts and reply drafts, today and date ranges, create events. Sends only an existing draft, only with the owner's approval | A one-time Microsoft sign-in per mailbox (up to 2 accounts); setup prints the command |
| **web-research** | Three-tier Perplexity research with citations. Added after setup | Perplexity API key |
| **apollo** | Apollo.io lookups + sequence reports. Added after setup | Apollo API key |
| **wordsmith** | Drafts prose in a focused writing call on your configured provider | Nothing (always on) |
| **antilibrary** | LLM-maintained Obsidian knowledge base. Added after setup | Obsidian vault path |
| **notion** | Read/search/create pages and databases. Added after setup | Notion integration token |
| **kanbanzone** | Generic Kanban Zone board CLI. Added after setup | Kanban Zone API key |
| **wordpress** | Drafts-only WP REST helper (no publish). Added after setup | Site URL + Application Password |
| **slack** | Posts and reads in your Slack workspace as the assistant's own bot (its own name, not yours). Optional, installed by hand | A Slack app and its bot token, see `templates/skills/slack/SKILL.md` |

Adding more is one folder away — see [Adding Skills](#adding-skills).

## Quick Start

Open **Terminal** (search for it in Spotlight) and run each step below.

### Step 1: Install Homebrew (if you don't have it)

Homebrew is a package manager for macOS. Most Macs don't have it pre-installed.

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

Follow the on-screen instructions. When it finishes, it may tell you to run two commands to add brew to your PATH. **Run those commands.** Then close and reopen Terminal.

Verify it worked:
```bash
brew --version
```

### Step 2: Install Node.js and Claude Code

```bash
brew install node
npm install -g @anthropic-ai/claude-code
```

Verify:
```bash
node --version    # should show v20 or higher
claude --version  # should show the Claude CLI version
```

### Step 3: Download and set up

Download the project from GitHub (no account needed):

```bash
curl -L https://github.com/lefebma/ai-assistant-starter/archive/refs/heads/main.zip -o assistant.zip
unzip assistant.zip
mv ai-assistant-starter-main my-assistant
cd my-assistant
npm install
npm run setup
```

The setup wizard asks for your messaging platform, then AI access, then three questions that default to no (email, voice, and whether to restrict websites), then your bot credentials, walking you through Telegram bot creation, and optionally installs a background service. Your name, the assistant's name, tone and city are asked in your first chat, and the time zone and weather location come from your city. Prefer a browser? `npm run setup:web` asks only for your Telegram bot and AI access, then the assistant asks the rest in your first chat.

### Step 4: Create your Telegram bot

1. Open Telegram on your phone, search for **@BotFather**
2. Send `/newbot` and follow the prompts to name your bot
3. Copy the token it gives you (the setup wizard will ask for it)
4. After setup, message your bot and send `/chatid`
5. Open `.env` in any text editor and paste your chat ID into `ALLOWED_CHAT_ID=""`

To edit `.env` from Terminal:
```bash
open -a TextEdit .env
```

### Step 5: Run

If you skipped the background service during setup:

```bash
npm start
```

Message your bot on Telegram. If it replies, you're live.

### Optional: Connect email

See [docs/SETUP-GUIDE.md](docs/SETUP-GUIDE.md) for Gmail and Outlook setup.

### Optional: Voice

Voice notes, spoken replies, and live conversation run on an OpenAI API key,
even when Claude does the thinking. Setup asks for it. Live conversation costs
about $0.05 per minute and needs Node 22. See
[docs/SETUP-GUIDE.md](docs/SETUP-GUIDE.md#voice).

### Optional: Run it on OpenAI, Gemini, or your own models

Claude on a Claude subscription is the default, but the engine is
provider-agnostic. See [docs/PROVIDERS.md](docs/PROVIDERS.md) for BYOK setup
(OpenAI, Google, self-hosted via any OpenAI-compatible endpoint), per-lane
engine routing, model certification, and usage reporting. Keep your API keys
in the encrypted vault: [docs/VAULT.md](docs/VAULT.md).

### Optional: Keep client names on this machine

`/private on` turns on a privacy filter: listed names and companies, email
addresses and phone numbers are swapped for placeholders before anything
reaches the AI service, and put back in the reply locally. See
[docs/PRIVACY.md](docs/PRIVACY.md).

## First Things to Try

1. **"Hello"** - verify personality
2. **"What's the weather?"** - test weather skill
3. **"Check my email"** - test email (if connected)
4. **Set up a morning briefing:**
   ```
   /schedule create "Morning briefing: weather, calendar, urgent emails" "0 7 * * *" --name "Morning Briefing"
   ```
5. **`/audit`** - after a few weeks, see how you have actually been using it

## Project Structure

```
CLAUDE.md              # Your assistant's personality, rules, and context
.env                   # Credentials (never committed)
skills/                # Drop-in skill folders (manifest.json + SKILL.md)
projects/              # Project state tracking (STATE.md files)
src/                   # Engine (TypeScript)
store/                 # SQLite database (auto-created)
seed-jobs.example.json # Example scheduled tasks
scripts/gmail-cleanup.ts # Zero-cost Gmail cleanup (replaces the LLM seed job)
```

## Adding Skills

Drop a folder into `skills/` with two files:

```
skills/my-skill/
  manifest.json    # triggers, priority, enabled flag
  SKILL.md         # instructions the AI follows
```

Tell your bot `/skill reload` to pick it up.

## Updating

Your assistant checks for updates automatically and includes the status in morning briefings.

To check manually:
```
/update
```

To apply an available update:
```
/update apply
```

Updates replace the engine code (`src/`, `package.json`, etc.) while preserving your files (`.env`, `CLAUDE.md`, `skills/`, `projects/`, `store/`). The service needs a restart after updating.

You can also check your current version with `/version`.

## Support

Setup assistance and custom skill development available from ELS Partners.
Contact: marc.l@els-partners.com

## License

Private. Provided under client agreement with ELS Partners.

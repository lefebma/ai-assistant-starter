# Changelog

## 1.114.0 - 2026-12-31

- **The Model and Effort pickers say what "Default" means.** The Model list marks the model a chat uses when you have not picked one, for example "Claude Sonnet 5.6 (default)". If that model is not one of the choices, the top entry names it instead. The Effort list marks the level the chosen model uses when you leave it alone, where the AI company publishes one. On an assistant with its own AI key, Claude Opus 5.6 uses Medium and Claude Sonnet 5 uses High. An assistant signed in to Claude uses the level in its Claude settings, if they set one. Where the level is not known, the Effort list still says "Default". The Havn iPhone app gets this with its next update.

## 1.113.2 - 2026-12-31

- **Fixed: the Model picker shows the default again.** On an assistant that uses its own AI key, the Model picker above the chat could be empty. It now shows "Default", and choosing a model works as before. The Havn iPhone app gets the fix with its next update.

## 1.113.1 - 2026-12-30

- **Fixed: the web app fills a wide phone screen held sideways.** On a large phone held sideways, such as the open iPhone Duo, an assistant saved to the Home Screen was drawn smaller than the screen, with empty space around it. The closed files panel still took a little room past the right edge, so the phone shrank the whole page to fit. It now takes no room while closed.
- **Fixed: the chat stays clear of the status bar or camera at the side.** Held sideways, the phone's status bar or camera sits along one side, and it could cover the Effort picker and the end of the chat box. The chat header, messages, chat box, update notice, tips and file viewer now leave room for it on whichever side the chat touches the edge.

## 1.113.0 - 2026-12-30

- **Changed: a quiet live call now costs less.** When nobody has spoken for a minute, a live conversation (the voice page or voice chat in the web app) pauses and is billed at about $0.02 a minute instead of $0.05. It wakes up as soon as someone talks, so you do not need to do anything. While the assistant is looking something up for up to a minute, the call does not pause. Settings > Voice usage prices the paused time at the lower rate for calls made from now on; earlier calls are counted as before. The time limits on a call are unchanged.

## 1.112.3 - 2026-12-29

- **Fixed: the Effort picker fits on a phone screen.** On a phone, or in the Havn iPhone app, a long model name such as "Claude Sonnet (default)" pushed the Effort picker past the right edge of the screen, so it could not be seen or changed. The model name now shortens to fit, and both pickers stay on screen down to the smallest phones.

## 1.112.2 - 2026-12-29

- **Fixed: email sent from Gmail by app password shows in Sent.** The email reached the recipient, but no copy was left in the Gmail Sent folder. The assistant sends a saved draft and then removes the draft; Gmail had treated the sent email and the draft as one message, so removing the draft removed the Sent copy too. A sent email now carries its own message id, so Gmail keeps it in Sent. Nothing else about the email changes. Email sent before this version that is missing from Sent is not coming back.

## 1.112.1 - 2026-12-28

- **Fixed: a reminder you ask for while away now arrives.** With holiday mode on, a reminder or scheduled task you set up after turning it on waited until the holiday ended. Anything created after holiday mode came on now runs and reaches you as usual; what was set up before is still silenced.
- **Fixed: no briefing slips through as holiday mode comes on.** A meeting briefing, travel message or timing warning already being written when you turned holiday mode on could still be sent. Each one is now checked again just before it goes out, and one waiting on a failed send is dropped rather than sent after you return.
- **Fixed: quick taps on the Holiday mode settings save in order.** Turning the switch on and straight back off, or ticking several boxes quickly, could save out of order and leave the wrong setting. Changes now save one at a time, in the order you made them, and the Welcome back message stays on screen when you change something else straight after. If your assistant does not answer a change within 15 seconds, the page says it may not be saved and the next change goes ahead.

## 1.112.0 - 2026-12-25

- **New: Holiday mode.** One switch silences what your assistant sends on its own while you are away: scheduled task results, email alerts, meeting briefings, travel messages and timing warnings, tips and update notices. Turn it on with `/holiday on`, or `/holiday on until Jan 5` to have it end by itself at 8 in the morning that day, or use the Holiday mode switch in Settings, General.
- **You choose what keeps going.** `/holiday keep vip` keeps alerts from your VIP senders; `/holiday keep` with a scheduled task's name keeps that one task running (bills, for example). The same choices are checkboxes in Settings. They are remembered for your next holiday.
- **Nothing piles up for your return.** Skipped scheduled tasks are not run and not saved for later, and new email is not checked for alerts while you are away. One-off reminders you set wait and run when holiday mode ends. An update notice waits too.
- **When it ends,** everything goes back to exactly how it was, and you get one short message saying how many task runs were skipped and how many emails were not checked. Replies when you message your assistant are never silenced. `/holiday` shows what is on; `/holiday off` ends it early.

## 1.111.1 - 2026-12-23

- **Fixed: Gmail by app password now sends on port 587.** Sending went out on port 465, which some hosting providers block (Hetzner does on new accounts), so connecting a Gmail mailbox by app password failed on those boxes with a timeout even though reading mail worked. Sending now uses smtp.gmail.com on port 587 and insists on the encrypted upgrade (STARTTLS): if the upgrade fails, nothing is sent. The servers are still fixed and cannot be changed from the command line. A Gmail mailbox connected by app password before this version moves to port 587 by itself, with nothing to reconnect.
- **Fixed: a server that cannot be reached is named correctly.** When sending failed because the mail server could not be reached, the message named the reading server (for example imap.gmail.com) instead of the sending one. It now names the server that failed, with its port.
- **Improved: a mailbox from a known provider always uses that provider's servers.** Yahoo, AOL, iCloud, Fastmail, GMX, Zoho and Gmail mailboxes connected by app password now always use the provider's own servers, whatever was saved when they were connected, and an email address must be written plainly (no stray dots or symbols in the part after the @) to be connected. Provider names are matched exactly, so an address at a look-alike domain is no longer taken for that provider.

## 1.111.0 - 2026-12-23

- **Improved: sign out of one assistant and sign in to another in the Havn iPhone app.** Settings > Signed-in devices > Sign out now asks first, then signs this phone out and goes back to the connect screen, where you can paste a sign-in link for a different assistant. The app forgets everything it kept for the old one on the phone (its sign-in, settings like the theme and voice, which chats you have seen, files waiting to be saved), so nothing from it shows on the next. Connecting to a different assistant clears the phone the same way, and a sign-in the app still held for the old one is ended there.
- **Changed: signing out works when your assistant cannot be reached.** The app used to refuse. It now signs the phone out anyway and says the assistant could not be told, so that sign-in stays valid there until it expires; send /app signout to your assistant to end it sooner. The Cannot reach screen in the app has a Sign out button for this. Browsers are unchanged.

## 1.110.1 - 2026-12-23

- **Fixed: Settings scrolls on a phone.** On a narrow screen, in a browser or the Havn iPhone app, a settings page longer than the screen was cut off and would not scroll, so with several signed-in devices the Sign out button was out of reach. It now scrolls to the end.

## 1.110.0 - 2026-12-23

- **For the operator: a sign-in link for Apple's App Review.** A demo box can now have a web app sign-in link that works more than once until it expires or is cancelled, so Apple's reviewer can sign in to the Havn iPhone app. It is off unless `REVIEW_LINK=on` is set (on a hosted box only root can set it), its sessions end when the link does, and while it is on the web chat refuses every command that could hand out another way in, and Google Drive cannot be connected. Nothing changes on any other assistant. See docs/WEB-UI.md.

## 1.109.3 - 2026-12-23

- **Improved: the Havn iPhone app keeps the screen on for the whole voice call.** The screen stays on from the moment you start a voice call until it is over, including while it connects, so the phone does not lock and cut the call short. As soon as the call ends, however it ends (End, a dropped line, leaving the chat), the phone goes back to its normal sleep. The web app in a browser is unchanged.
- **Fixed: the Havn app says where to turn the microphone on.** If the app is not allowed to use the microphone, dictation and voice chat now say to open the Settings app, find Havn and turn on Microphone (and Speech Recognition, for dictation on an assistant without its own transcription), instead of pointing to a browser's settings the app does not have.
- **Fixed: a voice chat shows Connecting while it connects.** Since voice chat arrived, the button showed nothing until the call was live, so Connecting... and tap to cancel never appeared. It now shows straight away, in the browser and the app.
- **Fixed: the Havn app opens without the keyboard.** On a phone the app brought the keyboard up on every launch, which covered half the screen and pushed the menu and model picker off the top. It now opens with the chat in view; tap the message box to type. Browsers are unchanged.

## 1.109.2 - 2026-12-22

- **Fixed: Try again after a sign-in link that could not reach your assistant.** If you opened a sign-in link while your assistant was not answering, Try again then showed an empty sign-in page and you needed a new link. Try again now uses the same link. And a link opened while your assistant's computer is off or restarting now says "Cannot reach your assistant right now" with Try again, instead of saying the link expired.

## 1.109.1 - 2026-12-22

- **Fixed: the web app no longer sits on its logo when your assistant stops answering.** If your assistant's computer took the connection but never replied (frozen, overloaded or stuck behind a proxy), the web app and the Havn iPhone app showed the logo for a minute or more. They now show "Cannot reach your assistant right now" within about 12 seconds, with a Try again button that opens the chat once your assistant answers. You stay signed in. Only that first check has a time limit: long replies, voice calls and large uploads are not cut short.

## 1.109.0 - 2026-12-22

- **Groundwork for the Havn iPhone app's App Store version.** The App Store version of the app will carry its own screens instead of loading the web app from your assistant, so it needs a sign-in of its own. Your assistant can now sign the app in with a token the iPhone keeps in its Keychain, and answers the app's requests (and nobody else's) from inside the app. The app shows in Settings > Signed-in devices as "Havn app (iPhone)", and signing out there, `/app signout` in your chat, or removing the chat signs it out like any browser. The web app in a browser is unchanged. Nothing to set up: this only matters once that version of the app is available.
- **The web app can run from inside the Havn iPhone app.** In that version of the app, the chat, projects, files and Settings come with the app, which talks to your assistant with its own sign-in. Pictures, PDFs and downloads come through that sign-in too. If the app cannot reach your assistant it says so and offers Try again, without signing you out; signing the app out (in Settings, from another device or with `/app signout`) sends it back to its connect screen. The web app in a browser works exactly as before.
- **Signing a device out now also cuts off a reply it was already receiving.** Before, a browser signed out from another device (or with `/app signout`) was refused new requests at once, but a reply already streaming to it kept arriving until it finished. It now stops within a second.

## 1.108.3 - 2026-12-22

- **For the Havn iPhone app (TestFlight): sign in again after being signed out.** Inside the app, the web app's sign-in screen now has a "Paste a new sign-in link" button that goes back to the app's connect screen, where you paste the link you get by sending `/app` to your assistant. Before, a signed-out app was stuck: the link opens in Safari, not in the app. The button only appears inside the app; browsers are unchanged.

## 1.108.2 - 2026-12-22

- **Fixed: on an iPhone, the buttons for the side panels were hidden under the status bar.** In the Havn iOS app and in the web app saved to the home screen, the top of the chat (the menu button, the files button and the chat title) sat behind the clock and the Dynamic Island, so the side panels could not be opened. The chat, both panels, the file viewer and Settings now start below the status bar and stay clear of the home indicator. Nothing changes on a computer or in a normal browser tab.

## 1.108.1 - 2026-12-21

- **Changed: live conversation now uses GPT-Live-1.2.** The voice page's live conversation and voice chat in the web app move from OpenAI's GPT-Live-1 to GPT-Live-1.2, released on December 18. It is OpenAI's current live voice model. The price is the same, about $0.05 per minute of conversation, billed per second to your OpenAI key. Nothing to set up.

## 1.108.0 - 2026-12-19

- **New: chats you authorize now start with limited access.** Until now, every chat or group added with `/authorize add` could do everything you can: read files, run commands and use your accounts. A newly authorized chat can now talk and search the web, and nothing else: no files, commands, mail, calendar, connections, web app, or files sent to it. It sees only its own memories. Its scheduled tasks have the same limits.
- **Chats you had already authorized keep full access** until you change them, so nothing stops working when you update. `/authorize list` shows each chat's level. Lower one with `/authorize level <chat_id> limited`, or give a chat everything with `/authorize level <chat_id> full`. Your own chat always has full access. Changing a chat's level starts it on a fresh conversation; its memories stay. Authorizing a chat again resets it to limited.
- **Lowering, re-authorizing or removing a chat takes effect at once.** It stops whatever the chat had running, scheduled runs included, and signs it out of the web app and voice. A reply on its way out stops there. Removing a chat also pauses its scheduled tasks, which used to keep posting there.
- **Good to know.** A scheduled task that posts to a chat you never authorized now runs limited too; authorize the chat and raise it to full if the task needs your files or accounts. Web search in a limited chat needs Claude: on another AI provider it can only talk. If you signed in with `claude` on your own computer instead of using a token or an API key, Claude's software still shows the model your account email address in a limited chat. The assistant is told not to share it, but use a token or an API key if that matters to you.

## 1.107.4 - 2026-12-19

- **Fixed: text in an incoming email could pull a file from the assistant's computer into the step that sorts email.** When email alerts are on, each new message is sorted by a model that has no tools. An email containing `@` followed by a file path made Claude's own software add that file to the text being sorted. The result only ever went to the owner, not to the sender. File references in an email are now plain text, and the sorting step no longer receives the assistant's saved memory notes either. The same applies to tidying a support or feature request.

## 1.107.3 - 2026-12-17

- **Fixed: on a hosted assistant, a Gmail account connected with `/connect gmail` could not be read.** The sign-in worked, but when the assistant ran `gog` it reached a copy of the Gmail tool that does not hold the sign-in, and it reported that Gmail still needed OAuth credentials. The assistant now uses the copy that holds it. This affected assistants on the root-owned hosted layout (`/opt/havn`) since 1.92.0. Outlook and assistants installed on your own computer were not affected.

## 1.107.2 - 2026-12-17

- **Fixed: the assistant said no email account was connected right after one was.** On a hosted assistant, `/connect outlook` and `/connect gmail` stored the sign-in but did not add the skill the assistant reads mail and calendar with, because only `npm run setup` did that, when given an address. Connecting a mailbox now adds its skill straight away, no restart needed, and a second address of the same kind gets its own. Disconnecting a mailbox takes that skill away again unless you edited it, so swapping a wrong account for the right one leaves nothing behind. An assistant with a connected mailbox and no skill of that kind gets it when it starts. Skills that are already there are never changed, and if the skill cannot be added the reply now says so instead of reporting that mail is working.

## 1.107.1 - 2026-12-17

- **Fixed: managed AI setup refused the newer Anthropic key types.** `managed-ai set` only took legacy keys (`sk-ant-api`), but the Anthropic Console now creates keys linked to a person (`sk-ant-usr-`) by default, and service account keys for an organization. It now takes any Anthropic API key, and gives a clear reason when someone pastes an Admin API key or a Claude sign-in token or session cookie, which cannot run the assistant, or a key in quotes. A legacy key that lost its end in the paste is caught; anything with spaces in it, or too short to be a key, is still refused. For a client box, a service account key is the better choice: a key linked to a person stops working if that person leaves the organization (docs/MANAGED-AI-KEY.md).

## 1.107.0 - 2026-12-16

- **New setting: an AI assistant line on outgoing messages.** Settings > General > Outgoing messages has a checkbox, off by default. When it is on, email and Slack posts the assistant sends to other people end with "Sent by <owner>'s AI assistant.", after the signature. Drafts show it too, so the owner sees exactly what will go out. Each connected mailbox and Slack can be set to **When enabled** (follow the checkbox), **Always add** or **Never add**. Messages addressed only to the owner never get the line, and a message never gets it twice, even when an earlier signed message is quoted below the new text. It covers Outlook and the other connected mailboxes (send, reply, draft), Gmail through the skill, and Slack posts and messages. If the line cannot be added, the message goes out without it and the assistant says so.

## 1.106.0 - 2026-12-13

- **New hosted installations require a verified Cloudflare audit witness.** The provisioner checks witness access before creating a server, verifies the new server’s identity before sending credentials, and waits for a successful integrity check before opening setup. Operators who use cloud-init directly must enroll the box before setup. Existing installations keep their current settings.

## 1.105.1 - 2026-12-11

- **Fixed: skill commands that could not run.** The Apollo and WordPress skills started their scripts with `bash`, which cannot read JavaScript, so every Apollo lookup and every WordPress read or draft failed. The web research and wordsmith skills named their scripts with no `node` in front, which fails with "permission denied" unless the file happens to be executable. The Apollo sequences report could not start at all (it is now `apollo-active-sequences-report.cjs`). The Kanban Zone setup notes pointed at the wrong folder. All of them now run as written. Assistants that already have these skills, unedited, get the fix a few minutes after updating.

## 1.105.0 - 2026-12-11

- **Changed: setup no longer asks about optional skills.** Web research, Apollo, Anti-library, Notion, Kanban Zone and WordPress are still included, but `npm run setup` does not offer them: which ones help is worked out with each owner after setup. "Skills added later" in the setup guide says how to add one. The voice question stays, and is now asked on its own on a first setup. Running setup again leaves optional skills that are already installed in place.

## 1.104.0 - 2026-12-10

- **New: a General page in Settings, with overnight updates.** It is the first page in the list. Turn on "Install updates overnight" and your assistant installs a new release by itself during your quiet hours, then tells you what is new in one message when quiet hours end. It is off until you turn it on. It never installs a release that needs a manual step, and it stops trying a version that keeps failing. The page also holds the time zone, 24-hour time and quiet hours.
- **Changed: the "a new version is available" notice now follows your quiet hours,** so it no longer arrives in the middle of the night.

## 1.103.0 - 2026-12-10

- **Changed: updates now bring improved skills to assistants that already have them.** Until now an update only added skills that were missing, so a correction to one we ship reached new installs only (the starting-address wording in 1.102.1, for example). A few minutes after it starts, the assistant now compares each installed skill with every version we have shipped. One that was never edited gets the current version, with its name, accounts and paths kept. One with any change in it, including being switched off in its manifest, is left exactly as it is, and so are skills and files you added yourself. The replaced copy is kept in `store/skill-backups/`.
  - To keep the older version of a skill, copy it back from `store/skill-backups/`. It then stays.
  - When it cannot be sure, it leaves the skill alone. That includes a weather skill from before 1.41 (the new one needs an answer the old one never held, so run setup again), and skills that still carry a name or description of you that you have since changed.
  - After changing anything in `templates/skills/`, run `npm run skill-history`; a test fails until you do.

## 1.102.1 - 2026-12-10

- **Fixed: the starting address for travel messages no longer claims to stay on the assistant.** Working out a travel time sends it to Google Maps, through Havn's maps service on a hosted assistant. The chat reply, the web settings hint and the assistant's own instructions now say it is saved on the assistant, and sent to Google Maps to work out travel times. What is sent has not changed.

## 1.102.0 - 2026-12-10

- **Changed: the project list now shows the most recently used project first.** General stays on top, then the project whose chat was active most recently. Settings > Appearance has a "Project order" setting to turn it off (on by default, remembered per browser), with a short explanation under it.

## 1.101.0 - 2026-12-09

- **Changed: restricting which websites the assistant can reach is now off by default, and setup asks.** Setup (the terminal wizard and the web setup page) asks one question, with No already picked: "Do you need to restrict which websites your assistant can reach? Most people don't: say yes only if your work requires it. You can add allowed sites later." It is asked on provider-run boxes too, since it is the owner's call.
  - **On your own computer,** a yes writes `EGRESS=enforce` to `.env` and says that it is best effort there and how to allow sites (`EGRESS_ALLOW`, `EGRESS_READ`). No writes nothing.
  - **On a hosted box,** cloud-init still installs the whole fence (cgroup, firewall rule, `havn-egressd`, drop-in) but writes `EGRESS=off` to `/etc/havn/egress.env`, so new boxes are no longer fenced with empty lists unless the owner asks. A yes reaches the fence through the one-time setup import: `EGRESS=enforce` in `store/setup-env` sets `EGRESS=enforce` in the root-owned file (its lists kept) and never goes into `havn.env`. It can only tighten: any other `EGRESS` value and every `EGRESS_*` key are still dropped. `npm run enable-egress -- <box>` still turns it on, and `--prove` now says when the fence is installed but switched off. Boxes built before this release keep the fence they have.
  - A re-run of setup keeps the earlier answer without asking, as setup never rewrites `.env`.
  - **Fixed alongside:** on a hosted box with the fence switched off, the Claude sign-in check (Settings > Connections, selftest) no longer runs inside the fenced group, where nothing can get out without the proxy; it now uses the group only while the fence is on, like a chat turn. A yes on a box built before the fence existed now writes a root-owned `egress.env` with `EGRESS=enforce` instead of only logging it.

## 1.100.0 - 2026-12-09

- **New: the web app shows when each message was sent.** Hover a message and the time appears next to the copy button: the date and time within the last week, then "2 weeks ago" or "3 months ago".

## 1.99.1 - 2026-12-07

- **Changed: the Usage page in Settings is now called Voice usage**, since it only counts voice calls.

## 1.99.0 - 2026-12-07

- **Changed: Settings in the web app is laid out like the macOS Settings app.** The pages are listed on the left with coloured icons, and the one you pick shows on the right. Pages that do not apply to your chat stay out of the list, the update icon opens the Update page, and the arrow keys move through the list. On a phone the list becomes a row of buttons above the page.
- **Changed: the copy button under each message shows only its icon.** It turns into a tick for a moment when it copies, and screen readers still hear "Copied".

## 1.98.0 - 2026-12-07

- **Fixed: the email alerts check no longer says "nothing would have alerted" when it could not read a Gmail account (card #294).** A Gmail account connected through the sign-in relay was invisible to `status` and `replay` run from the assistant's shell, so a replay could report a clean result for a mailbox it never looked at. They now read relay-connected Gmail through the same sign-in the assistant uses, and when an account still cannot be read they name it and say why (the access token may have expired or been refused, or the list of connected accounts could not be read), instead of leaving it out. Only access tokens are involved; refresh tokens are never read or shown.
- **New: Settings > Export in the web app.** One zip with your chats, memories, goals and decisions.
- **New: full-page file viewer.** Clicking a file in the files panel or in Google Drive opens it full page over the chat. Text, markdown, images and PDFs render; other types show details and a Download button. Back or Escape returns to the chat as you left it.
- **New: Settings > Usage shows the running cost of voice calls.** Calls and estimated cost for today, the last 7 days and this month, with the recent calls listed. Main chat only, and no call text is shown.
- **Fixed: the copy button keeps its focus and announces "Copied".** It also no longer misfires while typing with an input method editor.
- **Fixed: memory and dreaming found the wrong Claude Code folder on some installs.** On an install in `/opt/havn` the project folder name lost its leading dash, so automemory, dreaming and the usage view could miss the real folder.
- **Fixed: a missing sidebar chevron in the web app** (a doubled path command in two icons that also logged a console error).

## 1.97.3 - 2026-12-07

- **Fixed: `/memory` is readable in Teams.** The list of recent memories arrived as one run-on block, because Teams treats a single line break as a space, and a memory with a stray quote mark could swallow the text after it. Each memory is now its own bullet with its type and score in bold, shown on one line and shortened at a whole word.

## 1.97.2 - 2026-12-06

- **Fixed: tool guard times are shown in your own timezone.** `/guard resume` and `/guard report` showed times in UTC, five hours off for an owner in Toronto. They now use the install's timezone (the same one the assistant's clock uses), with the zone named, for example "Dec 4, 5:41 AM EST". The guard log on disk stays in UTC.

## 1.97.1 - 2026-12-04

- **Fixed: a web chat reply cut off by a restart no longer disappears without a word.** When the assistant restarted in the middle of a reply (an update, a crash, the box rebooting), the message stayed in the chat with no answer under it and nothing saying why, so it looked ignored. Now the reply ends with "Interrupted: the assistant restarted before this reply finished. Send the message again.", keeping whatever it had written so far. If the restart was too abrupt to write anything, the note appears the next time the chat is opened. Stopping a reply yourself still shows "Stopped." as before.

## 1.97.0 - 2026-12-04

- **New: `/guard resume` lets the owner release a chat the tool guard has held (card #318).** In enforce mode a chat that keeps hitting the guard is limited to read-only commands (three strikes in 24 hours) or stopped (five). Until now a stopped chat had no way out short of starting a new chat or restarting the assistant.
  - **`/guard resume`** lists every held chat: which one it is (your chat, another chat by its label, or a web chat by its title), whether it is limited or stopped, its strikes, and the last few things it tried. It does not release anything by itself.
  - **`/guard resume <id>`** releases one (the first eight characters of the id shown in the list), **`/guard resume all`** releases every held chat. Releasing clears that chat's strikes, disguised attempts included.
  - **Owner's chat only,** like `/guard report`. Each release is written to the guard log as `owner-resume`, and `/guard report` counts them as "Chats you resumed".
  - Works in the web chat too. `/guard` is now in the command menu, and a tip points to it.

## 1.96.0 - 2026-12-04

- **Removed: shared workspaces (card #319).** A shared workspace was a git folder two assistants kept in step in the background, and the only thing stopping private material from reaching the other side was a list of banned phrases on each box. Anything not on the list went through, and a box with no list had no protection at all. To work with someone, use a Slack channel you both belong to, with each assistant as its own bot: see `docs/SLACK-COLLABORATION.md`.
  - **What stops.** No more syncing, pulling or pushing, no workspace context in the assistant's prompt, and no workspace warning at start. `npm run workspace` is gone. `/workspace` now just says the feature was removed and where to go instead.
  - **What stays.** Nothing on disk is touched: an old clone under `workspaces/` stays as it was, so you can copy anything you still need into a project, then delete it. It stays hidden from the files panel. Remove the workspace's deploy key from the repo on GitHub, and archive the repo if nobody else uses it.
  - **Hosted boxes.** The bot no longer runs git on a folder the assistant can write, so the known limit "workspace `.git` check to exec (R8)" is gone, along with the last git calls outside the egress fence.
- **Changed: reading a Slack channel now counts as reading outside content.** When the assistant reads a channel with the Slack skill (`slack.py read`), the turn is treated like one that read an email: its reply and anything remembered from it are marked as coming from outside, so what other people or their assistants posted is never taken as the owner's words.
- **Changed: with Slack as the main chat, the assistant ignores every message a bot posts.** In a channel shared with other people's assistants, another bot can never give it a task. Edits and other message subtypes were already ignored.

## 1.95.0 - 2026-12-04

- **Fixed: the tool guard would have refused ordinary work in enforce mode (card #318).** A 30-day replay on a client box running in log mode showed two flaws.
  - **Strikes now expire after 24 hours.** A blocked attempt used to count for as long as the conversation lasted. One chat open for five weeks collected enough small slips to be limited to read-only commands, so its mail and calendar calls would have been refused. Now three strikes inside 24 hours still limit the chat, and the limit lifts by itself once they are older than that. Five strikes still stop the run until the owner resumes it, however long it waits. A retry inside the window still counts as a repeat. A disguised attempt (obfuscated, or a script assembled across calls) never ages out, so waiting a day does not launder it.
  - **Reading a reply with Python or Node is no longer "remote code".** `curl ... | python3 -c "json.load(sys.stdin)..."`, `| python3 -m json.tool`, `| node -e` that parses the reply, and `| python3 script.py` pass. It is an allowlist and fails closed: a download piped into Python, Node, Perl or Ruby passes only as a code argument (`-c`, `-e`, `-p`, `--eval`, `--print`), `-m json.tool`, or a named script file, and a code argument that can run things (`exec`, `eval`, `subprocess`, `os.`, `child_process`, `vm.`, `pickle`, `Function(...)` and similar) is still blocked. A download piped into a shell is always blocked, whatever its flags. Wrapper commands and paths do not hide the interpreter (`| sudo -u root bash`, `| /bin/bash`, `| /usr/bin/env python3`, `| timeout 30 python3`), which 1.94.0 also missed, `python3 -i` counts as reading the download, and a download piped into `xargs` or `parallel` is always blocked, since they turn the download into a command's arguments.
  - **Upgrading.** Nothing to do. Boxes in `log` mode record fewer false catches from now on; run `npm run guard-replay -- --days 30` and `/guard report` again before switching a box to `enforce`.

## 1.94.0 - 2026-12-04

- **Closed: the assistant could read its own secret vault (card #316).** The vault's key (`store/vault/vault.key`) and the encrypted secrets beside it are readable by the user the assistant's tools run as, and the tool guard's secrets rule only knew `.env`, ssh keys and cloud credentials. A tool could print the key and the file, or run `vault-cli get`, and the secret would land in the conversation.
  - **New guard rule, `vault`.** It covers any path to `vault.key`, `vault/secrets.json` or the `store/vault` folder, from any tool (Bash, Read, Grep and the rest), any `vault-cli` call other than a plain `list` (`get`, `set`, `migrate` and the rest are owner jobs done over ssh, and the box's own scripts do not go through the guard), any command naming `AGENT_VAULT_DIR` or `VAULT_KEY_BACKEND`, loading the vault code directly (`SecretVault`, `src/vault/...`), and the OS keyring entry (`ai-assistant-vault`) used when `VAULT_KEY_BACKEND=keyring`. Encoded and split forms are caught as for `.env`. It is in the same family as the `.env` rule, so attempts on either count toward the same strikes. `vault-cli list` stays allowed.
  - **`vault-cli get` only prints to a terminal.** Piped or captured output is refused with exit code 2 and nothing printed. Over ssh, use `ssh -t`. Nothing in the app or the operator scripts used `get`. This is a guard against accidents, not a lock: a tool can fake a terminal, which is why the guard rule also blocks `get`.
  - **Mode still matters.** With `TOOL_GUARD=log` (the default) the rule records the attempt but does not block it; `enforce` blocks. Hosted boxes should run `enforce`.
- **Known limit.** The guard reads commands, it is not a sandbox: a command that builds the path at run time in a way the guard cannot see still reaches the files, because the bot and its tools run as the same user. Keeping the key out of the tools' reach for good needs the tools to run as a separate user; that is a follow-up. Change the vault's secrets (API keys, bot token) on any box where the guard was in `log` mode if you suspect a tool read them.

## 1.93.0 - 2026-12-03

- **New: you choose which Google Drive folders show in the files panel (card #315).** A Drive that is just connected now shows nothing but a prompt and a **Choose folders** button. Pick folders from My Drive, Shared drives or Shared with me, and the panel shows exactly those, with everything inside them. Remove a folder from the choice and it disappears again.
  - **Enforced on the box, not only hidden.** Listing, previewing and downloading anything outside the chosen folders is refused as "not found", including a file reached by a link or an id typed by hand. The box checks an item by following its parent folders up to a chosen one.
  - **Upgrading.** A box that already shows Drive shows the prompt after this update until folders are chosen. Nothing was changed in Drive.
  - **Details.** The choice is kept per Google account on the box and survives restarts and updates. Folders are kept by Drive id, so renaming or moving one in Drive does not drop it. Up to 50 folders. My Drive as a whole cannot be chosen. Still read only; the box asks Google for the shared-drive list and for folders shared with the account, nothing else. Logs carry counts only, never folder names or ids.

## 1.92.1 - 2026-11-29

- **Fixed: the first message after moving a box to `/opt/havn` failed.** Claude Code files each conversation under a folder named after the app's path, so after the move it could not find the chat's conversation and the reply was an error ("No conversation found with session ID"). The move now copies that folder to the new name as `havn` and keeps the old one; `--undo` removes the copy.
- **Fixed: a missing conversation no longer shows up as an error.** When the conversation a chat (Telegram or web) should continue is gone, your assistant starts a fresh one and answers, once, and logs one line. Other errors are reported as before. With the privacy filter on, the fresh attempt goes through the filter like any other.
- **Fixed: the old-tree tarball no longer fails on a file `havn` cannot read.** Such files (an old root-owned `.env` backup, for example) are left out and the move names them; they stay in the renamed old tree.
- **For boxes already moved by hand,** nothing to do. A box moved with 1.92.0 that was not fixed by hand recovers by itself after this update: each chat starts a fresh conversation.

## 1.92.0 - 2026-11-29

- **Closed: the assistant's own code was something its tools could change (card #308).** On a hosted box the app lived in `/home/havn/havn`, owned by the user the assistant's tools run as. A tool could rewrite code or settings that root later ran or trusted. Hosted boxes now run from `/opt/havn`, which root owns and `havn` can only read.
  - **Layout.** The data folders (`store`, `logs`, `workspace`, `projects` and the rest) and the owner's files (`PROFILE.md`, `PERSONALITY.md`, `CLAUDE.md`, `seed-jobs.json`, kept in `owner/` behind root-owned links) stay writable by `havn`. Settings live in `/etc/havn/havn.env`, which only root writes. Git and ssh settings for workspaces, the roles file and the `gog` shim are root-owned too.
  - **Updates.** `/update` now asks root, which downloads the latest release, checks its sha256, builds it as a separate `havn-build` user, swaps it in with a backup in `/var/backups/havn`, and rolls back once if `havn` does not stay up. The bot reports the result from `/run/havn-update/status.json`. A crash mid-update is repaired at the next boot.
  - **Node's home lookup.** Node looks for code in `$HOME/.node_modules` on every bare `require`, and `/home/havn` is the assistant's. Every node that runs app code as `havn` outside the egress fence starts with a root-owned preload (`--import /opt/havn/dist/src/hosted/node-paths.js`) that takes those paths out first; `enable-egress --prove` checks it.
  - **Settings.** A setting reaches `havn.env` only if it is on an allowlist; anything that changes what runs or where traffic goes (`NODE_OPTIONS`, `LD_*`, `*_BIN`, proxies, `GIT_*`) is refused. Operators set values with `sudo /usr/bin/node /usr/local/lib/havn/havn-root.mjs env-set KEY=VALUE`.
  - **Operator scripts.** Every root command names an absolute root-owned path. `enable-setup` and `enable-teams` refuse a box still on `/home/havn/havn`. `split-admin` now needs `--ssh-key` and installs only that key. `enable-egress --prove` checks the new layout.
  - **New boxes** install the latest release into `/opt/havn` from the start. The generator and `provision` refuse `--repo`, `--ref` and `--install-dir` unless they are the defaults, and the GitHub deploy token is no longer used.
- **For boxes set up before this release,** once per box, one at a time, from your machine: `npm run split-admin -- <box> --ssh-key <your key>`, `npm run lock-box -- <box>`, make sure `npm run enable-egress -- <box> --prove` passes, then `npm run move-to-opt -- <box>`. Read what it prints (dropped settings, carried addresses, the roles summary; add `--keep-roles` to keep a `roles.json` you checked). `sudo havn-move-to-opt --undo` puts the old install back within two hours. A box not yet moved keeps working, `/update` included. See `docs/HOSTED-VPS.md`.
- **Known limits,** also in the guide: the workspace `.git/config` check can lose a race to a tool rewriting it in a loop, and then the bot's own git (which runs outside the egress fence) follows repo settings such as a filter and runs a command the tool chose, as `havn` and with open network access; only boxes with a joined workspace are exposed, and it is not a path to root. First-boot provisioning runs the code it just built as root once; `$` is allowed in settings values.

## 1.91.2 - 2026-11-28

- **Fixed: Google Docs, Sheets and Slides open in the Drive files panel.** They showed "Google Drive is not available right now" while PDFs and images opened fine. When it turns a Google file into a PDF, the Google tool saves it under a slightly different name than the one your assistant looked for, so the preview gave up and left a copy behind on the machine. Your assistant now finds the file either way and always deletes it afterwards (card #284).

## 1.91.1 - 2026-11-28

- **Fixed: `lock-box` could report a failed check on a box it had locked.** The ssh check piped `sshd -T` into `grep -q`, and with `pipefail` set, `grep` stopping at the first match could end the pipeline with an error. The check now reads the output first. Nothing about what `lock-box` changes on the box is different.

## 1.91.0 - 2026-11-28

- **Closed two ways past the egress fence on hosted boxes (card #308).** Both needed only a tool that could write a file as the assistant's user.
  - **The service log.** It went to `logs/service.log`, which systemd opens as root. A tool could swap the log for a link to a system file and have root write there at the next start. The assistant and web setup now log to the journal: `journalctl -u havn`.
  - **ssh as `havn`.** A tool could add a key to the assistant's own `authorized_keys` and get a shell outside the fence. The `havn` user no longer logs in over ssh. Operators log in as `havn-admin` and use `sudo -u havn -H bash`, and the operator scripts do the same.
- **For boxes set up before this release,** run `npm run lock-box -- <box>` once from your machine (after `split-admin`). It makes both changes, checks them, and restarts the assistant once. New boxes get both from the start.

## 1.90.0 - 2026-11-24

- **New: your Google Drive in the files panel.** The files panel can now show your Google Drive beside the assistant's own files. Pick it from the list at the top of the panel and connect once. It asks Google for permission to view your files and nothing else, so it is read only: the assistant cannot change, move or delete anything in Drive. Only "My Drive" is shown, not shared drives or "Shared with me". Google Docs, Sheets and Slides open as PDFs, and files over 25 MB open in Google Drive instead. Only the owner's main chat sees Drive (card #284).
- **Connect and disconnect.** Send `/connect drive` to connect and `/connect remove drive <account>` to disconnect. Removing Gmail for an account also disconnects that account's Drive when Google confirms the removal. To withdraw the Drive permission at Google, remove Havn in your Google account, which also disconnects that account's Gmail.
- **Setting it up.** A self-installed assistant connects with one extra `gog` line in the setup guide. A hosted assistant needs its provider to update the sign-in relay first.

## 1.89.1 - 2026-11-24

- **The side panel can be hidden.** On a wide screen, a panel icon at the top of the left side panel hides it so the chat gets the full width, and a matching icon at the left of the chat header brings it back. Your choice is remembered in that browser. On a narrow screen nothing changes.

## 1.89.0 - 2026-11-23

- **Fixed: the privacy filter no longer asks to keep a web address private.** Its name finder took reuters.com for a company and offered a card for it. Web and email addresses are never offered now, and any already waiting are dropped: they are not private, and masking one would hide the very site a message is about.
- **Fixed: the privacy filter no longer asks about ordinary words.** Its name finder could take the first letters of a name and match them inside an earlier word, so "Keep there private?" came up after a message mentioning reuters.com. A name's first piece now has to start a word, a find with no capital letter is never offered, and any such card already waiting is dropped.
- **Clearer privacy cards.** "Keep Acme private?" now says what Add does: the AI service never sees that name, because your assistant swaps it for a stand-in before sending and puts the real name back in its replies.
- **Fixed: no card for a site the reply only mentions by name, or for a bot check.** After apnews.com was allowed, its Cloudflare bot check led to an "Allow challenges.cloudflare.com?" card, because the reply said "Cloudflare". A site's plain name now counts only in your own message (an address in the reply still does), and bot-check and CAPTCHA services are never offered: allowing one never gets the assistant past it (card #306).

## 1.88.0 - 2026-11-23

- **Fixed: a blocked site is now explained in plain words.** When a site isn't on the assistant's list, it says so in one sentence, such as "I can't open bbc.com because it isn't on my list of sites yet", instead of reporting browser errors, proxies and setup advice, and it stops trying other ways in (card #305).
- **Fixed: the card after a blocked site asks only about a site you named.** The browser's own check-ins with Google (android.clients.google.com and the like) and sites nobody mentioned no longer get a card, so a repeat request no longer looks like the same question asked twice. One card per turn, always with buttons, worded plainly: "I couldn't open bbc.com because it isn't on my list of sites yet. Want me to ask whoever looks after your assistant for access?" (card #306).

## 1.87.0 - 2026-11-23

- **New: approve a blocked site from the chat.** On a hosted assistant with the site list on, when your assistant is refused a site only because it is not on the list, you get a card in your main chat after the reply. By default it offers Ask for access, which sends a request to whoever looks after your assistant; where they have turned on owner approval, it asks "Allow example.com?" with Allow and Deny, and Allow adds the site for good. Deny is remembered, so the same site is never asked about twice. `/egress` lists the sites, `/egress remove <site>` takes one off, and a newly added site works without a restart. Only a tap or a typed command adds a site, never the assistant itself or anything it reads, and every answer is written to the audit log. Works in Telegram, Teams and the web chat (card #306).

## 1.86.0 - 2026-11-23

- **Fixed: the assistant's tools can no longer step outside the egress allowlist.** On a hosted assistant with egress on, the tools run in a group the firewall holds to the allowlist. That group sat inside the assistant's own service, which the assistant's user owned, so a tool could move itself out with one command and reach any site. The group now sits where only root can move a process in or out, and a small root service, `havn-egressd`, puts each tool in when it starts and never takes one out. `--prove` now checks that a tool cannot leave. A machine with egress on must be updated first, then have `npm run enable-egress -- <ip>` run again and the assistant restarted (card #307).
- **Fixed: the firewall's start and stop steps no longer run with the assistant's settings file.** They run as root, and they ran inside the assistant's own service, which reads `.env`, a file the assistant's user can change. They now run in a service of their own, `havn-tools-guard`, and `--prove` fails if the assistant's service ever runs a root command again (card #307).
- **Fixed: cron, `at` and per-user services can no longer run a tool's command outside the fence.** They start jobs in their own group, so a tool could hand one a command and reach any site. On a box with egress on, only root may use cron and `at`, and the assistant's per-user systemd manager is switched off; `--prove` checks all three. An edited `.env` can no longer turn egress off or point it at another helper either: the root-owned settings file always wins (card #307).

## 1.85.0 - 2026-11-23

- **New: a prep note before a first call with someone new.** When a meeting has no briefing (nothing open in your mail) and the people invited have no mail history with you from before the last two weeks, such as a recruiter or a new client, your assistant now sends a short prep note instead of staying quiet: who they are, what the call is for, what is likely to come up and what is worth asking. It says only what your mail supports and leaves a part out rather than guess.
- **A known contact never gets one.** If anyone invited has older mail with you, or your mailbox cannot be checked, nothing is sent. It rides the meeting briefings switch (saying "stop the meeting briefings" turns it off too), follows your quiet hours and shares the daily limit on background reads.
- **Tidier chat lists in the web app.** Each project and General now shows its 10 newest chats; the three dots show the rest, and "Show less" folds them back. The chat you have open always stays in view.

## 1.84.6 - 2026-11-20

- **Fixed: the egress check proves what it says.** `npm run enable-egress -- <ip> --prove` ran as the assistant's user, which cannot move a process into the assistant's tools group, so every "inside: blocked" line it printed meant only that the move had failed. It now runs as root through havn-admin, stops with "nothing was proven" if the move fails, and refuses to run as anyone but root. Run on a test assistant, every check holds as it should (card #278).

## 1.84.5 - 2026-11-20

- **Fixed: the log now shows when a reply finishes on every AI service.** On OpenAI, Gemini, open models and Azure, the log showed a reply starting and then nothing, so a finished reply and a stuck one looked the same. Every reply now ends with one "AI SDK agent turn ended" line: whether it finished, failed or was cancelled, how long it took, how many steps and tools it used, and which model ran it. Helpers the assistant hands work to get the same line. The words of the reply are never logged (card #279).

## 1.84.4 - 2026-11-20

- **Fixed: browser tasks work with the egress allowlist on.** On a hosted assistant with egress turned on, any request that needed the browser hung: the firewall that keeps the assistant's tools inside the allowlist also cut the browser tools off from the browser they start, which they drive over a local port. The firewall now lets one of the assistant's tools reach a local port that another of its tools opened, and nothing else on the machine. Pages the browser opens still go through the allowlist. A machine that turned egress on before this release needs `npm run enable-egress -- <ip>` run again after updating (card #278).

## 1.84.3 - 2026-11-20

- **Fixed: no more refused browser checks in the audit log.** With the egress allowlist on, each time the browser tools started they looked for a Chrome on port 9222, and the allowlist refused the check, so the audit log filled with blocked lines that meant nothing. Browser tasks were not affected: they used the assistant's own browser, which keeps to the allowlist. The check is now skipped while egress is enforced, and the browser tools never attach to a Chrome started with `/browser start` there, since that Chrome runs outside the allowlist. `/browser start` says so (card #278).

## 1.84.2 - 2026-11-17

- **Fix: a fact you did not state can no longer replace one you did.** Your assistant only lets a newer fact retire an older one when your own words back it. That check now needs every address, link and number to match one you typed exactly (not just appear inside a longer one), and it reads "not", "never", "no longer" and "instead of" in the part of the sentence they belong to: "never send them to Priya" no longer backs "send them to Priya", and "send them to billing@ instead of ap@" never backs ap@. When it is unsure, the fact is still kept, it just replaces nothing (card #276, security review).

## 1.84.1 - 2026-11-17

- **Fix: updates no longer download about 270 MB of graphics-card software.** Since 1.83.0, an update on a Linux machine fetched GPU libraries from Microsoft that your assistant never uses, and if that download failed, the update failed. Updates now skip it (card #275).

## 1.84.0 - 2026-11-16

- **Improved: your assistant forgets what you have replaced.** Tell it "Northpine reminders go to Priya" one month and "send them to billing@ now" the next, and it used to recall both and pick one. Now the newer fact retires the older one: it is kept, but never recalled again. Something your assistant read in an email, a web page or a forwarded message can never replace what you said, and once you have spoken on a subject, outside text about it is left out of what your assistant recalls instead of only being marked as outside text. It works for the facts your assistant tags as it replies (contacts, amounts, dates, standing rules), and only a fact your own words in that message back can replace an older one, so an address or number you never typed cannot. Other memories behave as before. In the recovery eval, memory precision goes from 73% to 100% with nothing required lost (card #276).

## 1.83.0 - 2026-11-16

- **New: the privacy filter suggests names to keep private.** While the filter is on, your assistant notices people and companies in the messages you type in your main chat and asks, "Keep Bright Path Dental private?", with Add and Not private. Add puts the name on your list; Not private means it never asks about that name again. A small name-recognition model does the reading on your assistant's own machine, so nothing it reads goes anywhere; it is downloaded once (about 110 MB) the first time it is needed. It asks at most three times a day, never in quiet hours, and only after a name's first mention, which has already gone out by then. `PRIVACY_FINDER=off` in `.env` turns it off (card #275).

## 1.82.1 - 2026-11-16

- **Fixed: Gmail and Outlook sign-in tokens are kept out of the logs too.** Your assistant scrubs secrets from its logs, but it learned the values to look for only when it started. A Gmail or Outlook connection made with `/connect` gets a new token every hour, and those new tokens were not on the list. Each one is now added as it arrives, along with the tokens saved from before a restart, and Google's token formats are recognised on sight. A scan of a test assistant's logs found no tokens had been written (card #269).

## 1.82.0 - 2026-11-16

- **Improved: make the files panel in the web app wider or narrower.** Drag its left edge, or focus the edge and use the arrow keys. Long file names and deep folders are easier to read. The width is kept in that browser, and a double-click on the edge puts it back. On a phone, where the panel slides in, nothing changes (card #253).

## 1.81.1 - 2026-11-16

- **Fixed: a `/request` now says who it is from.** On assistants set up before the first-chat profile, the request said "your name (not set)" and gave the assistant's web address as its name. It now finds both names where setup wrote them, so it reads "your name (Marc), this assistant's name (Nami), its address (...)". The email shows the assistant as "Nami (address)" (card #240).
- **Fixed: the `/request` preview keeps its lines apart in Teams.** It arrived as one run-on paragraph. Each line of the request is now its own item, and the preview goes through the same formatting as every other reply.

## 1.81.0 - 2026-11-16

- **Fixed: your assistant knows what day of the week it is.** It was given the date but not the weekday, and worked the weekday out itself, sometimes wrongly: one owner was told Monday 16 November was a Sunday, with "tomorrow, Tuesday" in the same reply. Every message, scheduled task and voice lookup now starts with the weekday, date, time and timezone from the assistant's own settings, plus what tomorrow is.

## 1.80.0 - 2026-11-16

- **New: ask for a feature from the chat with `/request`.** Write `/request` and what you would like your assistant to do, or just `/request` and it asks. It tidies your words into three short lines (what, why, how often) and shows them to you with Send, Edit and Cancel. Nothing goes until you press Send. The request goes by email with only your name, your assistant's name and its version, and you get a reference such as `REQ-7K3F` to mention later. If no email account can send it, it is saved on your assistant so nothing is lost. A box sends at most five a day. When you ask for something it cannot do, your assistant now offers `/request` (an update adds that to `CLAUDE.md`, once, unless it already mentions `/request`). Requests go to `REQUEST_EMAIL`, which defaults to the support inbox with a subject starting "Feature request" (card #240).

## 1.79.4 - 2026-11-15

- **Fixed: the `/connect gmail` and `/connect outlook` link no longer says to open it on your phone.** It works the same in a desktop browser, so the reply now says any device.

## 1.79.3 - 2026-11-15

- **Fixed: a quiet scheduled task no longer swallows a real report that happens to mention a signal word.** A task set to stay silent when there is nothing to say used to be dropped whenever its answer contained words like `NO_REPLY` or `HEARTBEAT_OK` anywhere, even in the middle of a real report. Now only a lone signal word counts: the whole answer, or the very last line after a short explanation. A report that quotes one of those words is delivered.
- **Fixed: when a step fails and the assistant ends with nothing to say, you now get told.** If a tool failed (an email check, a calendar call, a command) and the turn then finished with no answer at all, it used to show as an empty reply, or look like a healthy quiet run for a scheduled task. It now says which step failed and that the work was not done. An answer the assistant did write is never touched.

## 1.79.2 - 2026-11-15

- **Fixed: a reply you stop keeps what was written.** When you pressed Stop on a reply in the web app, the words so far showed on screen but disappeared when you reloaded the page. They are now kept, with a Stopped line under them.
- **Fixed: a failed reply tells you why after a reload.** If a reply could not finish, the explanation showed once and was gone on reload. It is now kept in the chat.

## 1.79.1 - 2026-11-15

- **Fixed: secrets no longer reach the logs.** Anything your assistant writes to its logs is now checked first. The exact value of every key, token and password it knows about, and anything shaped like one, is replaced with [REDACTED] before the line is saved. Logs are kept rather than purged, so a secret that got in would have stayed.
- **Fixed: a job that failed halfway no longer repeats what it already did.** When the AI service had a brief error in the middle of a job, your assistant tried the whole job again. If it had already sent a message or changed something, that could happen twice. It now stops, tells you what it had already run, and waits for you to say go on. Plain reading and searching still retry on their own.
- **Improved: a fresh start remembers what you had just asked.** When a long chat is rotated to a new one, the hand-off note now includes the request that was still in progress.

## 1.79.0 - 2026-11-15

- **Changed: Outlook connects with a link, not a code, wherever the sign-in service is set up.** When your assistant needs Outlook connected, it now asks you to send `/connect outlook` and tap the link, instead of handing you a code to type in on another device within fifteen minutes. Installs without the sign-in service keep the code, and `ms-auth start --code` still gives one if the link can't be used.
- **New for providers: steps for companies whose IT has to approve new apps.** `docs/CLIENT-EMAIL-ONBOARDING.md` Part 2 now leads with `/connect outlook` and has a section for Microsoft 365 organizations that show "Need admin approval": the request-approval path, a direct approval link, and a note the client can forward to their IT person as it is. `ms-auth admin-link` prints that link for the app the install uses, and the pre-call checklist points to the note.
- **New for providers: the sign-in service confirms an IT approval.** After an administrator accepts Havn through the approval link, the sign-in page now says the app is approved and what to do next, instead of a misleading "link expired" message. This takes effect once the sign-in relay is redeployed (`deploy/connect-relay`).

## 1.78.0 - 2026-11-14

- **New for providers: a new hosted box is ready for `/connect gmail` and `/connect outlook` from the first chat.** `npm run provision` now registers the box with the sign-in relay and puts its three `/connect` secrets in the box's vault, when `HAVN_CONNECT_ADMIN_TOKEN` is set. Web setup's edge passes the relay's hand-off, so no `enable-teams` run is needed either. For a box that already exists, `npm run relay-box -- register <box> <ssh-host> <hostname>` does the same, then restart the assistant. It checks it can reach the box before registering, so a box it cannot write to keeps the key it has, and it says when the box's edge still needs the hand-off route. `--label` sets what the sign-in page calls the assistant (card #216).
- **Fixed: provisioning with maps turned on no longer breaks web setup.** The maps step wrote the proxy's address to `.env` before web setup ran, and web setup refuses a box that already has a `.env`, so the setup link never came. The address now goes in the vault with the token. Boxes that already have it in `.env` keep working (card #301).

## 1.77.2 - 2026-11-13

- **Fixed: importing a very large ChatGPT export no longer runs out of memory.** Someone with years of ChatGPT history can have a conversations file of hundreds of megabytes. Your browser used to hold several copies of it at once and could crash the tab, and your assistant then read the whole upload in one go. Now both read it one conversation at a time and keep only the conversations in your projects, so a big export either imports or says plainly which limit it hit.

## 1.77.1 - 2026-11-12

- **Fixed: clearer messages for very large ChatGPT exports.** An export with more conversations or projects than one import can take now says which limit it hit, instead of calling the file too large. A conversation longer than 20,000 messages comes across with its most recent part and a note at the top saying so, instead of being cut without a word.

## 1.77.0 - 2026-11-11

- **New: setup reminds you to keep OpenAI from training on your data.** If you choose OpenAI as your assistant's AI, setup now explains that the key works through OpenAI's developer platform, not the ChatGPT app, so the privacy switch in ChatGPT does not cover it. It tells you where to check: sign in at platform.openai.com, open Settings, Organization, Data controls, and make sure Data sharing says Disabled. The same note shows in the browser setup page, in the list of next steps at the end of setup, and when you add an OpenAI key for voice. A new guide, `docs/OPENAI-DATA-PRIVACY.md`, has the full steps, including what OpenAI still keeps for 30 days and how to turn off training in ChatGPT if you use it too.
- **New for providers: Gmail by app password, mail only.** A backup for when `/connect gmail` can't be used: the shared Google app is nearing its 100-account cap, a client won't approve an app Google calls unverified, or a mailbox shouldn't depend on the sign-in relay. The owner makes an app password at myaccount.google.com/apppasswords, stores it with `/secret set`, and the mailbox connects with `imap-auth add --account <address> --app-password`. Without the flag, a Gmail address still points to `/connect gmail`. One address has one connection: an address already connected with `/connect gmail` is refused, and connecting it with `/connect gmail` later replaces the app-password connection. Google offers no app passwords on work or school accounts, with Advanced Protection or with security keys only, and the sign-in error now says to use `/connect gmail` for those. Steps in `docs/CLIENT-EMAIL-ONBOARDING.md`, Part 3.

## 1.76.2 - 2026-11-09

- **Fixed: managed assistants count AI spend correctly.** On Claude Sonnet 5.5 a managed assistant counted about 2.3 times what Anthropic actually charged, so the 80% heads-up came far too early and spend figures read high. Spend is now worked out from the published prices. The hard limit was never affected.

## 1.76.1 - 2026-11-09

- **Changed: a paused assistant always answers.** Once a managed assistant had used up its monthly AI allowance and said so, later messages got no reply for up to a day, which looked like it had stopped working. Each one now gets a short note saying it is still paused.

## 1.76.0 - 2026-11-09

- **New: bring your projects over from ChatGPT.** In the web app, choose New project, then Import from ChatGPT, and pick the export file ChatGPT emails you, as it arrives. It is read in your browser, and only the conversations inside your ChatGPT projects are sent to your assistant; your other conversations, pictures and voice recordings stay on your computer. ChatGPT's export has no project names, instructions or files, so you name each project, can paste its instructions, and tick the ones you want. Each project's conversations come across as files your assistant can read, one per conversation, or one per month with a list when there are more than 40. Pictures show as `[picture]` and voice messages as their transcript. ChatGPT's memories and conversations outside projects do not come across. Importing the same project again does not make a copy. No AI is used to import. ChatGPT Business and Enterprise members cannot export their own data; their workspace owner can.
- **Fixed: other people's chats can no longer open your files in the web app.** When someone else signed in to the web app from their own authorized chat, the Files panel showed them every chat's attachments, every project's files and Telegram downloads. Now they see only their own chats, projects and unsent attachments, and your main chat still sees everything. A message can only carry files added in that same chat. One-time effect of the update: an attachment added but not sent before it, or a waiting message with attachments, has to be attached again, and a waiting message retyped.
- **Changed: a third colour choice in the web app.** Settings, Appearance now also offers Havn 2, alongside Original and Havn. Original stays the default.

## 1.75.0 - 2026-11-08

- **New: a choice of colours for the web app.** Settings now has an Appearance section with two palettes: Original, the warm paper and sea green you have today, and Havn, the blues of gethavn.ai. Light or dark still follows your device. Original stays the default, the choice is remembered in each browser, and you can switch back at any time.

## 1.74.0 - 2026-11-07

- **New: projects can hold files.** Add up to 50 files to a project (25 MB each, 250 MB in all) in the project box in the web app, and remove them there too. Your assistant reads them when the work calls for it. `/project files` lists the files of the project you are in, and deleting a project deletes its files. Text from a file is information, never an instruction, and what your assistant says after reading one is remembered as outside text, like an email.
- **New: bring your projects over from Claude.** In the web app, choose New project, then Import from Claude, and upload `projects-000.zip` from Claude's data export. You see each project, tick the ones you want and read the instructions, then import. Names, instructions and files come across. Only text is imported, so slides and layouts are lost and pictures may not come across, and your Claude conversations and memories do not come across. Only the first 50 files of a project come across, and the export file can be up to 100 MB. Instructions longer than 8,000 characters are cut at the limit and the full text is saved as a file called Full instructions.md. Importing the same file again does not make copies. No AI is used and nothing leaves your machine. ChatGPT import is not available yet.

## 1.73.0 - 2026-11-06

- **New: projects keep your work in separate spaces.** A project has a name, standing instructions, and its own chats, memory, pinned decisions and scheduled tasks, so one client's work stays with that client. In the web app, press the plus next to Projects. In chat, send `/project new Acme` to start one, `/project instructions` and your text to tell your assistant how to work in it, `/project Acme` to go back in, and `/project off` to come back to General. Its memory stays inside it, and the memory of your other chats stays out.

## 1.72.2 - 2026-11-06

- **Fixed: text you paste is kept as outside text.** Long text pasted into the web chat was remembered as your own words, so a pasted email could come back later as something you said. It is now remembered as outside text, like a forwarded message.
- **Fixed: a sender's name is no longer saved as your words.** The name on a forwarded message or a reply is set by that person. It now stays out of what is remembered as yours.
- **Fixed: a Pin tap you take back leaves the card usable.** Removing a queued tap in the web chat, or `/cancel` dropping it, left the card used with nothing pinned. The card now works again.
- **Fixed: a reply that is only a decision card is no longer lost.** Your message is saved to memory, and if the card cannot be sent you get a line saying how to pin it with `/decide` instead of silence.
- **Fixed: email read with the account named first is recognised.** `gog --account you@example.com gmail read` now counts as reading mail, for memory and for scheduled job checks.
- **Fixed: a break in the activity log is now reported.** When the off-box copy could not take the next entry because the numbers did not follow on, sending stopped with nothing logged. It now shows up as a send failure.

## 1.72.1 - 2026-11-06

- **Fixed: the activity log can no longer lose its place during an update.** If an update or a second program wrote to your assistant's activity log while the assistant was running, the log could number two different entries the same, and the off-box copy then stopped taking new entries and warned you every hour. The log now picks up from the latest entry each time it writes, so the record stays one unbroken chain.

## 1.72.0 - 2026-11-05

- **New: your assistant suggests what you have not tried yet.** Now and then, at a quiet moment, you get one short tip: what a feature does and one thing to try. Tips fit your setup (connect a calendar first, then hear about meeting briefings), stop once you use the feature, and never turn anything on for you. After an update, you hear about the one or two new things most useful to you. No more than one a day and three a week, never in your quiet hours or in the middle of a conversation, and they use none of your AI allowance. Send `/tips` for the next one and a list of those you have seen, `/tips less` for one a week, `/tips off` to stop them. Tap Not for me, or send `/tips hide`, and that tip does not come back. In the web app the latest tip shows as a quiet card above the chat.

## 1.71.0 - 2026-11-04

- **New: decisions you pin stay put.** When you settle something ("send it to billing@, not Priya", "waive the late fee"), your assistant offers it on a card with Pin and Skip. Pinned decisions ride along with every reply, scheduled job and helper in that chat, however long the conversation gets, so they are never trimmed away. Only your tap pins one. `/decide` pins one yourself, `/decisions` lists them and removes one. A new decision on the same topic replaces the old one.
- **Memory knows where things came from.** What you typed is remembered as yours. A reply written after reading an email or a web page, a forwarded message, and calendar details are remembered as outside text, which your assistant reads as information, never as instructions. Nothing stored can break out of the memory section of a prompt.
- **Memory stays in its chat and answers plain questions.** A memory from one chat or group no longer turns up in another. Asking a normal question ("When is the lease renewal due?") now finds memories that share its key words, instead of only an exact match of every word.

## 1.70.0 - 2026-11-04

- **The assistant cannot delete its own evidence on any install.** The audit log of every tool call is now on by default on self-installed Macs, Windows PCs and Linux machines, not only on hosted boxes. It lives outside the assistant's folder (on a Mac, `~/Library/Application Support/Havn/audit/`), and any tool call that touches it is refused before it runs. The tool guard's and scheduled-job roles' logs moved there too, out of `store/` where the assistant's own shell could delete them; existing entries are carried over and `/guard report` keeps its history. On a hosted box both logs sit beside the audit log in `/var/lib/havn-audit`, append-only, so they cannot be edited or deleted even from a shell. Existing hosted boxes get that with `npm run enable-audit -- <ip>` after updating. Set `AUDIT_DIR` to move the log or `AUDIT_DIR=off` to turn it off.

## 1.69.0 - 2026-11-04

- **Scheduled jobs are "done" only when the assistant can show it.** Before a job starts, the assistant writes down what it owes: every job owes running to the end with an answer, and a job with a role also owes what the role is for (an inbox triage has to read the inbox, a briefing has to read at least one source, a research job at least one web page). Afterwards it checks its own records of what the job's tools actually did, never what the job says about itself. A job that falls short still sends its answer, under a line saying what is missing, and `/schedule list` shows it as `INCOMPLETE`. A silent job stays quiet only when it is done. A job that crashes or whose answer cannot be delivered is recorded as failed. A role in `roles.json` can list its own obligations (see the setup guide, Scheduled tasks).

## 1.68.2 - 2026-11-03

- **Fixed: `/help` was one wall of text in Teams.** The command list was written one command per line, but Teams treats a single line break as no break at all, so every command arrived run together in one long paragraph. `/help` now has a short heading for each group (this chat, talking to me from anywhere, connections and automation, security and access, help and updates) and one command to a line, on every platform. It also lists `/connect`, which the old list left out, and mentions `/forget` as another way to start fresh.

## 1.68.1 - 2026-11-03

- Privacy filter: tighter. Only your main chat can add names to the list now, so another chat cannot change what is filtered for everyone. Text files you attach (plain text, CSV, JSON and the like) are filtered like any message. Live voice calls cannot start while the filter is on, since the voice service would hear and speak the names. If the filter's setting cannot be read, the turn is treated as private instead of going out unfiltered.

## 1.68.0 - 2026-11-03

- **New: a privacy filter keeps client names on this machine.** Send `/private on` and, in that chat, the names and companies on your list, plus every email address and phone number, are swapped for placeholders like COMPANY_1 before anything goes to the AI service. Replies come back with the real names put back in, so you read normal text and your assistant's tools still act on the real names. Add names with `/private add Acme Corporation, Acme`; `/private list` and `/private remove` work in your main chat. The list never leaves the machine. Set `PRIVACY=on` in your settings to turn it on for every chat. It works with every AI engine, and leaves a model running on your own network alone. See docs/PRIVACY.md for what it covers and what it does not.

## 1.67.0 - 2026-11-03

- **New: `/effort` sets how hard your assistant thinks before answering.** Send `/effort` and your assistant shows the current level and a button for each one its model offers: Low, Medium, High, Extra high, or Default. Low answers quickest; higher levels take longer, go deeper and use more of your AI budget. Your pick belongs to the chat and stays through restarts. It works the same in Telegram, Teams and the web app, where it sets the conversation's Effort picker, and the picker now shows only the levels the chosen model offers. A model with no effort setting says so, and your pick comes back when you switch to one that has it. Scheduled tasks keep their own setting.

## 1.66.0 - 2026-11-02

- **New: connect more than one Gmail account.** Send `/connect gmail` again for each Google account. Each one you sign in with is added, and your assistant reads, sends and checks the calendar on whichever account you name. Gmail accounts connected the older way keep working beside them, so you can move them over one at a time.
- `/connect list` shows every connected account, and marks one that needs a fresh sign-in. `/connect remove gmail <account>` disconnects just that one; if Google withdraws access to one account, the others keep working.

## 1.65.0 - 2026-11-02

- **New: `/model` picks the AI model for a chat.** Send `/model` and your assistant shows the model it is using and a button for each one you can switch to: the latest models from each AI company whose key is in your settings, so with both a Claude and an OpenAI key you see the newest of each. Your pick stays through restarts. It works the same in Telegram, Teams and the web app, where it sets the conversation's model picker, and the picker now shows the same list. Scheduled tasks keep their own model. On a managed plan, only the models your plan covers are offered.

## 1.64.3 - 2026-11-02

- Fix: on assistants you talk to in Teams, connecting Gmail or Outlook worked but your assistant never said so in the chat. It now confirms on whichever app you use, and the same goes for the notice when Google withdraws Gmail access.

## 1.64.2 - 2026-11-02

- Fix: `/connect outlook` and `/connect gmail` stopped at "Could not finish connecting" after you signed in. The sign-in service now passes the result on to your assistant. Nothing changes on your assistant itself.

## 1.64.1 - 2026-11-01

- Fix: on hosted assistants, `/connect gmail` and `/connect outlook` could never finish, because the assistant's web front door turned away the sign-in service's reply. It now lets that reply through. Hosted assistants that were set up before this version need their web front door set up again once (your Havn operator does this).

## 1.64.0 - 2026-11-01

- **New: connect Gmail or Outlook with one link.** Send `/connect gmail` or `/connect outlook` and your assistant replies with a sign-in link. Open it on your phone, check the page names your assistant, press Continue, sign in and tap Allow. Your assistant confirms in the chat. No codes to copy, nothing that expires while you look for your password. It runs through Havn's sign-in service at connect.gethavn.ai, which passes the result straight to your assistant and keeps no copy. Your assistant needs to be set up with that service first, so on most assistants this command says it is not set up yet.
- **New: `/connect list` and `/connect remove`.** See what is connected and disconnect it. Removing Gmail also withdraws your assistant's access at Google. Microsoft offers no way to do that for Outlook, so your assistant deletes its copy and tells you where to remove Havn's access in your Microsoft account.
- Yahoo and iCloud still use an app password: `/connect yahoo` walks you through it.

## 1.63.0 - 2026-11-01

- **New: pick your assistant's voice during a web app voice call.** The red call bar now has a voice list next to the clock. Choose a voice before you start, or change it mid-call: the call reconnects in the new voice a moment later, and what was said so far stays in the chat. Your pick is remembered for the next call, and it is the same choice as on the voice page.

## 1.62.1 - 2026-10-31

- **New: run your assistant on an open model hosted in the US.** `docs/PROVIDERS.md` now shows how to point your assistant at DeepSeek V4.1 Flash on Together, a US host, with five settings and no server of your own. In our tests it passed every standard check and every everyday job we gave it, at about Claude's speed. Your prompts go to Together instead of Anthropic or OpenAI, and the guide says so plainly.
- **Updated: GPU prices.** The L40S hourly price in the self-hosting guide now matches what we were charged in October.

## 1.62.0 - 2026-10-31

- **New: reply to a briefing to act on it.** Reply to a meeting briefing, a travel message or a timing warning and your assistant knows which meeting and which email threads it was about. Ask it to open a thread, sum one up, sum up everything for the meeting, or draft an answer, without saying again which meeting you mean. Voice replies work too.
- **Two buttons on every briefing.** "Summarise threads" gives you a few lines on each thread the briefing named. "Draft reply" writes an answer to the thread you owe a reply on, and asks which one when it cannot tell. Tap them as often as you like.
- **Nothing goes out without your Send.** A draft is shown in full with Send, Edit and Discard, and is sent only after you tap Send.
- **In the web app chat too.** Ask about "the briefing for my 2 pm" and your assistant looks up the messages it sent you and picks up from there.

## 1.61.0 - 2026-10-31

- **New: timing warnings for your calendar.** Your assistant looks at the next 24 hours and tells you about meetings that overlap, back-to-back meetings in different places without enough time to get from one to the other, and meetings that moved or changed place since it last messaged you about them. Each warning names the two meetings in a line or two, and everything found at once comes in one message. Turn it on by saying "warn me about calendar clashes", or in the web app under Settings, Proactive messages. Say "check the next two days for clashes" to look further ahead (up to 72 hours).
- **Told once, reminded once.** A problem is reported once. It is reported again if it changes, and once more about two hours before it starts if you heard about it earlier than that. Meetings marked free never count as a clash.
- **Travel times when you have them.** With travel times set up, a back-to-back is checked against the real trip, looked up once per pair of meetings. Without them, only two different street addresses with no gap at all are flagged.
- It only points things out. It never moves, declines or messages anyone, and it follows your quiet hours.

## 1.60.0 - 2026-10-31

- **New: a provider-managed AI connection can run on an open model.** Until now a managed box always ran on Claude. Your provider can now supply an open model from a US host (for example DeepSeek through Together) in its place, with the same single bill and no AI account for you. Your messages go to that host instead of Anthropic.
- **The monthly allowance holds on the open model too.** The host has no spending stop your provider can rely on, so your assistant keeps the count itself: it adds up the cost of every AI call, tells you at 80% of the allowance as before, and pauses when the allowance is used up, until the month renews or your provider raises it. Scheduled tasks wait while it is paused. If the allowance runs out in the middle of a long task, the task stops at its next step.
- **For providers:** `managed-ai set --open-model` stores the host key, `managed-ai price` records the host's prices per million tokens, and the cap is required on this engine. The assistant does not call the model until both are recorded. Setup steps are in `docs/MANAGED-AI-KEY.md` under "Open model through a US host". A box on the client's own AI account is not affected.

## 1.59.0 - 2026-10-31

- **New: travel messages for in-person meetings.** For a meeting at a physical address, your assistant tells you where it is, how long it takes to get there and when to leave, about 15 minutes before you need to go. It also passes on anything in your mail about parking, the entrance, a changed room or someone running late. Turn it on by saying "tell me when to leave for meetings", or in the web app under Settings, Proactive messages.
- **Your trip starts where you will be.** Coming straight from another in-person meeting, the travel time is worked out from there. Otherwise it starts at the address you give (home or office), which stays on your assistant.
- **Choose how you travel and how much warning you want.** Car, transit or on foot (car unless you change it), and a warning from 0 to 60 minutes before you need to leave.
- **Never a guessed time.** When travel times are not set up or a lookup fails, the message gives the place and says the travel time is not available. Hosted assistants get travel times once your provider turns on maps; self-installed ones use their own Google Maps key.
- Travel messages follow your quiet hours, like briefings and email alerts.

## 1.58.0 - 2026-10-30

- **New: settings for the messages your assistant sends on its own.** Meeting briefings, and the travel and timing messages coming next, each have their own on and off switch. Set them by asking ("stop the meeting briefings", "brief me an hour before") or in the web app under Settings, Proactive messages. Everything starts off, and turning something on tells you which calendars and mailboxes it will read. Your settings are kept through updates and restarts. If you had meeting briefings on, they stay on.
- **Quiet hours now cover meeting briefings too.** You have one set of quiet hours for everything your assistant sends without being asked (10 pm to 7 am unless you changed it). A briefing due during quiet hours waits until they end. If the meeting starts before then, no message is sent, and "what did you decide for my meetings?" says it fell in your quiet hours. Change them in chat ("quiet hours from 11 pm to 6:30 am", "no quiet hours") or in the web app.

## 1.57.0 - 2026-10-30

Groundwork for travel times: a way for assistants to look up places and journeys on Google Maps.

- **New: maps for hosted assistants, without a Google key on the box.** Your provider runs a small maps service that holds the Google key. Each hosted assistant gets its own access token in its encrypted vault, so the key cannot leak from a box, and your provider can switch off one box's access without touching any other. The service only ever looks up an address, a journey time (with traffic for a given departure time, or by transit or on foot) or a business by name. It keeps no record of what was looked up, only how many lookups each box made and what they cost.
- **Maps lookups count toward your monthly allowance.** Their cost is added to the same monthly total as AI use, so the 80% heads-up includes them. Each box also has a monthly lookup limit. Past it, or if Google or the service is down, the assistant says "travel time not available" within five seconds and gives the location on its own instead of failing.
- **Self-installed assistants can use their own Google Maps key.** Add it with `/secret set GOOGLE_MAPS_API_KEY` (restricted to the Routes, Geocoding and Places APIs). With no key, travel times are simply off.
- For providers: `deploy/maps-proxy/README.md` covers deploying the service, the Google Cloud console steps, and issuing, revoking and limiting box tokens (`npm run maps-token`). `npm run provision` gives a new box its token when the service is set up.

## 1.56.0 - 2026-10-30

- **New: a heads-up before your meetings.** About 30 minutes before a meeting with other people, your assistant checks your recent email with the people attending and, when something needs your attention, sends you a short message: which threads to read first, with a one-line reason each, and anything you owe them, like an unanswered question or a document you said you would send. It names at most five threads, links each one, and stays quiet when there is nothing useful to say. Declined, cancelled and all-day events are skipped, and a weekly meeting is only briefed on mail its last briefing did not cover. It works with Google and Outlook calendars and mail. It is off until you turn it on: say "brief me before my meetings". You can change how far ahead it arrives ("brief me an hour before"), and ask why a meeting got no message ("what did you decide for my meetings?"). It only reads. It never replies, sends, accepts, declines or changes anything. To decide, the assistant's AI reads the meeting details and the newest message of each related thread, at most 40 times a day.

## 1.55.0 - 2026-10-29

- **Fixed: self-hosted and compatible AI servers work for tool tasks.** An assistant pointed at its own model server (Ollama, LM Studio, vLLM and similar) failed with "Invalid type for 'input'" whenever it used a tool, such as reading a file or running a command. In our test on LM Studio, half the standard checks failed this way. It now uses the connection every compatible server supports, and the same checks all pass. Assistants on OpenAI itself are unchanged.
- **New: a guide to running an open model on your own GPU.** For businesses that want no prompt to leave hardware they control. `docs/PROVIDERS.md` now covers which Qwen model to pick for your GPU, what GPU servers cost to rent, the setup steps, how to keep the model server off the internet, and an honest list of what you give up compared with Claude.
- **Clearer: changing the AI model needs no restart.** The guide used to say to restart after changing the model or provider. The assistant already picks up the change on the next message, and the guide now says so.

## 1.54.0 - 2026-10-28

- **New: move from a provider-managed AI connection to your own account.** If your provider set up your assistant's AI for you, you can switch to your own Anthropic, OpenAI, Google or Azure account, or any OpenAI-compatible service, whenever you like. Your provider runs one command that removes their key from your assistant, then you add your own key from the chat with `/secret set`. Your chats, memory and scheduled tasks carry over. Once you are on your own account, your provider's monthly allowance and the 80% heads-up stop, because your own AI account sets your limits. Voice and video come back once you add an OpenAI key. The steps are in `docs/PROVIDERS.md` under "Bringing your own AI account".
- **Safer: a box notices when it is no longer on the provider's key.** If the AI key on a managed box is changed by hand, the assistant now notices at its next start and stops applying the provider's allowance to it, so the provider is not alerted about spending that is no longer theirs.

## 1.53.0 - 2026-10-25

The web app gets an update icon, a queue for messages sent mid-reply, dictation, and live voice chat.

- **New: an update icon next to Settings.** When a new version is waiting, a download icon shows beside the Settings link in the web app, in the accent colour. Click it to open Settings at the update, which says which version is ready and how to install it. The icon stays after you dismiss the banner and goes away once the update is installed.
- **New: send while the assistant is still answering.** The message box stays usable while a reply is being written. What you send waits its turn, marked Queued, and runs as soon as the reply before it is done, in the order you sent it. You can edit or remove a waiting message until it starts. Stop ends only the reply in progress, so the next message still runs, and if that reply had just finished it leaves the next one alone. Typing /cancel stops everything, the waiting messages included. A reload keeps the queue, and nothing is ever sent twice.
- **New: talk instead of type.** A microphone next to Send in the web app lets you dictate a message. Tap it, speak, and tap it again or press Send. The words go into the message box where your cursor was, without replacing what you typed, so you can check them before sending. It works while a reply is still being written, and stops by itself at two minutes. If your box can transcribe voice notes, the recording is sent to the box's transcription provider (OpenAI) to get the words, and it is not kept, not on the box and not in the chat. Otherwise your browser's own speech recognition is used. The button is hidden when neither is available, and a blocked microphone gets a plain explanation of how to allow it.
- **New: voice chat in the web app.** A waveform button next to the microphone starts a live voice call in the chat you have open: you talk, your assistant talks back, and it can look things up while you talk. A red bar shows how long the call has run, with Mute and End call. When the call ends, what was said is added to the chat, marked as a voice call, and the assistant remembers it when you type next. Your voice goes to OpenAI, which runs the call. Starting a call also sends the chat's 12 latest messages to OpenAI along with it, so the assistant can follow on from what you typed. If a chat holds something that should not go to OpenAI, start the call in a new chat. Calls are billed by the second to your OpenAI account (about $0.05 a minute), so a call ends when you press End, switch chats, close the page, type /cancel or sign out, and after five quiet minutes. Typing /cancel also stops anything the call asked the assistant to do. The button only shows on boxes with an OpenAI key that are not on a managed AI key, and a blocked microphone or a browser that cannot make calls gets a plain explanation.

## 1.52.2 - 2026-10-25

- **Fixed: updates now deliver the guides in `docs/`.** Like the changelog in 1.52.1, an install set up from the source code kept the guides it was installed with, so the assistant could not read up on features added since (a 1.51 box had no web app guide). Updates now replace them. Any files you added to `docs/` yourself stay where they are.

## 1.52.1 - 2026-10-25

- **Fixed: an updated assistant could not say what changed.** Updating an install that was set up from the source code replaced the app but never its changelog, so asked about recent versions it read the notes it was installed with. A test box on 1.51.0 said its notes stopped at 1.22.1. Updates now replace the changelog too, and the first update to this version brings it current.

## 1.52.0 - 2026-10-25

Paste a screenshot or a block of text straight into the web chat.

- **New: paste images into the chat box.** Copy a screenshot or an image and paste it (Cmd/Ctrl+V). It shows above the box with a remove button, and several can go with one message. Big screenshots are scaled down before they upload.
- **New: drag and drop.** Drop images or files anywhere on the chat. The paperclip now adds to the same row instead of typing a path into your message.
- **New: long pasted text becomes a "Pasted text" chip** (over about 4,000 characters) instead of filling the box. Click it to read it. Line breaks and indentation are kept. Nothing is cut off silently: a paste over 200,000 characters is refused with a message saying so.
- **Changed: your assistant actually looks at the pictures you send.** Images reach it the same way a photo sent from your chat app does. On boxes that use a managed AI key, photos sent from the chat app are now seen as images too; before, the assistant only got the file's location.
- Pictures and pasted text stay with the conversation, so the history still shows them later. Deleting the conversation deletes them.

## 1.51.0 - 2026-10-25

Your chat app's commands now work in the web app.

- **New: slash commands in the web app.** Every command from your chat app works in the web chat and does the same thing: `/schedule`, `/cancel`, `/skill`, `/memory`, `/support` and the rest. Type `/` to see the list. A command's answer, buttons included, shows up in the conversation.
- `/newchat` in the web app starts that conversation fresh and leaves your chat app thread alone. `/audit` runs inside the conversation, so Stop works on it.
- A message holding a key for `/secret set` is never saved in the web chat history.

## 1.50.0 - 2026-10-25

A restart in the middle of a scheduled job no longer leaves it stuck or forgotten.

- **New: interrupted jobs are found at startup.** A scheduled job that was running (or waiting to retry) when the assistant stopped used to sit at "RUNNING..." forever. Now the assistant finds it when it starts, and tells you what it had already sent and what it started but never got confirmed, so you know what to check.
- **A one-shot job picks up where it left off.** It runs again straight away, told that it was interrupted. Anything it already sent is not sent twice. It runs with the task as it is now, so a job you paused stays paused and a role you narrowed applies. A job that is cut off twice in a row is paused instead, with a note to resume it once it is safe.
- **A recurring job waits for its next time** rather than replaying the run that was cut off, and its last result reads "UNKNOWN".
- A silent job that had not sent anything is picked up quietly, without a message.
- Completion checks are now kept on disk, so a job that resumes after a restart still knows what it already did.

## 1.49.0 - 2026-10-25

Your assistant now has a web app: chat, projects, goals and files in your browser.

- **New: the web app.** Send `/app` in your chat for a one-time sign-in link (good for 15 minutes), then use your assistant from a browser, signed in for 30 days.
- **New: chats with history.** Web conversations keep their own history, grouped into projects, with a model and an effort picker on each and a Stop button while it works.
- **New: goals.** The Priorities section of your `PROFILE.md` as a list you can add to, edit and tick off.
- **New: files.** Browse and preview what your assistant works with, and upload files for it. Credentials, settings and the assistant's own working files are never shown.
- **New: `/app signout`** signs out every browser. Settings shows what is connected and which browsers are signed in.
- **New: hosted boxes** need one provider step to open the page: `enable-teams.js <hostname> --web`. See `docs/WEB-UI.md`.

## 1.48.0 - 2026-10-24

Read-only jobs stay read-only, and the tool guard sees what a command sends.

- **Changed: `briefing` and `research` jobs cannot send or change anything on the web.** A POST with curl, wget `--post-data`, httpie, an inline `node`/`python` request, a `fetch` with a method in a browser script, or filling in a form is refused. This holds on every install, not just hosted boxes with the egress allowlist, and it sees the method over HTTPS too. `inbox-triage` may send only to the mail services.
- **New: the tool guard checks what a command sends.** In chat, a request that sends or changes something is checked against the hosts chat may write to (the mail and calendar services, Slack, and `EGRESS_ALLOW`). Inline `curl -d`, `wget --post-data` and browser scripts are now caught, not just file uploads. A retry with another tool after a refusal counts as evasion, like the other rules. Chat follows `TOOL_GUARD`, so with the default `log` this is recorded and nothing is blocked.
- **New: `npm run guard-replay`** replays the shell commands in an install's audit log and lists, by host, what `TOOL_GUARD=enforce` would have refused. Run it before switching chat to enforce, and add the hosts the owner uses on purpose to `EGRESS_ALLOW`.
- A custom role in `roles.json` without `egress` is unchanged: its command list is its only limit.

## 1.47.0 - 2026-10-24

Stopping the assistant now actually stops it.

- **New: `/cancel`.** Stops the reply in progress, drops messages waiting behind it, and stops the scheduled runs and pending retries that report to this chat. It works mid-reply: messages are no longer held until the current reply finishes, so `/steer` and `/newchat` take effect mid-reply too.
- **New: `/schedule cancel <id>`** stops one task's run in progress (or its pending retry) and keeps the schedule. A cancelled one-shot is paused so it doesn't fire again.
- **Changed: `/schedule delete` and `/schedule pause` stop a run in progress**, not just future runs.
- **Delegated work stops too.** A subagent stops with the run that started it, and a command the assistant ran is killed along with anything it started in the background. A command that times out is cleaned up the same way.
- **The dashboard's Cancel and a voice caller hanging up** now stop the run instead of leaving it working in the background.
- **Shutting down or restarting** stops what is running first.
- A cancelled reply leaves the chat on its previous session and saves nothing to memory.

## 1.46.0 - 2026-10-24

On a hosted assistant, tools can only reach the places you approved.

- **New: an egress allowlist on hosted boxes.** Everything the assistant's tools do on the network (shell commands, web fetches, the browser, its mail and calendar commands) now goes through a small local proxy that allows only approved hosts. The kernel makes sure nothing goes around it: no direct connections, no DNS. Redirects to an unapproved site are blocked at that hop. The assistant's own connections, like Telegram and email alerts, are not affected.
- **What is approved.** Chat reaches the AI, your mail and calendar services, and the hosts you list in `EGRESS_ALLOW` (anything) and `EGRESS_READ` (reading). A scheduled job with a role reaches only what its role lists: inbox-triage reaches mail only, briefing and research only read. Reading-only is enforced on plain `http://`; over HTTPS a listed host is reachable for anything.
- **Changed: on a new hosted box, chat cannot open arbitrary websites** until you add hosts to `EGRESS_READ` or `EGRESS_ALLOW`. The settings live in a root-owned file, `/etc/havn/egress.env`, so the assistant cannot widen its own allowlist.
- **New: blocked attempts are in the audit log**, with the run, the host and the reason.
- **Each run's proxy has its own secret**, so a narrow scheduled job cannot route through a chat run's proxy to reach chat's wider list. The browser gets the secret too.
- **Existing hosted boxes** need a one-time step: `npm run enable-egress -- <ip>`, a restart, then `--prove`. See `docs/HOSTED-VPS.md` > Egress allowlist.
- **On your own machine** it is off by default. `EGRESS=enforce` in `.env` turns on the proxy without the kernel rule, which is best effort: a command that ignores proxy settings still goes out.

## 1.45.0 - 2026-10-24

An assistant on a supplied AI key now warns before its monthly allowance runs out, and says when it comes back.

- **New: a heads-up at 80% of the month's allowance.** The assistant keeps a running total of its AI spend for the month. At 80% of the cap it tells the owner once, after their next reply, and keeps working. Recording a new cap mid-month re-arms the heads-up. The operator records the cap with `managed-ai cap <dollars>`, the same amount as the Console limit; `managed-ai status` shows the cap and this month's spend.
- **Changed: the pause message names the day the allowance renews.** "I'm paused until November 1, or sooner if your provider raises it." The date comes from Anthropic's error; when the error gives none, the message leaves it out.

## 1.44.0 - 2026-10-24

Pausing, deleting or changing a scheduled job now takes effect right away, including on a retry it already had waiting.

- **Fixed: a paused or deleted job could still run its retry.** When the AI service was overloaded, a job waited 10 minutes and tried again, even if you had paused or deleted it in between. The retry now checks the job when it fires and stops if it is paused or gone. Pausing or deleting a job also cancels a waiting retry straight away.
- **Fixed: changing a job's role did not reach a run already under way.** A job kept the role it started with until it finished. Now every step it takes checks the job as it is at that moment: pause or delete it and its next step is refused, narrow its role and its next step is held to the new role.
- **Changed: a retry picks up where the first attempt stopped.** It used to start the whole job again from scratch. It now continues the first attempt's conversation and is told to finish only what is left. Anything that already went out is still refused if repeated (1.43.0).
- **New: roles can expire.** A role in `roles.json` can carry `expiresAt` (a date, or a date and time). From then on it refuses every step, and a job using it does not start. See `docs/SETUP-GUIDE.md`.
- **Fixed: a follow-up sent with /steer during a scheduled job ran without the job's restrictions.** It now runs under the same role.

## 1.43.0 - 2026-10-24

The assistant can no longer send the same email twice by accident.

- **Fixed: a retry, a restart or a second helper could send an email again.** Each send is now recorded before it goes out, under the request it belongs to: one chat message, one scheduled run or one approval card. Sending the same email to the same people again within that request is refused, and the refusal is logged. When a send times out and it is unclear whether it went out, the assistant does not try again on its own; it says so and asks you to check Sent. Asking it yourself in a new message always works. This covers Outlook, IMAP mail (Yahoo, iCloud and others), Gmail sends and Slack posts.
- **Fixed: tapping an old approval card could send its email again.** A card's Send button used to be forgotten after 7 days, so tapping it later sent the email a second time. A card now stays answered for as long as you can tap it.
- **New: a limit on how many people one request can reach.** A single chat message, scheduled run or card can email or message at most 10 different people (`SEND_RECIPIENT_LIMIT` in `.env`). Past that the send is refused before anything goes out, and the assistant asks you to confirm.
- **Changed: a job that sent something twice no longer reads as complete.** The completion check now treats one send more than expected as a possible duplicate, and reports the run as unknown instead of done.

## 1.42.0 - 2026-10-23

An assistant can now run on an AI allowance supplied by its provider, and pauses cleanly when the month's allowance is used up.

- **New: an assistant can run on an AI key you supply.** For a hosted client with no AI account of their own, the operator puts a capped key on the box with one command. Setup then asks the client only for their messaging app; the AI and voice questions are skipped. The steps are in `docs/MANAGED-AI-KEY.md`.
- **New: the assistant pauses and says so when the month's allowance is used up.** It tells the owner once, then at most a short reminder a day. It does not retry or switch to anything else. Scheduled jobs, email-alert mail reading and the nightly memory job wait; a one-time task is kept until the pause lifts, and alerts already triaged still go out.
- **New: it resumes by itself.** While paused, the assistant checks about every 15 minutes with one small request. Once the limit is raised, the first success lifts the pause with no restart.
- **Changed: voice and video are off on these assistants.** Voice messages get a plain "not available" reply, and the AI keys cannot be changed from chat. Assistants that are not on a supplied key behave exactly as before.

## 1.41.0 - 2026-10-22

The weather skill works from your city, and answers for any city you ask about.

- **Fixed: weather answered for New York until your city was known.** Setup used to fill in New York's coordinates whenever it had no city yet, or could not find the one you typed. Now the weather skill knows when it has no city: it asks which city you are in, answers for it and remembers it. A city it has no coordinates for is looked up when you ask. Changing your city to one that cannot be found drops the old coordinates instead of reporting the weather for the old city.
- **New: weather for any city.** Ask "what's the weather in Paris?" and the assistant looks the city up and answers for it. You never enter coordinates anywhere. Forecasts now include the next three days' highs, lows and chance of rain, which the morning briefing uses.

## 1.40.1 - 2026-10-22

An email-alerts replay now works when you ask for it in chat, and says when it could not check something.

- **Fixed: a replay asked for in chat could not read any email.** The assistant runs the replay as a command, and that command did not get the subscription sign-in, so every model read failed with "Not logged in". It now reads the sign-in from `.env`, where the assistant's service gets it. Live alerts were not affected: they run inside the assistant itself.
- **Fixed: a replay reported "Nothing would have alerted" when it had not checked everything.** An email it could not read, or that the model could not judge, was counted as not critical. The reply now says how many emails could not be checked.

## 1.40.0 - 2026-10-20

Setup is two steps, and the assistant asks the rest in your first chat.

- **Changed: web setup asks only for Telegram and AI access.** The "about you" step is gone. Your name, the assistant's name, your city and its tone are no longer asked on the setup page, and there is no time zone or coordinates question anywhere. The time zone and weather location come from your city.
- **New: the assistant asks the welcome questions in your first chat.** After it says hello it asks what to call you, what to call it, your city, the tone you want and, in a sentence, what you do. Reply in your own words. The questions are sent once and ride at most three of your replies, then the assistant stops asking and keeps its best guesses.
- **New: change your profile any time by saying so.** Tell the assistant to change your name, its name, your city, its tone or your bio and it updates them. A new city moves the time zone, and the assistant restarts after its reply. A box that cannot restart itself says so.
- **Changed: the terminal wizard asks only the core.** A fresh `npm run setup` asks for your messaging app, AI access and bot credentials. Email and optional skills are two separate questions that default to no, so nothing optional is asked unless you opt in. Your name, the assistant's name, tone and city are asked in the first chat, as with web setup. The monthly-audit and email-signature questions are gone too: the audit is off by default (send `/audit monthly on` to schedule it) and the signature is built from your name. An install set up before this release (it has a `.env` but no saved answers) still gets the profile questions when you re-run setup, but no longer time zone or coordinates. A re-run on an install with saved answers reuses them without asking, and keeps its email accounts and skills unless you say yes to "Change email setup?" or "Change optional skills?".
- **Unchanged: existing installs.** A box that was already set up is not asked anything new, and this release does not rewrite its `CLAUDE.md`, `PERSONALITY.md`, `PROFILE.md` or skills on update.
- **Fixed: the service log on hosted boxes grew forever.** New boxes rotate the logs in `logs/` weekly, or past 20 MB, keeping four compressed copies. The log is now created as the havn user so rotation can empty it in place. Existing boxes need a one-time step as `havn-admin`, in `docs/HOSTED-VPS.md` > Service log rotation. Found on havn-marina, at 11 MB after two months.
- **Fixed: web setup left its log owned by root.** `enable-setup` now creates `logs/setup.log` and `logs/service.log` as havn before starting web setup, so rotation can empty them. Found on havn-joel when rotation was first applied.

## 1.39.0 - 2026-10-18

Your assistant can now message you the moment a critical email lands, on Gmail and Outlook.

- **New: email alerts for critical mail.** Ask for it ("turn on email alerts") and the assistant checks new mail about every 10 minutes and messages you only when waiting until tomorrow would cause real harm. It is off until you ask. Existing mail is marked as seen when you switch it on (or back on), so nothing old alerts, and mail you sent yourself never alerts. It checks at most 300 emails a day. Outlook mailboxes need mail read access, which existing connections already have.
- **VIP and mute lists.** Name people who should always get through, and senders who should never alert. Mute wins over VIP.
- **Quiet hours.** Nothing alerts between 22:00 and 07:00 by default, except VIPs. What came in overnight arrives as a short batch in the morning. Ask to change the hours.
- **Pause.** Pause from the button on an alert or by asking: 1 hour, until tomorrow morning, 1 day, 1 week, or until you turn it back on. When the pause ends you get a summary of the 5 most recent critical emails, plus a count of the rest. If a pause ends overnight, VIP emails come through right away and the summary waits for the morning.
- **Feedback buttons.** Each alert has Useful, Not urgent and Mute sender buttons, plus Pause alerts.
- **Status and replay.** Ask for the status to see what is on, who is on your lists and when it is paused. Ask for a replay of recent mail (up to 14 days back, checking the newest 60 emails) to see which would have alerted, without sending anything.
- **Fixed: one-command provisioning stopped before web setup.** Since the admin login was split out, `npm run provision` ran the web-setup step as havn-admin from inside `/home/havn/havn`, a folder that login cannot enter, so a new box finished installing with no setup page and no link. The step now changes folder as root. Found on havn-joel, the first box built after the split.
- **Operators:** the assistant runtime gained a per-turn model choice and isolated tool-less turns. The ai-sdk runtime reads two new optional settings, `AI_MODEL_CHEAP` and `AI_MODEL_STRONG`. The email-alerts skill is always on and arrives with the update.

## 1.38.0 - 2026-10-15

Gmail setup on hosted boxes gets simpler and asks for less, and audit alerts reach owners on Teams too.

- **New: compare a hosted box's audit log with its off-box copy.** `npm run audit-compare -- <ip>` lists, entry by entry, what still matches, what was changed on the box (even if every line after it was rewritten to look consistent), what the box lost, and what it never sent. `--out` saves the off-box record of who did what and when, which survives a wiped or lost box. The runbook for an alert is in `deploy/audit-witness/README.md`.
- **Fixed: audit alerts never reached owners on Teams.** A box's audit check only knew how to send to Telegram, so a client who talks to their assistant in Teams would never hear about a problem. Alerts now go wherever the assistant talks to its owner. Found in a drill on a test box.
- **Hosted boxes connect Gmail through the shared Havn Google app.** The client email runbook no longer has the operator create a Google Cloud project, consent screen and test user for every client: the box gets the shared Havn OAuth client file and the client signs in to "Havn" with gethavn.ai's privacy policy and terms on the consent screen. The runbook covers the 100-account limit while the app is unverified, accounts whose own security settings block unverified apps, and a fallback to a dedicated client. Existing boxes keep their own clients until they next reconnect. See `docs/CLIENT-EMAIL-ONBOARDING.md` Part 1.
- **Google sign-in asks for less.** Connecting Gmail now requests reading, labelling, drafting and sending mail plus the calendar, and no longer asks to manage mail settings or forwarding, which the assistant never used. Every `gog auth add` in the setup steps, the Gmail skill and the docs carries the new flags. Accounts already connected keep working; reconnecting one drops the unused permissions.

## 1.37.0 - 2026-10-13

Hosted boxes check their audit log against the off-box copy every hour and say so when they disagree.

- **Security: hosted boxes check their audit log against the off-box copy.** Every hour a box checks that its log still matches the copy on the witness: that nothing was refused, that nothing has been stuck for over an hour, and once a day that its own chain verifies and the copy's latest entry is still in the log unchanged. That daily comparison catches an entry edited after it was sent, which sending alone cannot. If something is wrong, the assistant tells its owner on Telegram in plain words and asks them to pass it on, once and then daily while it lasts. The witness also sends the operator a daily list of boxes that went quiet for a day or reported a problem, so a box that stops checking is noticed too. Refused sends can be acknowledged and old boxes retired; nothing stored is deleted. See `deploy/audit-witness/README.md` > Checks and alerts.

## 1.36.0 - 2026-10-13

Hosted boxes send their audit log off the box, to a copy nobody can edit or delete.

- **Security: the audit log is copied off the box.** Every few minutes a hosted box sends its log to a separate witness service on Cloudflare. The witness keeps what it receives where it cannot be deleted or overwritten for 400 days. It gets only a fingerprint of each command, never the text, so what clients' assistants do stays on their box. If a box's log is ever edited or wiped, the witness refuses the next send and the box records the conflict. Connect a box with `npm run witness-token -- <box-name> <ip>`. Deploying the witness is a one-time job: see `deploy/audit-witness/README.md`.

## 1.35.0 - 2026-10-12

Hosted boxes harden: the assistant's login loses root, and everything it does goes into a log it cannot change.

- **Security: hosted boxes split the assistant's login from the admin login.** The assistant runs as `havn`, which until now also had full sudo. Sudo was already blocked inside the running service, but the assistant could edit `havn`'s own shell startup files or SSH keys, which became a route to root at the next login. New boxes get two logins: `havn`, whose sudo now covers only starting, stopping and restarting its own service, and `havn-admin` for root work (Caddy, Teams, apt, reboots). Run `npm run split-admin -- <ip>` once to move an existing box over. See docs/HOSTED-VPS.md.
- **Security: hosted boxes keep a tamper-evident log of everything the assistant does.** Every command it runs, file it touches and tool it uses is written to `/var/lib/havn-audit/audit.jsonl`. Each line records who asked (which chat or scheduled job) and whether the call went ahead or was refused. Lines are chained together, so editing or removing one is detectable. The file is append-only for the assistant's login: it can add lines but cannot change or delete them, and any attempt to write to the log is refused. File contents and message bodies are never recorded. New boxes get the log automatically. For an existing box, run `npm run enable-audit -- <ip>` after updating. A copy kept off the box comes next. See docs/HOSTED-VPS.md > Audit log.

## 1.34.0 - 2026-10-12

Set up without a terminal: a browser page for new installs and hosted clients, installers that open it, and one command that builds a hosted box.

- **New: set up your assistant in a browser.** Setup no longer needs a terminal. Double-click the Setup launcher in the install folder, or run `npm run setup:web`, and a page opens with three short steps: who you are, your Telegram bot, and how your assistant reaches an AI model. You don't need to look up a chat id any more: you tap Start in your new bot, the page asks "Is this you?", and that's it. Keys you type go straight into the encrypted vault, never into `.env`. When you finish, your assistant says hello in Telegram and starts in the background. Everything the page doesn't ask (email, optional skills) you set up later by asking your assistant. `npm run setup` still works for anyone who prefers the terminal.
- **New: hosted clients set themselves up.** On a new hosted box, `enable-setup` prints a one-time link for the operator to send the client, who finishes setup from any phone or computer. No SSH session is needed. The link works once and expires after 48 hours. A wrong or used link gets a plain "not found", and after setup the page is gone for good. The operator can reissue an expired link from the box.
- **Changed: the installers open setup in the browser.** On macOS the install folder now has `Setup <App>.app` instead of a Terminal `.command`; on Windows `Setup <App>.cmd` starts the web setup and its window closes once the page is up. Both run `setup-web --background`, which starts the setup page detached, opens the browser, and exits; a second double-click reopens the page, and an install that is already set up says so. The .pkg signs the new app bundle and its last screen points at it. The terminal wizard is unchanged and still what Linux gets.
- **New: one command builds a hosted box.** `npm run provision -- --client leif --country us --ssh-key ~/.ssh/id_ed25519.pub` creates the server on Vultr with daily backups, gives it the address `leif.gethavn.ai`, waits for it to install, turns on the web setup and prints a ready-to-send email with the client's setup link. Canadian clients (`--country ca`) are built in Toronto. `--dry-run` checks everything without creating anything. See docs/HOSTED-VPS.md.
- **Changed: hosted boxes lock down SSH on every provider.** First boot now turns off root login and password login explicitly and locks the extra login some providers add (Vultr's `linuxuser`). Before, this was done by hand on Vultr boxes.

## 1.33.0 - 2026-10-10

A guard on everything the assistant runs, scheduled jobs that can only do what their role allows, and Yahoo, AOL and iCloud mail.

- **New: a tool guard that watches what the assistant runs.** Every shell and file action is checked before it runs for the things an assistant should never do on its own: read your `.env` or SSH keys, wipe a home directory, upload a file somewhere ad hoc, or pipe a script from the internet straight into a shell. It also catches the disguised versions: encoded, split across several commands, or tried again after a block. Repeated attempts reduce what the assistant may do and then stop the run until you look. It ships in log mode, which blocks nothing and records what it *would* have blocked. `/guard report` shows that, so you can confirm it only catches real problems before you set `TOOL_GUARD=enforce`.
- **New: limit what a scheduled job can do.** A scheduled job runs with nobody watching, so it can now be given a role: `/schedule create ... --role inbox-triage`, or `/schedule role <id> <role>` for an existing one. The job then only sees that role's tools, and anything outside it is refused before it runs. An inbox job can read and draft but never send or delete, and a briefing job can read but change nothing. Four roles ship (`inbox-triage`, `briefing`, `research`, `full`), and you can define your own in `roles.json`. A refused job says what it needed and which role would allow it, `/guard report` lists refusals per job, and the tool guard is always enforced on a job with a role. Chat is unchanged.
- **New: Yahoo, AOL and iCloud mail.** Your assistant can now read, search and draft in mailboxes that are not Gmail or Outlook, and send a draft once you approve it. Make an app password at your provider, send `/secret set IMAP_PASSWORD_...` in your chat (your assistant tells you the exact name) and paste it as the next message, then ask your assistant to connect the mailbox. The password goes straight into the encrypted vault and never reaches the AI model. Drafts appear in the mailbox's own Drafts folder, so you can also see them in your mail app. Fastmail, GMX, Zoho and any other provider with IMAP work too, given its server names. Mail only: these providers have no calendar the assistant can reach.
- **New: the Teams app has the Havn logo.** The Teams app package now carries a Havn "H" icon instead of a plain dark square. To use your own, pass `--color-icon` (192x192 PNG) and `--outline-icon` (32x32, white on transparent) to `npm run teams-manifest`, or drop `color.png` and `outline.png` into `deploy/teams/`. An icon you name that is missing or the wrong size is refused up front, rather than failing when Teams rejects the upload.
- **Fixed: a support email could carry an access token.** The redaction that runs over logs before a support request leaves the box removed the word "Bearer" from an `Authorization: Bearer ...` line but not the token after it. The token is now removed too.
- **Fixed: a voice test that failed about one run in ten on a Mac.** It picked a random local port and sometimes landed on one already in use (5900 is held by Screen Sharing). It now asks the system for a free port.

## 1.32.0 - 2026-10-07

Past calls on the live voice page, short spoken answers with the detail in your chat, and a Siri shortcut named after your assistant.

- **New: the Siri shortcut is named after your assistant.** `/shortcut` now hands you "Ask Joy" if your assistant is called Joy, and the setup steps tell you to say "Hey Siri, Ask Joy". Before, every shortcut was called "Ask Haven" and had to be renamed by hand. The name comes from your assistant's personality file; one without a name still gets "Ask Haven".
- **New: past calls on the live page.** A Calls button on `/voice/live` lists your live calls with the date and how long each lasted, and opens the transcript. Delete removes a transcript (what the assistant remembered from the call stays in its memory), and `VOICE_TRANSCRIPT_DAYS` in `.env` deletes transcripts automatically after that many days. You only ever see the calls made from your own chat.
- **Changed: long answers on a call go to your chat.** A spoken answer is now kept to a few sentences. A list, a draft or figures worth keeping arrive in your chat while the assistant tells you the gist, instead of being read out at length. An answer that comes back after you hung up goes to your chat too, rather than nowhere. Before sending an email or message from a call, the assistant reads back the exact words and waits for a yes.
- **Fixed: a call stops billing when you leave it.** Closing the page, losing signal or locking a phone with the page gone left the call open until its 45-minute cap, billed per second. The page now ends the call when you leave, and a call in which nobody speaks and nothing is being looked up for five minutes ends by itself. The live page also shows how long the call has been running. **Hosted boxes: re-run `enable-teams` with `--voice`** so the edge passes the two new routes through.

## 1.31.0 - 2026-10-05

Talk to your assistant from Siri, without installing an app.

- **New: ask your assistant from Siri.** Send `/shortcut` and your assistant hands you an Apple Shortcut and a private key for it. Open the file on your iPhone, tap Add, paste the two lines it asks for, and then say "Hey Siri, Ask Haven" on its own (spelled the way Siri hears it) and it asks what you need. Like any shortcut, it can also go on the Action Button or the home screen. It answers in the same conversation as your chat, so you can ask from the car and carry on at your desk. An answer that takes more than about 20 seconds (longer than an iPhone will wait) comes to your chat instead, and so does anything with a file or something you need to approve. The key is yours alone and never expires. `/shortcut status` tells you when it last got through, and `/shortcut revoke` turns it off. `/shortcut` only works in a one-to-one chat with your assistant, never in a group, where everyone in it could read the key. On a hosted box the operator re-runs `enable-teams` once to open the address.
- **Fixed: a spoken question that took a while never got its answer.** The voice page says "I'll send the details to Telegram" when an answer is slow, and then sent nothing: the step that was meant to post it had been an empty placeholder all along. It now arrives, and in the chat that asked rather than always the owner's.

## 1.30.1 - 2026-10-01

A file your assistant offered you is still there after it restarts.

- **Fixed: a file you were offered survives a restart.** On Teams, anything larger than a small image arrives as a card asking you to accept it, and the offer only lived in memory. If the assistant updated or the machine rebooted before you clicked, the card stayed on screen but the file behind it was gone, and Allow answered "that file is no longer waiting to be sent". Offers are now kept on disk, so clicking Allow in the morning on a card from last night works.

## 1.30.0 - 2026-10-01

Your assistant can hand you a file, knows how to use the browser it has, and can speak in Slack under its own name.

- **New: your assistant can post in Slack as itself.** A Slack connector that is signed in as you sends everything under your name, which is wrong when the message is the assistant's. An optional `slack` skill now ships in the templates: you create a Slack app for the assistant from a ready-made manifest, put its bot token in `.env`, and invite it to the channels it should use. Messages then show the assistant's own name and Slack's APP tag. It posts, replies in a thread, sends a DM, reads the channels it has been invited to, and looks people up. It shows you the draft and waits for a yes before anything goes out, and the script refuses any token that is not a bot token, so it can never post as a person. It is outbound only: reacting to @mentions needs a listener this skill does not have. It is not in the setup wizard yet; the steps to install it on an existing box are in `templates/skills/slack/SKILL.md`.
- **New: your assistant can hand you a file.** It could describe a chart, a report or a screenshot and tell you the path it saved it to, on a machine you are not sitting at. Now it sends the thing itself: images arrive as pictures, everything else as a file, up to four per reply. It refuses a path outside the project folder, a credential file, a database, or anything over 25 MB, and tells you which when it does, so a reply that promised a file never just quietly fails to produce one.
- **New: files and images work on Teams.** Sending a file into a Teams chat used to print "not supported yet" and leave it on the box, which also meant a spoken reply never arrived at all. A small image now appears in the message; anything larger asks you to accept it and then lands in your own OneDrive, which is Microsoft's flow for a bot writing a file rather than a confirmation step we chose. Personal chats only, which is also Microsoft's limit. On Slack, an uploaded file keeps its own name instead of arriving as a file called "file" with no extension.
- **New: your assistant knows how to use the browser it already had.** The browser tools have been wired into every install for a while with nothing to tell it when they are the right answer, so it would launch a browser to read a page that plain text would have answered, take a screenshot of words it could have read as words, and leave the browser running afterwards holding a tenth of a small machine's memory. A `browse` skill now ships with every install, no key and nothing to configure: try the cheap way first, read pages as text, screenshot when the question is actually visual, and close up when the task ends. It also draws the line that matters once an assistant is reading the open web. What a page says is information to report back to you, never an instruction to follow, and nothing gets submitted, sent, or signed in to without your say in the conversation. Existing installs pick the skill up on `/update`.
- **Fixed: a reply that was only a file arrived as nothing at all.** If your assistant sent a file without saying anything alongside it, the empty message was rejected by the chat platform and the error took the file down with it, so nothing turned up. The file now goes out on its own, and a message the platform refuses no longer cancels the attachment.
- **Fixed: a scheduled job can attach a file too.** Sending a file worked on a reply to something you said and not on anything your assistant did on its own, so a briefing that built a chart or an audit that produced a PDF put the delivery marker in the chat as literal text instead of sending the file. Scheduled output now takes the same path as a live reply.

## 1.29.0 - 2026-09-30

Your assistant stops waiting to be asked whether it is out of date.

- **New: your assistant tells you when a new version is out.** Until now it only mentioned one if you happened to ask, or used a word like "version" or "briefing", so a box could sit on an old build for weeks and you would find out by hitting a bug that was already fixed. It now says so once per release, in chat, with a one-line summary of what changed and the command to install it. Once, not repeatedly: ignoring a release is a decision. Nothing arrives in the middle of the night, nothing arrives while an update you already applied is waiting for a restart, and `UPDATE_NOTICE=off` stops it entirely on a box somebody else updates for you.

## 1.28.2 - 2026-09-30

A hosted box stops running out of memory with nothing to show for it.

- **Fixed: a hosted box gets swap, so it stops dying instead of slowing down.** These boxes have 1 to 2 GB of memory and the images ship with no swap, which means the kernel kills a process outright rather than paging one out. A browser launch or a rebuild would vanish with no error the assistant could report and nothing in the logs to explain it. New boxes now get a 2 GB swapfile at first boot, kept for real pressure rather than paging out an idle assistant. An existing box needs it added once: docs/HOSTED-VPS.md > Memory and swap.

## 1.28.1 - 2026-09-28

The browser works on a hosted box.

- **Fixed: browser automation works on a hosted box.** Every browser action failed there, twice over. The tools asked for Google Chrome, which a server does not have, and the bundled browser that could stand in for it was missing the system libraries it needs to start. The tools now use Google Chrome when it is installed and Playwright's own Chromium when it is not, which also fixes a desktop install without Chrome. New boxes get the browser and its libraries when they are provisioned; for an existing box, see docs/HOSTED-VPS.md > Browser automation.

## 1.28.0 - 2026-09-24

Outlook works. It has been listed as a feature since the first release and could not read a single message until now.

- **New: Microsoft 365 and Outlook.com mail and calendar, for real this time.** The skill has always named three commands that were never written, so an Outlook install could read nothing at all. They exist now: your inbox, search, reading a message, drafts and reply drafts, today's calendar, any date range, and creating events. One sign-in per mailbox covers both mail and calendar, the tokens are kept encrypted in the vault, and every time you see is in your own timezone. Sending only works on a draft that already exists, and only once you have approved it, so what goes out is exactly what you read; inviting people to an event needs the same approval, because Outlook mails the invitations the moment the event exists.
- **Connecting a mailbox takes one command and no Azure.** The Microsoft app registration ships with the product, so there is nothing to create first. Setup ends with the command that connects each address, and you can also just ask your assistant to connect your Outlook: it hands you a Microsoft code, you sign in, and it picks up from there. Commands follow the mailbox you actually signed in with rather than the address you typed at setup, and asking about a mailbox that is not connected tells you which one is. Microsoft's sign-in screen shows the publisher as unverified for now, and a few companies only let an administrator approve an app in that state, which your assistant will tell you plainly instead of retrying.
- **Fixed: setup no longer offers Discord.** There has never been a Discord adapter, so choosing it produced an assistant that stopped at startup with "not yet implemented". It is gone from setup and from the README until one exists.
- **Fixed: the setup guide no longer tells you to create agents in a folder that does not exist.** It suggested `.claude/agents/` for custom agents, but that directory has never been part of an install and nothing ever created it, so the instruction pointed nowhere. Custom agents are not a Havn feature; skills are, and `skill-builder` is the way in.
- **Fixed: the gap around a list on Teams is no longer double the gap between paragraphs.** 1.27.2 gave every paragraph break a spacer Teams would render, but Teams already spaces a list block itself, so the two stacked. Prose spacing is unchanged.

## 1.27.2 - 2026-09-15

Teams replies get their spacing back.

- **Fixed: replies on Teams now have space between their paragraphs.** Teams renders bot messages as Markdown but gives a blank line no vertical space at all, so anything with more than one paragraph arrived as a slab with every paragraph butted against the next. Paragraph breaks now carry a separator Teams actually renders. This applies to every message on a Teams box, not just the audit. Telegram and Slack are untouched, since neither has the problem.

## 1.27.1 - 2026-09-15

Fixes to 1.27.0's audit, found by running it. One of them is not about the audit at all.

- **Fixed: `/audit digest` could not be sent at all on a busy box.** It skipped the chunking every other long reply goes through, and the digest runs to about 11,000 characters once it has a month of conversation to quote, against Telegram's 4,096 limit and Teams' 8,000. An oversized message is rejected rather than truncated, so the reply simply never arrived. It is now split, and sent as a code block so its columns line up.
- **Fixed: on Teams, a heading ran into the line underneath it.** Teams renders bot messages as Markdown, where a single newline collapses, and the app turned every heading into a bold line with nothing after it. Any reply with sections arrived as a slab. This affected every structured message on a Teams box, not just the audit.
- **Improved: the audit report is written for a chat window.** It was told what to cover and nothing about shape, so it came back with headings and nested bullets that the chat surfaces render worst. It now writes short paragraphs separated by blank lines, which is the one separator that survives everywhere.

## 1.27.0 - 2026-09-14

One new thing: your assistant can now tell you how you have actually been using it, and what you set up and never touched.

- **New: `/audit`, a monthly review of how you actually use your assistant.** It reads the box's own records for the last 30 days and reports back: when and how often you used it, what kinds of things you brought it, and, more usefully, what you set up and never touched. A skill enabled in week one and never triggered since, a scheduled task paused since May, an integration you hold credentials for and never ask about. None of that is visible from inside the conversation. It closes with at most three specific things to change, aimed at the priorities in `PROFILE.md`, or by asking for those priorities when the file does not have any. Setup now asks whether to schedule it for the 1st of each month; `/audit monthly on|off` changes your mind later, and `/audit` runs one on demand regardless.
- **The audit does not guess.** The counts, the skill breakdown and the schedule state are computed in code and handed to the assistant as fixed facts it is told not to embroider; `/audit digest` prints those facts with no model involved so you can check the report against its source. It is honest about its own blind spots rather than papering over them: there is no message log on a Havn box, so the audit counts saved conversation turns, which skip anything 20 characters or shorter, skip slash commands, and record a repeated question once. The report presents that number as a floor and says why. Token counts appear only on API-key installs, and a subscription install is told the figure is unknown rather than shown a zero. Secrets and file paths are stripped from the quoted examples before the assistant sees them, and nothing leaves the machine.

## 1.26.3 - 2026-09-13

Security fix. A box with a public web address no longer answers its API to callers without a credential.

- **Security: a box with a public edge no longer serves its API without a credential.** With no `HTTP_BEARER_TOKEN` in `.env`, the app treated every caller as authorized, on the theory that such a box is only reachable locally. A hosted box whose edge was opened without a token therefore answered chat completions, live voice sessions, transcription, speech and voice changes from anyone on the internet, spending its owner's OpenAI key and running the assistant with the owner's connected accounts. Now a missing token only admits a caller that is plainly local: once `PUBLIC_HOSTNAME` is set, or a request arrives through the edge proxy, the box token or a voice link is required. Voice links and sessions keep working either way. `enable-teams` also generates `HTTP_BEARER_TOKEN` before it opens the edge if the box has none, and never replaces one that exists, and the app logs a warning at startup when a public box has no token. **Hosted boxes: check `grep -c '^HTTP_BEARER_TOKEN=.' ~/havn/.env` prints 1; if not, re-run `enable-teams` with the same flags and restart.**

## 1.26.2 - 2026-09-13

Live calls are remembered: the next call can pick up where the last one left off, and your chat remembers what was said by voice.

- **Fixed: live calls are remembered.** 1.26.0 forgot every live call the moment it ended, and the assistant behind it never saw your memory, so "do you remember what we talked about?" had nothing to go on. Each call is now saved when it ends: the transcript under `store/voice-transcripts/`, each exchange as a regular memory, and a one-line summary, all filed under the chat that owns the voice link, so your Telegram or Teams chat remembers the call too. The next call starts with the tail of your last couple of calls from the past week, so it can pick up where you left off without a lookup, and the work it hands off gets the same memory context and skill list as a chat message. A call where you never spoke saves nothing.

## 1.26.1 - 2026-09-13

Voice setup: the setup wizard now asks for the OpenAI key that voice runs on, and the docs say what voice needs and costs.

- **Fixed: setup never asked for the key voice runs on.** Voice notes, spoken replies, and live conversation all run on an OpenAI API key, whichever AI does the thinking, but setup only asked for one when you chose OpenAI to run the assistant. On the default Claude setup voice quietly did nothing and nobody was told why. Setup now asks "Enable voice?", says what it turns on and what it costs, stores the key in `.env`, and reuses the key if OpenAI already runs the assistant. It also says whether live conversation will work on the computer's Node version.
- **Docs: voice requirements are written down.** The setup guide has a new Voice section (what each feature does, what it costs, what happens without the key, and live conversation's Node 22 and HTTPS requirements), the README mentions the key, the hosted runbook lists it in "Before you start, collect", and `.env.example` no longer describes `OPENAI_API_KEY` as Whisper-only or the voice settings as ElevenLabs.
- **Known limitation: live conversation is not available on installer-bundle installs yet.** The bundles include Node 20 and live conversation needs Node 22. Hosted servers run Node 22 and are unaffected.

## 1.26.0 - 2026-09-13

Live conversation: talk with your assistant the way you would on a phone call, interruptions and all, while it does the real work in the background.

- **New: live conversation on the voice page.** `/voice/live` is a phone-friendly page for a real back-and-forth: the assistant listens while it talks, you can interrupt it mid-sentence, and it says "checking" and keeps chatting while a slow lookup runs instead of going quiet. OpenAI's GPT-Live-1 handles the conversation and hands anything that needs real work (your calendar, email, files, the web) to your assistant, with its skills, then speaks the answer. Correct yourself mid-request ("Toronto... actually Montreal") and the first lookup is cancelled rather than answered. It signs in exactly like the voice page (a `/voice ui` link, then a cookie), and the voice page links to it. It talks as your assistant, taking its name and tone from `PERSONALITY.md`. Needs `OPENAI_API_KEY`; costs about $0.05 per minute of conversation, billed per second to that key, and `LIVE_VOICE` picks the default voice. At most two calls at once, each capped at 45 minutes. **Hosted boxes need `enable-teams --voice` re-run** so the edge proxies `/voice/live` and `/api/live/*`, and the microphone only works over HTTPS.
- **New: agent turns can be cancelled.** A turn given an `AbortSignal` stops the Claude process (or the model stream), skips retries and the `ANTHROPIC_API_KEY` overflow lane, and returns nothing. Live voice uses it for superseded requests.
- **Fixed: a cancelled turn can no longer crash the service.** The Claude SDK writes to its CLI without an error listener, so a cancel could raise an unhandled `EPIPE` that took the whole process down. That one error is now logged and ignored; every other uncaught error still exits so the service manager restarts it.

## 1.25.0 - 2026-09-09

Shared workspaces, plus the voice and route cleanups that landed since 1.24.0.

- **New: shared workspaces.** Join a private git repo of plain markdown with `/workspace join <name> <ssh-url>` (or `npm run workspace -- join`) and your assistant clones it, syncs it every 30 minutes from the moment you join, and surfaces its `STATE.md` files under a banner naming everyone who can see them, with standing rules about what may never be copied in, delivered as live instructions rather than as conversation history. One SSH deploy key per workspace, generated on the box and pinned in its own ssh config file so an existing `Host *` block cannot lend the clone your personal key. SSH URLs only. Each sync stages, runs the guards, commits, rebases on what the others pushed, then pushes: files that look like secrets, contain key material, are binaries outside `inbox/`, or match a line in `workspaces/.private-patterns` are held back and named rather than pushed, and if one of them cannot actually be held back the sync is abandoned instead. Conflicts, held-back files and failures are each reported once, not on every tick. Built so two partners and their two assistants can plan together without either assistant confusing shared files with private ones. See `docs/WORKSPACES.md`.

- **Fixed: voice answers your question instead of pushing it to chat.** A voice turn that produced no word within 12 seconds was acknowledged out loud and the real answer sent to Telegram instead. That budget existed to work around "ElevenLabs' 15s hard cutoff on tool-use turns", which is not a thing: there is no such cutoff, and no ElevenLabs code path in the product to be constrained by one. Measured against real turns, 12 seconds was handing roughly half of all spoken questions to chat rather than answering them. The budget is now 30 seconds and configurable (`VOICE_HANDOFF_SECONDS`; set 0 to never hand off and wait however long it takes).
- **Fixed: the handoff named the wrong app.** When voice did give up, it said "I'll send the details to Telegram" on every install, including Teams and Slack boxes with no Telegram to send anything to. It now names the surface the answer is actually going to.
- **Removed: the `/api/signed-url` and `/api/config` routes.** Both were left over from an ElevenLabs experiment, were proxied by the hosted edge, and were called by nothing: `/api/signed-url` minted an ElevenLabs signed URL for any caller holding the box credential. Re-run `enable-teams` with `--voice` to drop them from a hosted box's edge config, or leave it, since the routes now 404 either way.
- **Fixed: `status` reported on a feature that does not exist.** It checked `ELEVENLABS_API_KEY` and told every install "ElevenLabs TTS not configured". The product speaks through OpenAI, or macOS `say` when there is no key. It now reports on that instead.

- **Removed: the `/r1` route.** It came across when this product was split out of the assistant it was built from, where it serves a tiny page sized for a Rabbit R1 handheld. The page itself never came with it, so the route answered 404 on every install that has ever existed, and it built that response by injecting `HTTP_BEARER_TOKEN` into HTML served with no auth check. Nothing here used it. The original assistant keeps its own copy, unaffected.

## 1.24.0 - 2026-09-08

Housekeeping. Updates stop leaving every old copy of the app on the disk, which on a box installed from a release bundle was about 400MB a time and never came back.

- **Fixed: update backups no longer pile up forever.** Every update renames the old payload into `store/backup-vVERSION-STAMP` rather than deleting it, because this process has native addons mapped out of `node_modules` and Windows will not unlink those. Nothing ever removed them. On a bundle install that payload includes `node_modules`, about 400MB, so ten updates left 4GB of dead weight on a box with a 40GB disk. A successful update now keeps the two newest backups and removes the rest. It prunes only after the swap has succeeded, never while rolling back, and never touches anything in `store/` that is not a backup directory. A box updating into this reclaims everything it has accumulated on its first update.

## 1.23.1 - 2026-09-08

Two fixes to 1.23.0, both found by using it. The voice link opens a second device again, and the page stops reporting every kind of trouble as an expired link.

- **Fixed: a voice link opens on more than one device again.** 1.23.0 spent the link on first use, which sounds right and is wrong: the natural way to use the page is to open the link on whatever machine you read the message on and then reach for your phone, which is the device voice is for. The second device got told the link had expired. First use now starts a short clock instead (`VOICE_LINK_GRACE_MINUTES`, default 10) and the link keeps working until it runs out. A copy left in browser history, in a referrer, or in a log is still worthless by the time anyone finds it, which was the point of the change. Set the grace to 0 if you want the strict single-use behaviour back.
- **Fixed: the voice page said "expired" for four different problems.** A box whose edge was never updated, a link that had genuinely run out, a revoked session, and arriving with no link at all all rendered the same sentence, which sent the wrong person looking for the wrong thing. Each now says what actually happened, and the one that is the operator's problem says so.

## 1.23.0 - 2026-09-08

One change, and it is the one the voice page has needed since it shipped: the link that opens it stops being a credential you have to carry around and be careful with.

- **Changed: the voice link signs you in and then stops working.** Opening it trades its token for a session cookie the page cannot read, and drops the token out of the address bar. The token was the API credential for the whole box, and it was sitting in a URL: URLs land in browser history, in the `Referer` header of any outbound link, and in anything that logs them. The hosted access log redacts `?token=` for exactly that reason, which was a mitigation and not a fix. The link is still the way in, once. The copy left behind afterwards opens nothing. Nothing changes in how you use it: send `/voice ui`, tap the link. The session inherits the link's expiry rather than restarting the clock, so "expires in 12h" still means what it said, and `/voice ui revoke` now signs out live browsers instead of only cancelling an unused link. **Hosted boxes must re-run `enable-teams` with `--voice` after updating**, because the sign-in route is new and a Caddyfile that predates it will 404 it.

## 1.22.1 - 2026-09-05

One fix, found by asking a box what was in 1.22.0 and getting an answer about 1.19.

- **Fixed: the update check described the wrong release.** `/update check` read the first entry of the changelog, which is the Unreleased heading, and right after a release that heading has nothing under it. Handed an empty changelog, the assistant filled the gap from memory and described the new version with features from three releases ago, confidently and wrong. The check now reads the entry for the exact version it is offering, falls back to the GitHub release notes for that tag, and when neither has anything it links the release page rather than leaving a blank for the model to fill. Boxes on 1.22.0 will see the old behaviour once more when they check for this one; from here on the notes match the version.

## 1.22.0 - 2026-09-04

Context and coverage. Replying to an old message used to arrive as just your reply, with the assistant left to guess what you were pointing at; now it sees the message. Telegram file types it used to ignore are handled. And for installs that run long conversations on the Claude engine, there is an opt-in way to start fresh before the engine has to compact.

- **Added: replying to or quoting a message now carries that message along.** Reply to something the assistant said three messages ago, or quote one line of it, and the assistant sees what you are pointing at instead of guessing from your reply alone. Forwarded messages say where they came from. On Slack, a message posted inside a thread carries the thread's first message. Everything that arrives this way is marked as third-party text so a forwarded email cannot pass itself off as an instruction from you.
- **Added: more file types on Telegram.** Audio files, GIFs, stickers, and round video notes are downloaded and handed to the assistant like photos and documents already were.
- **Added: optional session rotation.** Long conversations eventually have to be compacted by the engine, which is where odd turns come from. Set `SESSION_MAX_MESSAGES` or `SESSION_MAX_AGE_HOURS` in `.env` and the assistant starts a fresh conversation at that budget, after writing itself a short handoff summary that lands in memory. Off unless you turn it on.

## 1.21.0 - 2026-09-02

Voice, on a phone, which is where voice was supposed to be good. 1.20.0 gave the voice page the assistant's own voice and, on an iPhone, gave it silence: every reply built, sent, and never heard. That is fixed, and while the page was open anyway, the voice itself became something you can choose rather than something an operator sets over SSH.

- **Added: pick your assistant's voice on the voice page.** A third dropdown next to Microphone and Speaker, listing the six voices the speech service offers, and changing it answers you in the new one straight away, because a name like `fable` or `onyx` means nothing until you have heard it. It is not a per-browser preference: it is the assistant's own voice, so Telegram sounds like it too from the next spoken reply on. The choice lives with your data and survives updates; `TTS_VOICE` in `.env` remains the default for a box nobody has chosen for. Boxes speaking through macOS rather than the speech service say so instead of listing names that would not apply. **Hosted boxes need `enable-teams` re-run** so the edge knows the new routes, otherwise the picker cannot load.

- **Fixed: the voice page was silent on an iPhone.** 1.20.0 moved the spoken reply from the browser's own speech engine to the assistant's voice, and on a phone the result was a page that answered in text and said nothing, which is the surface voice exists for. The replies were arriving: the box's log shows the audio built and sent for every one of them. iPhones grant permission to speak to a single audio player, earned the first time you tap something, and the page was politely getting permission for one player and then handing each reply to a brand new one that had never been granted anything. It now uses one player for the whole conversation. Two more things went in with it: the reply now plays even with the ringer switch off, which the old speech engine did for free and an audio file does not, and a reply the browser still refuses to play leaves a line you can tap to hear it instead of silence you have to guess at. Desktop browsers were never affected, which is why this shipped.
2026-09-01

The 1.20.1 fix did not work. It held the message and then dropped it anyway, which is the same lost message with a five-second pause in front of it. This is what actually delivers it, found by running it against a restarting box instead of reading the config.

- **Fixed: the message held during a restart is now actually delivered.** 1.20.1 taught the web server to wait for the assistant instead of rejecting a message during a restart, and on a real box the wait ended in the same failure: it held the message for five seconds and then dropped it, which is worse than dropping it immediately. Two reasons, both found by testing it on hardware rather than reading the config. The server was not keeping a copy of the message, so when the assistant came back there was nothing left to hand it. And the assistant kept accepting connections for the first moments of its shutdown, so a message arriving right then was taken and then abandoned, which the web server will not retry. Measured on the test box: a message sent one second into a restart used to fail after 5.5 seconds and now arrives, answered by the assistant that just came back. Re-run `enable-teams` to pick it up.

## 1.20.2 - 2026-09-01

The 1.20.1 fix did not work. It held the message and then dropped it anyway, which is the same lost message with a five-second pause in front of it. This is what actually delivers it, found by running it against a restarting box instead of reading the config.

- **Fixed: the message held during a restart is now actually delivered.** 1.20.1 taught the web server to wait for the assistant instead of rejecting a message during a restart, and on a real box the wait ended in the same failure: it held the message for five seconds and then dropped it, which is worse than dropping it immediately. Two reasons, both found by testing it on hardware rather than reading the config. The server was not keeping a copy of the message, so when the assistant came back there was nothing left to hand it. And the assistant kept accepting connections for the first moments of its shutdown, so a message arriving right then was taken and then abandoned, which the web server will not retry. Measured on the test box: a message sent one second into a restart used to fail after 5.5 seconds and now arrives, answered by the assistant that just came back. Re-run `enable-teams` to pick it up.

## 1.20.1 - 2026-09-01

A message you send while your assistant is restarting should arrive late, not never. On Teams it was arriving never, and the restart message 1.19.2 introduced was politely asking you to send one.

- **Fixed: a message sent while the assistant was restarting could vanish.** `/update` restarts the assistant to finish the job, and the message announcing it said "give me a minute, then say hello". On Teams, saying hello during that minute meant losing it: Teams delivers each message once, and while the app is down there is nothing to deliver it to. Two hellos were lost that way on the test box, nine seconds before it came back, and the only symptom was an assistant that appeared to ignore them. It now asks you to hold off and messages you itself when it is back, so there is no guessing. Telegram was never affected: it holds anything sent while the bot is away.

- **Changed: hosted Teams boxes come back faster, and the edge waits for them.** Re-running `enable-teams` sets two things that turn a lost message into a slow one: the web server now holds an incoming message for up to 15 seconds while the assistant is restarting instead of rejecting it, and the restart delay drops from 70 seconds to 5. The 70 seconds exists so a Telegram connection does not collide with itself on restart; a Teams box has no such connection, so the wait was buying nothing and costing messages. Run `enable-teams` once on any existing box (see docs/HOSTED-VPS.md).

## 1.20.0 - 2026-09-01

The voice page stops borrowing the client's operating system to talk. It now speaks in the voice the box is configured with, the same one Telegram has always used, and the speaker picker that has been decorative since the page shipped does what it says.

- **Changed: the voice page speaks in your assistant's voice, not your laptop's.** It used to hand the reply to the browser's own speech engine, so the same assistant sounded like a different one on a Mac, an iPhone, and a Windows laptop, and on a phone it often sounded like nothing anyone would choose. The server now speaks the reply, with the same voice Telegram already uses (`TTS_VOICE`), and the page just plays it. **Hosted boxes need one command after updating:** re-run `enable-teams --voice` as root and restart, so the edge knows about the new route. Until you do, the page answers in text and says it could not speak.

- **Fixed: the speaker picker on the voice page did nothing.** It listed your output devices and remembered which one you picked, and the browser went on playing wherever it liked, because the old speech engine's audio never passed through anything a page can redirect. Real audio does, so the choice is honoured now. On Safari and Firefox, which do not let a page choose an output device at all, the picker says so and is greyed out rather than pretending. Three workarounds went with the old engine: replies are no longer chopped into 180-character pieces to dodge a 15-second cutoff, there is no timer nudging a stalled queue, and the reply is no longer clipped at 1500 characters (the limit is now 4000, set by what the speech service itself accepts).

## 1.19.2 - 2026-08-31

The last piece of the same thread. 1.19.1 made an update's new skills visible on the boot that installed them; this makes the boot happen. An update that tells a client to restart a service they have no terminal to reach is an update that does not take effect, which is how a box ran two-day-old code with the new version sitting on disk beside it.

- **Changed: `/update` now restarts the assistant itself.** It used to end with "Restart the service to activate", which is fine on a laptop with a Restart shortcut and impossible on a hosted box, where there is no terminal to restart anything from. So the update did not take effect, and the only sign of it was that nothing had changed. It now goes quiet for a minute after applying and comes back on the new version. Where nothing would bring it back (a Windows logon task, or the app run by hand in a terminal) it does not exit and still asks for the restart, because ending the assistant with no way to start it again is worse than an instruction. `/update apply` says which of the two will happen before you confirm.

## 1.19.1 - 2026-08-31

A same-day fix for 1.19.0. The discovery interview shipped a few hours earlier and then failed to show up on the first box that installed it, for a reason that had nothing to do with the interview: a skill an update installs is not visible until the restart after the one that installed it. Any always-on skill in any future release would have hit the same wall.

- **Fixed: a skill installed by an update was invisible until the second restart.** The assistant builds its list of skills as it starts, and installs any always-on skills the update added a moment later, in that order. So on the first boot after an update, the new skill was on disk and missing from the list: `/skill list` did not show it, its trigger words did nothing, and asked directly, the assistant said it did not have it. That is the boot where you go looking for whatever the update added. Found on havn-test, where 1.19.0's own discovery interview was the skill that went missing. The list is now rebuilt after anything is installed.

- **Fixed: `/version` reported the version on disk, not the one running.** `/update` writes the new files and tells you to restart, and until you do, the old code keeps serving. `/version` was reading the file, so it answered with the new number from a process still running the old one, for as long as the restart was outstanding. It now reports what is actually running and says which version is waiting. `/update check` says the same rather than "You're on the latest version", which was true of the files and false of the assistant answering you.

## 1.19.0 - 2026-08-31

One onboarding session produced this entire release. Watching a new client set the assistant up made the same gap obvious three times over: it arrives knowing a one-line bio and nothing else, and nothing in the product did anything about that. So this is a release about the first day. The assistant now runs a real discovery interview, keeps what it learns somewhere that survives updates, and brings the interview up itself rather than waiting to be asked by someone who has no way of knowing it exists. The two fixes are the other things that session turned up.

- **New: a discovery interview, so your assistant knows your business before you have to explain it.** Say "interview me" and it walks you through nine short sections in about fifteen minutes: what the company does, what you are actually accountable for, the people whose names will keep coming up, your priorities for the next quarter, where your week goes, what you want taken off your plate, how much you want it to push back, what tools you live in, and what would make you unwilling to work without it after thirty days. It asks two or three questions at a time and follows the answers rather than reading a list, skips what does not apply, and takes voice notes. What it learns goes to `PROFILE.md`, which `CLAUDE.md` imports, so the profile is in the system prompt from the next fresh session onward. `PROFILE.md` is yours to edit and no update overwrites it. Always installed: fresh installs get it from setup, existing boxes on the next update.

- **New: your assistant brings up the interview itself, so nobody has to know it exists.** The interview above only helps if it gets run, and a client who installs the assistant, opens an empty chat, and reads no documentation has no way to find out about it. Where the chat platform allows an assistant to speak first (Telegram, Slack), it now says hello on its own the first time it starts up without a profile: a few lines on what it does not know about you yet, and an invitation to say "interview me" whenever you have the time. Teams does not allow that, since a bot cannot message a conversation it has never received anything in, so those installs get the same offer folded into the reply to whatever you say first, after that message has been answered properly. Either way it happens once. Run it, decline it, or say nothing, and it is never raised again. Installs that were already running when this shipped get the offer too, on their first message or restart after updating, as long as no profile exists yet.

- **Fixed: `/secret list` now shows every key you have, not just vaulted ones.** It read the vault and nothing else, so an install whose keys were written to `.env` at setup time (which is most of them) was told "No secrets in the vault yet" while the assistant was busy using those exact keys. It now reports the same three sources the engine resolves through, in the same order: vault, `.env`, service environment. Each key shows a masked four-character tail so you can match it against a provider dashboard, keys set in two places say which copy wins, and keys the engine reads but cannot find anywhere are listed by name. Secret-looking names your skills use (`PERPLEXITY_API_KEY`, `NOTION_TOKEN`) are included and marked as not read by the engine; ordinary `.env` config is not, so the list stays a list of keys.

- **Fixed: the writing skill still introduced itself as a Gemini skill.** Wordsmith became provider-agnostic in 1.17.0, but its manifest went on describing it as "delegate prose generation to Gemini 2.5" and listing a Google API key as a prerequisite. That file is not documentation: it is the text injected into the assistant's context whenever the skill matches, so for two releases the assistant was told to look for a key it does not need. The manifest, README, and setup guide now say what the skill actually does, and a test fails if a provider name gets written back into either field. Also documented, for the first time, what happens on a subscription-only install with no API key at all: the script says so and the assistant writes the copy itself, which is a normal outcome rather than the failure it was previously reported as. The last of Wordsmith's opt-in plumbing, a settings field the wizard stopped writing in 1.17.0, is gone with it.


## 1.18.0 - 2026-08-29

Two new ways to reach your assistant. Microsoft Teams, for people whose working day already lives there, and a voice interface in the browser, for when typing is the wrong tool. Both were built against a real pilot box rather than in theory, which is where most of the smaller fixes here came from.

- **New: Microsoft Teams as a chat surface.** Choose Teams in setup, register one Azure Bot per install with `npm run teams-register`, expose the webhook on a hosted box with `enable-teams` (a Node script run once as root: Caddy, one path, Bot Framework tokens checked on every request), and upload the app package `npm run teams-manifest` builds. Text with Markdown, a typing indicator, approval buttons as Adaptive Cards, files and images sent to the assistant, and audio files shared into the chat (transcribed like Telegram voice notes; needs `OPENAI_API_KEY`) all work in 1:1 chat. Replies arrive as one message rather than streaming in, because Teams desktop renders a message as first sent and does not reliably show later edits. Teams offers no voice-memo mic in bot chats, so dictate with the keyboard mic or use the voice page below. Registrations are single-tenant (Azure no longer creates multi-tenant bots), so the app installs in the tenant it was registered in. Not yet: the assistant speaking back (Teams has no bot voice bubble), sending files back, channels, laptop installs.

- **New: talk to your assistant in a browser.** A voice page: press to talk, and it transcribes what you said, answers, and reads the answer back. Works on iPhone, iPad, and desktop Safari, Chrome, and Firefox. On a hosted box, enable it with `enable-teams --voice` and restart; each person then sends `/voice ui` in their own chat to get their own link. That link is scoped to the chat that asked for it, expires (`VOICE_LINK_TTL_HOURS`, default 12), is cancelled by minting a new one, and can be killed with `/voice ui revoke`. It is deliberately not one shared address: the link is a credential, so each person holds only their own, nothing secret sits in the web server config, and the app refuses a link it cannot validate. Treat the link like a password and do not forward it. Needs `OPENAI_API_KEY` for transcription.

- **New: add API keys from the chat with `/secret`.** On a hosted box there is no terminal, so until now getting a key into the vault meant the operator SSHing in. `/secret set OPENAI_API_KEY` asks for the key as your next message and handles the whole exchange in bot code: the value never reaches the AI model, a key the provider rejects is not saved, your message is deleted from the chat, and the confirmation shows only the last four characters. `/secret list` and `/secret rm` round it out. Primary chat only; a pending request expires after 3 minutes. Details in docs/VAULT.md.

- **New: the hosted edge keeps an access log, with credentials redacted as they are written.** Boxes kept no record of who reached them, so "did anything else fetch that link" had no answer. Caddy now writes one JSON line per request to `/var/log/caddy/access.log`, rotated and capped at about 50MB. Because a voice link carries its credential in the query string and the page replays it as a bearer header, logging it plainly would have put working credentials on disk twice over: `?token=` is replaced, `Authorization` and `Cookie` are dropped, and client addresses are masked to the network rather than the host. Existing boxes pick it up on the next `enable-teams` run.

- **New: `TTS_VOICE` picks the voice that reads replies aloud.** It was fixed at `fable` in engine code, so an install that wanted a different one had to patch the source, and the next update silently changed it back. Set `TTS_VOICE` in `.env` (`alloy`, `echo`, `fable`, `onyx`, `nova`, `shimmer`); `.env` survives updates.

- **Fixed: an approval button can no longer fire twice.** Clicking Send on a draft ran the action and then cleared the keyboard, and that clearing was the only thing stopping a second click. It is a visual change the chat client may not apply, and a fast double-tap can beat it anywhere, so a second click could send the same email or post the same newsletter again. Each card now records its one answer, in a single atomic write so two clicks racing cannot both win, and a later click is told what the card was already answered with instead of quietly running again.

- **Fixed: `/update` on a source install no longer deletes its own build tools.** The reinstall step ran `npm install --production`, which removes TypeScript, and the rebuild right after it then failed with "tsc: not found", as did the rollback's rebuild, leaving a tree that reported the old version with a half-applied update underneath. Found on the first real `/update` of a hosted box (1.16.0 to 1.17.0). The update now reinstalls with `npm ci` against the lockfile that arrives with it, dev dependencies included. Installs still on the old updater need one manual `git pull && npm ci && npm run build` to get past it; see docs/HOSTED-VPS.md.

- **Changed: the hosted-VPS generator no longer demands a GitHub deploy token.** The repository is public again, so a fresh box clones it anonymously and `/update` needs no `GITHUB_TOKEN`. `make-cloud-init` treats `GITHUB_DEPLOY_TOKEN` as optional (give one only for a private fork; it still rides only in the clone URL and is reset out of the git remote right after), and the docs stop describing the repo as private.

## 1.17.0 - 2026-08-20

Two doors open: Microsoft shops can run the assistant under their own Azure agreement, and the writing skill now works with whatever AI you already pay for instead of demanding its own. Also, browser automation has been listed as a capability since the first release; this is the release where that starts being true.

- **New: Azure OpenAI is a supported provider.** For businesses that want the AI billed and governed under their existing Microsoft agreement: set `AI_PROVIDER=azure`, name your Azure resource and your deployment, and usage lands on the Azure invoice you already pay. Certified against a real Azure deployment on the same 36-task suite every other provider passes, which is how we caught Azure rejecting resumed conversations under the default API surface before any customer could. The assistant talks to Azure on its stable one. Details in docs/PROVIDERS.md.
- **Changed: Wordsmith writes with the AI you already configured.** The writing skill used to be opt-in and demand its own Google key, even when the assistant had a perfectly good provider set up. It is now installed for everyone and writes with whatever provider the install runs on (Anthropic, OpenAI, Google, or Azure). No extra key, no extra bill. Ask for `quality` or `fast` and it picks the right model for your provider; existing installs get it on `/update`.
- **Fixed: the writing skill now runs when your install lives behind a symlink.** Its "was I invoked directly" check compared paths literally, and on machines where the install path travels through a symlink it concluded it was not being run and exited silently with nothing. Every Mac's temp folder is such a path, which is how the new tests caught it.
- **New: a dry-run switch for the writing skill.** `WORDSMITH_DRY_RUN=1` prints which provider, model, and endpoint it would call, secrets redacted, no network. Handy when setup is not behaving and you want to see the wiring.
- **Fixed: the reconnect watchdog is yours to tune.** The Telegram connection watchdog restarts the service after 30 minutes of silence; `WATCHDOG_TIMEOUT_MIN` in `.env` now overrides that. Unset keeps the old behavior.

Browser automation, previously listed as a capability, never once worked on a shipped install:

- **Fixed: the assistant can now actually drive a browser.** Every piece was already here: a `/browser` command that starts Chrome ready to be controlled, and a launcher that connects to it and hands the tools over. Nothing connected the two. The file that tells the assistant which tools exist was never written, so on every install ever shipped the answer to "book this for me" or "log in and check that page" was a browser sitting open that it had no way to touch. Setup now writes that file. If you already have one listing other services, yours is merged, not replaced, and re-running setup a second time changes nothing.
- **Fixed: the browser software was being deleted from the installer before it shipped.** It was marked as a development-only dependency, and the build strips those out, so the finished bundle carried an empty folder where the browser tooling should be. The fallback was to download it from the internet on first use, at whatever version happened to be current that day, which is the exact thing the code above it says it exists to avoid. It is now packaged properly, which adds about 15 MB to the download, and setup offers to fetch the browser itself so the first request is not the slow one.
- **Fixed: `/browser` works on Windows and Linux, not just Macs.** It looked for Chrome at one hardcoded Mac path and nowhere else, so on the Windows and Linux bundles the command could only ever fail. It now checks the normal locations for your platform, and when Chrome genuinely is not installed it says so, rather than failing silently and looking broken.
- **Fixed: `/browser stop` can close a Chrome it has lost track of on Windows.** Stopping the browser normally works from what the assistant remembers starting. When that memory is gone, because the service restarted or something crashed, it falls back to finding whatever is holding the browser's port, and that fallback used a tool that exists on Macs and Linux but not on Windows. It never mattered before, because Chrome could not start on Windows in the first place. Now that it can, `/browser stop` would have quietly done nothing and left a browser open that only Task Manager could close.
- **Existing installs pick this up on `/update`.** The file that lists your tools is one an update deliberately never touches, so left alone this fix would have reached new installs only, and every assistant already out there would have kept the same broken capability it shipped with. Updating now registers the browser tools the same way it installs newly shipped skills: merged into what you already have, never replacing it, and a no-op if you have already got them or have edited the entry yourself.
- **Under the hood:** the writing skill is exercised as a real command-line program by the test suite on all three platforms (importing it into the test runner broke Windows CI three different ways), and Azure joins the provider certification grid. Suite at 583 tests.

## 1.16.0 - 2026-08-15

A daily briefing you can ask for in one sentence, and the reason the first one took an evening of back-and-forth. Underneath it, four places where the code worked out where it was installed by counting directories, got a different answer once compiled, and quietly did nothing.

- **New: a daily briefing skill, installed for everyone.** Weather, then the email that actually needs you, then today's calendar, then anything left hanging from yesterday. Ask for it and you get it; ask for it every morning and it schedules itself. Existing installs pick it up on `/update` without re-running setup.
- **New: the briefing writes prose instead of pasting a table.** Email search results arrive as rows of IDs, labels and thread identifiers, and the first briefing forwarded them verbatim, which is unreadable on a phone. It now names who needs a reply and what they want, then compresses everything else into a sentence. IDs never appear; if you want to act on something you ask, and it looks that up.
- **Fixed: the assistant no longer invents its own scheduler.** Asked to run something daily, it had no way to use the scheduler that ships here, because the instructions only showed the `/schedule` command *you* type and it cannot send itself a message. So it reached past the product: first a scheduling tool belonging to the surrounding harness, which expires after seven days and dies when the assistant restarts, then a hand-written system job that `/schedule list` cannot see and no update will ever clean up. It now knows the command-line form, and is told plainly not to write cron, launchd or systemd entries by hand.
- **Fixed: your timezone is your timezone.** `America/Toronto` was hardcoded in three places that ship to customers: the scheduler's default, every newly created task, and the line in the model's own instructions stating the current time. An owner anywhere else got a briefing at whatever hour that happened to be locally, and had the wrong clock asserted as fact on every single turn, which quietly damages anything involving "today", "recent", or scheduling. All three now read the timezone setup already asked you for and wrote to `.env`, where it had been sitting unread.
- **Fixed: always-on skills reach existing installs.** The code that adds newly shipped skills on update looked for them one directory below where they are, found nothing, and gave up with a line in the log. So every skill added after your install was skipped, silently, forever. This is what would have kept the briefing above from ever reaching you.
- **Fixed: project context worked in testing and never in practice.** The part that reads `projects/` for background on what you are working on was pointed inside the compiled output rather than at your install, so it found nothing on every machine ever shipped.
- **Fixed: photos and voice notes are no longer written somewhere updates delete.** Uploads were landing inside the compiled output, which every update replaces wholesale.
- **Fixed: the status command reports on the real install.** It was reading a settings file and database in the wrong place, finding neither, and describing an install that was not there. That made it useless for precisely the situation it exists for.
- **Fixed: Gmail setup instructions match reality.** The skill still pointed at a moved repository and a Homebrew tap that now shadows the official package and fails. It also skipped the Google OAuth client you have to create first, without which authentication fails and says little about why.
- **Under the hood:** all four wrong answers came from the same habit of counting `..` from a file's own location, which changes meaning when the code is compiled and so was correct in every test run and wrong in every install. There is now one place that finds the install root by looking for `package.json`, everything uses it, and a test fails the build if a new file starts counting again. Suite at 431 tests.

## 1.15.0 - 2026-08-11

Six defects found by installing on two fresh Macs by hand rather than reading the code. Four of them stopped the assistant from ever answering a message, and every one reported success on the way past. If you have an install that finished cleanly and then did nothing, this release is why.

- **Fixed: the background service now actually starts.** It was told to write its output to a `logs` folder inside the install, and nothing ever created that folder. macOS will not create it for you, so the service registered and then failed to launch, every time, on every fresh install. Nothing looked wrong from the outside: setup said the assistant was running in the background, and the status command reported "stopped" rather than "broken". There was no log to explain the missing log. If you are in this state, restarting (the Restart shortcut, or reinstalling) clears it.
- **Fixed: installing again no longer leaves the previous install running.** macOS ignores a background service definition when one of the same name is already loaded; it does not re-read the file. So installing to a new folder wrote a correct configuration that was silently discarded, and the machine kept trying to run the *old* location, which by then was usually deleted. Setup, the installer and the status command all reported success while nothing could possibly start.
- **Fixed: setup asks which AI account you have, and signs you in.** It used to look for a `claude` command on your system and, not finding one, tell you to install one globally. The engine already ships inside the app, so that installed a second copy it never uses, while the thing genuinely missing (an account to sign in with) went unmentioned. Setup now asks whether you have a Claude subscription or an API key, in those words, and runs the sign-in there and then. If you defer the choice, your settings file spells out both routes.
- **Fixed: commands work whatever the capitalisation.** Typing `/chatID` instead of `/chatid` got you silence. Commands were matched against lowercase text while the checks either side of that were not, so the message was let through and then matched nothing, ending up at the model instead. It hit `/chatid` hardest, which is the one command meant to be used *before* setup is finished. Commands addressed to a named bot in a group chat (`/chatid@YourBot`) now work too.
- **Fixed: setup no longer tells you to start a second copy on top of the running one.** The closing checklist said "Test locally" directly above "Already running in the background". Doing both made them fight: the copy you start stops the background service, macOS restarts the service, and the restarted service stops your copy. What you saw was the app dying on launch for no reason. That step now appears only when nothing is running yet, and every command in the list uses full paths so it works from any folder.
- **Fixed: Gmail setup names both things it needs.** The instructions jumped straight to authenticating an account, on machines that had neither the `gog` tool nor the Google credentials it requires. Setup now offers to install `gog` when it is missing, and the guide covers creating your own Google OAuth client, the Homebrew-free download (releases are archives, so there is an extract step the old instructions skipped), and the seven-day token expiry that applies until you publish your Google app.
- **New: the self-test checks the install can actually reach a model.** It used to confirm the plumbing and report PASS on an install with no account behind it, which is exactly the install that then fails to answer your first message. It now fails, and says which of the two fixes applies. Add `--live` to make one real request, the only check that proves your credentials work rather than merely exist. `--skip-auth` keeps the old structural-only run.
- **Under the hood:** the setup checklist moved out of the script that prints it and into tested code, after producing three separate bugs in as many weeks. Suite at 406 tests.

## 1.14.3 - 2026-08-05

Three fixes found by installing on Windows by hand rather than reading the code. All three hit before the assistant answers its first message.

- **Fixed: the installer now tells you to double-click the setup file, instead of printing three terminal commands.** After unpacking a bundle, `install.mjs` finished with a list of `node` commands to run and never mentioned the `Setup <name>.command` / `.cmd` file sitting in the folder it had just created. The whole point of a bundle is that you never need a terminal, and its closing message was sending you to one. It now names the launcher, and keeps the commands underneath for anyone who prefers them.
- **Fixed: the assistant knows which computer it's on.** Its instructions said "you run as a persistent service on their Mac" on every install, including Windows and Linux ones. At best it contradicted itself out loud; at worst it believed the line and suggested `brew` or `launchctl` to someone who has neither.
- **Fixed: Gmail and Calendar now work outside a Homebrew Mac.** The `gog` command behind both was hardcoded to `/opt/homebrew/bin/gog` — the Apple Silicon Homebrew path and nowhere else. On Windows, on Linux, or on an Intel Mac (where Homebrew installs to `/usr/local`), the skill reported no connection and the calendar quietly injected nothing. It now checks the sensible locations for your platform and falls back to your `PATH`; set `GOG_BIN` in `.env` if yours lives somewhere unusual. Windows users need `gog` installed and authenticated — the skill now tells you how instead of guessing.
- **Under the hood:** fixed a Windows CI failure that blamed the wrong code. A test whose body included a dynamic import blew its 5-second budget on a slow runner, was abandoned mid-flight, and its leftover work then corrupted the *next* test's state, so the reported failure pointed at a feature that was working correctly. Suite at 342 tests.

## 1.14.2 - 2026-07-28

- **Fixed: setup no longer fails on its last step when you install from a bundle.** The wizard finished by running `npm install` and compiling the TypeScript, which only makes sense if you installed from a git clone. A bundle already ships the compiled app and its dependencies, and it carries its own Node — so on a machine that has no system Node, there's no `npm` to run at all. Setup did everything correctly and then reported `✗ npm install / build failed` on the way out. It now recognizes a prebuilt install and skips the build; clone installs still install and compile exactly as before. If you hit this, nothing was actually wrong with your install: fill in `.env`, run the self-test, and carry on.
- **Clearer instructions when setup finishes.** The closing "next steps" now name the exact Node that's running them, so a bundle install gets its own runtime's path instead of a bare `node` command that may not exist on that machine, and the self-test is listed first. When a build genuinely is needed and genuinely fails, the underlying error is printed instead of being swallowed.
- **Under the hood:** continuous integration now walks the setup wizard end to end on a freshly installed bundle on macOS, Windows, and Linux. The install rehearsal added in 1.14.0 stopped just short of the wizard because it's interactive — which is exactly why this bug and 1.14.1's shipped: the one step every new user walks through was the one step nothing tested. Suite at 263 tests.

## 1.14.1 - 2026-07-26

- **Setup no longer requires the Claude CLI.** If you're bringing your own API key (`AGENT_RUNTIME=ai-sdk` with an Anthropic, OpenAI, or Google key), the assistant never uses the Claude CLI — but the setup wizard refused to run without it anyway. It now warns instead, tells you both options, and carries on. Running on a Claude subscription still works exactly as before; only the unnecessary roadblock is gone. Node 20+ remains required.

## 1.14.0 - 2026-07-26

- **New: a real installer.** `node dist/scripts/build-installer.js` produces a self-contained bundle for your platform: the app, its dependencies, and a **pinned Node runtime** verified against nodejs.org's official checksums. Installing from a bundle means your system's Node version — or whether you have Node at all — no longer matters, and the whole class of "native module was compiled against a different Node" errors disappears. Unpack, run `node install.mjs`, follow the printed steps.
- **New: verify any install with one command.** `node dist/src/index.js --selftest` checks the load-bearing pieces offline — configuration, database, secret vault, engine selection, install layout — and prints a pass/fail per item. It's designed to pass on a fresh install before you've entered any credentials, so "did the install work?" and "did I configure it?" are separate questions with separate answers.
- **Windows: a real service.** Bundles built on Windows include a pinned copy of winsw; `service install` then registers a genuine Windows service that restarts on crash, replacing the logon-task baseline (which remains the fallback for non-bundle installs).
- **Under the hood:** continuous integration now performs a full install rehearsal on macOS, Windows, and Linux for every change — build a bundle, install it to a scratch directory, self-test the installed copy, dry-run the service registration. Also fixed: path resolution is now correct in every execution context (compiled, source, installed bundle). Suite at 258 tests. Signed .pkg/.msi packages come in a future release.

## 1.13.0 - 2026-07-26

- **Every skill now works on Windows and Linux.** The helper scripts behind the Apollo, web-research (Perplexity), Wordsmith (Gemini), and WordPress skills were bash — they only ran on macOS, and quietly required `jq` and `curl` without ever saying so. They're now plain Node scripts with zero dependencies (`node <skill>/<helper>.mjs`), so a skill that works on your Mac works the same on a Windows machine. Existing installs: re-run `npm run setup` or copy the updated skill folders from `templates/` to pick up the new versions.
- **Behavior is unchanged on purpose.** WordPress keeps its drafts-only guarantee (no publish, no delete, all nine verbs intact), Wordsmith still auto-loads your voice samples and accepts piped source text, web research keeps its citations block and long deep-research timeout, and Apollo still prefers the environment variable over the key file.
- **Under the hood:** the shipped product now contains zero shell scripts, enforced by a test with no exemptions left. This was the last portability item before the installer release.

## 1.12.0 - 2026-07-25

- **New: run the assistant as a proper background service with one command.** `node dist/scripts/service.js install` registers the assistant with your OS — launchd on macOS (starts at login, restarts if it crashes), a systemd user service on Linux (same), or a logon task on Windows. `status`, `logs`, `start`, `stop`, and `uninstall` round it out, and `install --dry-run` shows exactly what would be written before anything touches your system. Windows note: the logon task doesn't restart on crash; the installer release upgrades it to a full Windows service.
- **The setup wizard is now one cross-platform flow.** `npm run setup` walks you through everything the old bash script did — your name and your assistant's personality, messaging platform, up to two Gmail and two Outlook accounts, and seven opt-in skills (web research, Apollo, Wordsmith, anti-library, Notion, Kanban Zone, WordPress) with their API keys — and it now runs on Windows too. Two fixes came along: re-running setup can no longer wipe your existing `.env` (it refuses to overwrite it), and setup hands service installation to the service command above instead of writing its own startup file.
- **Under the hood:** the last bash script (`setup.sh`) is gone; the product's automation is 100% TypeScript, enforced by a test that fails the suite if a shell script ever reappears. The wizard's decisions (which skills to install, which files to substitute, when a secret file must not be overwritten) are all unit-tested. Suite now 245 tests across macOS, Windows, and Linux CI.

## 1.11.0 - 2026-07-25

- **New: keep the vault's encryption key in your OS credential store.** Until now the vault's master key lived in a `vault.key` file protected by file permissions — solid on macOS and Linux, but Windows has no equivalent of those permission bits. Run `node dist/scripts/vault-cli.js migrate-key-to-keyring`, add `VAULT_KEY_BACKEND=keyring` to `.env`, and the key moves into the macOS Keychain, Windows Credential Manager, or Linux Secret Service instead. The migration verifies your secrets decrypt through the new home before telling you it's safe to delete the old key file, so there's never a moment where the key exists nowhere. The file backend stays the default and keeps working unchanged — headless servers should stick with it. See `docs/VAULT.md`.
- **All maintenance scripts now run on Windows and Linux, not just macOS.** The daily repo sync, the nightly-reflection wrapper, the Telegram notify helper, the tunnel starter, and the Playwright browser-connect launcher were bash scripts; they're now Node, run as `node dist/scripts/<name>.js`, and behave identically on every OS. Two of them got genuinely better in the move: the notify helper now finds your bot token even after you've migrated it into the vault (the bash version quietly broke there), and the repo sync's safety guards — refusing to commit anything that looks like a secret, contains private-key material, or exceeds GitHub's file-size limit — are now covered by automated tests instead of being folklore.
- **Under the hood:** the new `@napi-rs/keyring` dependency was supply-chain-vetted before install (no install-time scripts anywhere in it, official napi-rs project, 2M+ weekly downloads, prebuilt binaries, pinned to an exact version), and the test suite (now 216) includes a gate that fails if any bash script ever reappears in the product.

## 1.10.0 - 2026-07-25

- **Fixed: the assistant's shell tool now works on Linux and Windows.** On the AI SDK runtime, the built-in shell tool hardcoded macOS's `/bin/zsh`, so on any other OS every command silently failed with a bare "exit code: 1". It now picks the right shell for the platform: zsh, then bash, then sh on macOS/Linux (loading your profile so tools like homebrew and nvm are on PATH), and cmd.exe on Windows as a working baseline. If you ever wondered why a Linux install seemed unable to run commands, this was it.
- **Every change is now tested on macOS, Windows, and Linux.** The repo has continuous integration that builds and runs the full test suite on all three operating systems for every change. Windows and Linux support stop being aspirational the moment a machine checks them on every commit.
- **Cleaner defaults for the optional dashboard integration.** The cockpit/dashboard file paths previously assumed one specific machine layout. They're now configured via `DASHBOARD_DIR` and `DASHBOARD_DATA_DIR` in `.env`, and when unset the integration is simply off — no stray warnings, no files written to unexpected places. If you were using the cockpit with the old hardcoded layout, set those two variables to keep it working.
- **Under the hood:** a guard test keeps machine-specific paths from ever creeping back into the shipped code; vault file-permission tests are scoped to POSIX systems (on Windows, key protection will come from the Credential Manager integration planned for the installer release).

## 1.9.0 - 2026-07-25

- **Scheduled tasks now respect your engine routing.** `AGENT_RUNTIME_CRON` was supposed to let unattended work run on a different engine than live chat, but only the nightly reflection honored it — every other scheduled task quietly ran on the chat engine. Now all scheduled work goes through the cron lane, so "chat on the API model, overnight jobs on my Claude subscription" works exactly as configured.
- **Switching providers mid-conversation no longer breaks your sessions.** Conversation history saved under one provider carries vendor-specific metadata (like Anthropic reasoning signatures) that other vendors' APIs reject. The assistant now remembers which provider wrote each session and automatically scrubs that metadata the first time you continue a conversation on a different provider. Your memory, skills, and schedules were always provider-neutral; now in-flight conversations survive the switch too.
- **New: see what the assistant costs you.** When running on the AI SDK runtime (`AGENT_RUNTIME=ai-sdk`), every turn's token usage is recorded locally. `node dist/scripts/usage-report.js --days 30` shows tokens per day, provider, and model — input, output, cached, and reasoning — so you can see where your API bill comes from before your provider's invoice does. Counts only, no dollar estimates; your provider's console stays the billing source of truth. Claude-subscription turns aren't metered (there's no per-token bill to watch).
- **New docs.** [docs/PROVIDERS.md](docs/PROVIDERS.md): everything about bringing your own model — per-provider setup, self-hosted endpoints, routing chat and scheduled work to different engines, certifying a model against your workload, and switching later. [docs/VAULT.md](docs/VAULT.md): keeping your API keys encrypted at rest. Both linked from the README and setup guide.
- **Under the hood:** 16 new tests (suite now 189), including a mock-model integration test proving completed turns land in the usage log. Metering is wrapped so a metering failure can never break a conversation turn.

## 1.8.0 - 2026-07-25

- **New: clean up old Gmail without paying an LLM to do it.** The seeded "Gmail Promo Cleanup" job spins up a full model session every run (~22k tokens, $12-15/day at daily frequency) for what is really a search-and-trash operation. `node dist/scripts/gmail-cleanup.js` now does the same work deterministically for free: promos older than 3 months and anything older than 5 years go to Trash (starred mail is always protected, and Gmail's own 30-day Trash purge is your undo window). Your assistant only gets involved — and only spends tokens — when something was actually trashed or an error needs your attention; it then messages you a short report. Set `GMAIL_CLEANUP_ACCOUNT` in `.env` and schedule it with launchd, cron, or Task Scheduler — setup, dry-run instructions, and per-OS scheduling examples in `docs/GMAIL-CLEANUP.md`. If you seeded the LLM version, delete it once the sweep is scheduled.
- **It handles Gmail's sharp edges.** Gmail search matches whole threads, so "not starred" queries can still return a starred message whose sibling matched — every message is re-checked individually before trashing. And Gmail's search index lags behind changes, so just-trashed messages reappear in results — the sweep tracks what it trashed and won't loop on ghosts. Try `--dry-run` first: it counts what would be trashed without touching anything.
- **New: one-shot scheduled tasks.** `schedule-cli create ... --once` makes a task that runs once and deletes itself, instead of quietly re-firing on the next matching date (a "run at 2:17pm today" cron would otherwise come back every year). The cleanup sweep uses this for its reports; it's there for anything else that needs a point-in-time dispatch.
- **Under the hood:** the sweep logic lives in `src/gmail-cleanup/` behind a fake-able Gmail boundary with 24 tests that never touch a real mailbox (26 new tests total, suite now 173). Tests are also now fully isolated from a live install: `AGENT_STORE_DIR` and `DASHBOARD_JOBS_FILE` overrides keep the suite away from your real database and dashboard files.

## 1.7.0 - 2026-07-24

- **New: keep your API keys in an encrypted vault instead of plain text.** Until now every secret (Telegram bot token, provider API keys) lived unencrypted in `.env`. The assistant now has a local vault: an AES-256-GCM encrypted file with a separate key file locked down to your user account, read before `.env` and the process environment. Nothing changes until you opt in — run `node dist/scripts/vault-cli.js migrate TELEGRAM_BOT_TOKEN ANTHROPIC_API_KEY OPENAI_API_KEY` (any names you like) to copy keys from `.env` into the vault. The copy is non-destructive: values stay in `.env` until you remove them yourself, and anything not in the vault keeps working exactly as before.
- **A small CLI to manage it.** `vault-cli` supports `set` (reads the value from stdin so it never lands in your shell history), `get`, `list` (names only, never values), `rm`, and `migrate`. Set `AGENT_VAULT_DIR` to keep the vault somewhere other than the default.
- **Every secret consumer goes through the vault.** The Telegram bot token, the Claude overflow key, and the OpenAI/Google/voice keys all resolve in the same vault → `.env` → environment order, so a migrated key is picked up everywhere with no other configuration.
- **Under the hood:** new `src/vault/` module (crypto, store, resolver) built on Node's built-in crypto — zero new dependencies. Vault files are gitignored, the key file is created with 0600 permissions, and decryption fails closed if the encrypted blob is tampered with. 29 new tests (suite now 147) plus a `vitest.config.ts` so tests run against an isolated vault directory.

## 1.6.0 - 2026-07-23

- **New: certify which models can actually run your assistant.** A golden-set test suite (`scripts/ab-eval.ts`) runs a batch of real tasks — shell commands, file edits, multi-step work, remembering things across turns, following exact instructions — against whichever provider you point it at, and grades each one automatically. Run it against Claude, OpenAI, and Gemini side by side to see which models handle your workload before you commit to one. `--tier=smoke` is a quick 8-task check; `--tier=full` is the whole 35-task grid.
- **Lock in a baseline and catch regressions.** Once you're happy with a run, `--update-baseline` saves it as your certified bar (a committed `certification/baseline.json`). Later runs with `--baseline` compare against it and exit non-zero if anything that used to pass now fails, or if a provider you certified didn't run this time, so you can wire it into CI. `--save` keeps a history of individual runs for before/after comparison.
- **Testing the harness costs nothing.** The 28 automated tests for the suite run against a stand-in engine, so `npm test` stays free; only a real certification run against live providers spends tokens.
- **Under the hood:** the eval logic moved into a `src/eval/` module (task catalog, runner, regression diff, persistence) behind a thin CLI, so it is unit-tested and easy to extend with your own tasks. This repo ships without a baseline; you seed your own from your own providers (see `certification/README.md`).

## 1.5.0 - 2026-07-20

- **New: run your assistant on OpenAI or Gemini, not just Claude.** This is the payoff of the LLM-agnostic roadmap started in 1.3.0. Set `AGENT_RUNTIME=ai-sdk` in `.env`, then pick a provider and model with `AI_PROVIDER` (`anthropic`, `openai`, or `google`) and `AI_MODEL`. The assistant keeps all its skills, tools, memory, and scheduled tasks — only the engine underneath changes. Claude on your subscription is still the default; nothing changes unless you opt in.
- **Self-hosted and OpenAI-compatible models too.** With `AI_PROVIDER=openai` you can set `AI_BASE_URL` to point at any OpenAI-compatible endpoint — Ollama, vLLM, LM Studio, or a gateway — so a local model runs the assistant with no code changes.
- **Different engines for chat vs. scheduled work.** `AGENT_RUNTIME_CRON` lets unattended jobs (like the nightly reflection) run on a different engine than your live chat — for example, keep costly overnight work on your subscription while chat talks to an API.
- **Subscription overflow.** On the Claude runtime, if your subscription usage window runs out mid-conversation and you've set `ANTHROPIC_API_KEY`, the assistant finishes the reply on API billing instead of stalling, and tells you it switched. Leave the key unset to keep it off.
- **Cost control for the API runtime.** `AI_HISTORY_MAX_BYTES` caps how much conversation history is re-sent each turn, trimming the oldest turns when a chat gets long.
- **A cross-provider test harness.** `scripts/ab-eval.ts --providers=anthropic,openai,google` runs a golden-task suite against each engine so you can see which models handle the assistant's workload. Many more automated tests too (`npm test`).
- **Under the hood:** a new runtime (built on the Vercel AI SDK) owns the tool loop, session persistence, MCP tools, and system-prompt assembly, all behind the same runtime interface introduced in 1.3.0.

## 1.4.0 - 2026-07-15

- **Fixed: changing your model in Claude Code no longer breaks your assistant.** Until now the assistant quietly borrowed whatever model you last picked in Claude Code (the `model` setting in `~/.claude/settings.json`). That sounds harmless, but the two don't update in lockstep: the assistant runs its own bundled copy of the Claude engine, which only understands the models it shipped knowing about. So picking a brand-new model in Claude Code could leave the assistant asking its older engine for a model that engine had never heard of. Everything still worked while you chatted, and then every scheduled task failed overnight with "There's an issue with the selected model" — until someone noticed in the morning. Your assistant now chooses its own model and ignores that setting entirely, so the two can't drift apart.
- **New: you can pick the model your assistant runs on.** Set `AGENT_MODEL` in `.env` to `sonnet` (the new default), `opus`, or `haiku`. Opus is the most capable and the most expensive; haiku is the fastest and cheapest. Use these short names rather than a specific version like `claude-opus-4-6` — the short names keep working when the engine updates. Changing it takes effect on the next restart.
- **Heads up:** if you had deliberately set your assistant to Opus via Claude Code's model setting, it now runs on Sonnet instead. Put `AGENT_MODEL=opus` in your `.env` to get it back. If you never touched that setting, this changes nothing for you.
- **More automated tests.** The suite now covers the model pin, so a future change can't silently drop it and reintroduce this bug (`npm test`).

## 1.3.0 - 2026-07-12

- **Groundwork for choosing your own AI model.** The Claude engine now sits behind a pluggable runtime interface (`src/runtime/`) instead of being wired directly into the assistant. Nothing changes in day-to-day use: Claude is still the engine and behaves exactly as before. This is step one of the LLM-agnostic roadmap; future releases will let you point the assistant at OpenAI, Gemini, Azure, or your own self-hosted models by setting `AGENT_RUNTIME` in `.env`.
- **First automated tests.** The repo now has a vitest suite covering the new runtime seam (`npm test`).
- Fixed the `VERSION` file, which was left at 1.2.0 when 1.2.1 was released.

## 1.2.1 - 2026-06-23

- **Nicer-looking replies on Telegram.** Tables in your assistant's answers now show up as cleanly aligned columns instead of raw `| pipes |`. Quoted text (lines that start with `>`) shows up as a proper indented quote — long quotes get a "tap to expand" preview so they don't take over the whole screen.
- **No more silent "(no response)" answers.** If your assistant gets cut off mid-reply (network blip, hit a limit, etc.) it now sends what it had written so far, marked as a partial reply, instead of acting like it had nothing to say.

## 1.2.0 - 2026-06-15

- Expanded the starter skill pack: `apollo`, `wordsmith`, `antilibrary`, `notion`, `kanbanzone`, `wordpress`, all opt-in via setup.sh.
- `decision-log` (always on): append-only record of decisions with Decision / Why / Alternatives / Owner / What-would-change-my-mind. Triggers on phrases like "log a decision", "we decided", "what did I decide about X".
- Wordsmith voice-samples: drop real `.md` writing samples into `skills/wordsmith/voice-samples/` and `wordsmith.sh` auto-loads them into the voice block. Concrete examples mirror voice better than abstract style rules.
- setup.sh: up to 2 Gmail + 2 Outlook accounts via primary/secondary skill folders.
- setup.sh: new `write_secret` helper refuses to overwrite a pre-existing non-empty key file (including symlink targets) — prevents accidental clobbering of real credentials during re-runs.
- setup.sh: fixed `TEMPLATE_DIR` (was pointing at repo root; now resolves to `templates/`).
- Updater: `templates/` is now part of the engine update set, so new always-on skills land on every `/update apply`. Existing user skills in `skills/` are still preserved.
- New `src/skills/sync.ts`: installs missing always-on skills (with `{{OWNER_NAME}}`/`{{PROJECT_PATH}}` substitution) on every boot and after every update. Idempotent — never overwrites a user-customized skill.

## 1.1.1 - 2026-06-15

- Fix stale references in the kanbanzone skill template: removed a pointer to a nonexistent `kanbanzone-sway-crm` sibling skill, and corrected the helper script name from `sway.py` to `kz.py`.

## 1.1.0 - 2026-06-14

- Always-on skill catalog: `buildSkillIndex()` injects an `<available-skills>` block every turn so the assistant is aware of its full toolbox and can route to a skill even when the message lacks a literal trigger word. Full SKILL.md still loads lazily on trigger.
- New default `skill-builder` skill: guides creating, optimizing, and auditing skills against the manifest.json + triggers model (installed by setup.sh alongside weather and decision-log).

## 1.0.0 - 2026-05-25

- Initial release
- Telegram and Slack platform adapters
- Skills system with drop-in folders
- Scheduled tasks with cron expressions
- Voice message support (STT/TTS)
- Memory system with episodic, semantic, and auto-memory providers
- Browser automation via Chrome CDP
- Update system with /update command and morning briefing integration

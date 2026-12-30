# The web app

A page in your browser where you can chat with your assistant, keep projects and
goals, and see the files it works with. It is the same assistant as your chat
app, with more room.

## Getting in

Send `/app` to your assistant in your one-to-one chat. It replies with a
sign-in link. The link works once and expires after 15 minutes. Open it in your
browser and you are in; you stay signed in on that browser for 30 days, and
every visit extends it.

- On a box with a public address the link looks like `https://your-address/app#token=...`.
- On a box without one, the link only works on the same Wi-Fi as the box.
- If the page shows "Send /app to your assistant", your sign-in ended. Send
  `/app` again.

## Signing out

Send `/app signout` in your chat. It signs out every browser, and tells you how
many. You can also sign out from **Settings** in the page.

## A sign-in link for Apple's App Review

For the operator, and only on a demo box with nothing personal on it: Apple's
reviewer of the Havn iPhone app needs a sign-in that keeps working, and a normal
link works once. A review link works any number of times until it expires (60
days unless you say otherwise, 180 at most) or you cancel it.

It is off by default. Turn it on by adding `REVIEW_LINK=on` to the box's
settings and restarting. On a hosted box, as `havn-admin`:

```bash
echo REVIEW_LINK=on | sudo node /usr/local/lib/havn/havn-root.mjs env-set && sudo systemctl restart havn
sudo -u havn -H /usr/bin/node --import /opt/havn/dist/src/hosted/node-paths.js /opt/havn/dist/scripts/review-link.js create demo.example.com
```

The same command takes `status` and `revoke`. On your own computer it is
`node dist/scripts/review-link.js`.

- Whoever has the link uses the assistant as its owner: chats, files, memory and
  any connected mailbox. Disconnect everything and clear the box first.
- Every session it opens ends when the link does. They show in **Signed-in
  devices** as "App Review".
- While it is on, the web chat runs only `/help`, `/newchat`, `/model`,
  `/effort`, `/cancel`, `/steer` and `/tips`, so a reviewer cannot get another
  sign-in or key, and Google Drive cannot be connected. Your own chat app keeps
  every command.
- `revoke` cancels the link, signs every browser and phone out, yours included,
  and ends the Shortcut key and voice links. `/app signout` in your chat app, or
  signing out other devices in Settings, cancels the link too.
- `create` also ends any Shortcut key, voice link and unused sign-in link, since
  a reviewer can read the web chats they were shown in. Clear old chats first.
- A reply, download or voice call already under way when the link ends is allowed
  to finish. A voice call stops at 45 minutes at the latest.
- When the review is over, run `revoke`, set `REVIEW_LINK=off` and restart. The
  restart also ends a voice call still running. Do this before going back to a
  version older than 1.110.0, which does not know about the link's end date.
- The assistant can run commands on its own box, so a determined visitor could
  still talk it into something. Treat the box as public: reset or delete it
  after the review.

## What is in it

- **Chats.** Conversations in the web app are separate from your chat app
  thread. Your chat app messages do not show up here, and the other way round.
  Each conversation keeps its history.
- **Projects and goals.** Group conversations by project. Goals are the
  Priorities section of your `PROFILE.md`, the same list your briefing reads.
- **Files.** A panel on the right shows the files in your assistant's folder.
  You can preview text, images and PDFs, and upload files for your assistant.
  Drag the panel's left edge to make it wider or narrower (or focus the edge
  and use the arrow keys); double-click the edge to reset it. The width is
  remembered in that browser.
- **Pictures, files and pasted text in a message.** Paste a screenshot or an
  image into the chat box, drop files on the chat, or use the paperclip. They
  wait above the box until you send, and you can remove any of them. Pasted
  text over about 4,000 characters becomes a "Pasted text" chip instead of
  filling the box. Up to 10 attachments per message, 25 MB each; screenshots
  larger than 2048 pixels are scaled down first. Your assistant sees the
  pictures themselves, not just their names.
- **Tips.** When your assistant suggests something you have not tried, the
  latest tip also shows as a quiet card above the chat, with Got it and Not for
  me. Answer it here or in your chat app and it clears from both. Send `/tips`
  in the web chat as in any other.
- **Settings.** What is connected (AI provider, Telegram, mail and calendar,
  voice), and your signed-in browsers. When a new version is waiting, a small
  download icon shows next to the Settings link; click it to see the update
  in Settings. It stays until the update is installed, even if you dismiss
  the banner.

### Projects

The plus next to Projects adds a project, and the pencil on a project edits its name and instructions or deletes it. A chat started under a project belongs to it for good: it follows the project's instructions and uses only the project's memory and pinned decisions, and commands typed in it, such as `/memory` and `/decide`, act on the project. The folders found under `projects/` are listed as before; they have no instructions and share General's memory. The [setup guide](SETUP-GUIDE.md#projects) has the `/project` commands.

### Sending while it is still answering

You can keep typing while the assistant is still writing a reply. Press Send
and your message waits its turn: it shows in the chat marked Queued, and runs
as soon as the reply before it is done. Send several and they run in the
order you sent them.

- **Edit or Remove** sit under each waiting message. Once it has started it
  can no longer be changed. A waiting message cannot be edited into `/cancel`,
  `/steer`, `/secret` or a key; send those as a new message.
- **Stop** ends the reply in progress only. The waiting messages stay and the
  next one starts. If the reply had already finished when you pressed it, Stop
  leaves the next message alone and the page catches up; press it again to
  stop that one.
- **`/cancel`** stops everything in the chat: the reply in progress, every
  waiting message in any of your chats, scheduled runs, and a voice call
  that is on, along with anything the call asked the assistant to look up
  or do.
- **Commands and buttons** wait their turn like any message, except `/cancel`
  and `/steer`, which act straight away.
- **`/secret`** always runs straight away, and so does the key a `/secret set`
  is waiting for. A key is never put in the queue, and a message that was
  already waiting is never mistaken for the key.
- **`/support`** works the same way. The description it asks for, and a typed
  Send, Edit or Discard on its draft, run straight away. A message that was
  already waiting is never taken as the description or as your answer to the
  draft; it goes to the assistant as an ordinary message.
- **`/request`** behaves the same: the request it asks for, and a typed Send,
  Edit or Cancel on its draft, run straight away. Its buttons answer only on
  its own draft card.
- **Reloading the page** loses nothing. The waiting messages are kept on the
  box, the page picks up the reply where it is, and a message is never sent
  twice. If you hit the AI limit, the waiting messages hold until you open
  the chat again or send something.

### Talking instead of typing

The microphone next to Send lets you dictate a message. Tap it, speak, and
tap it again (or press Send). The words land in the message box where your
cursor was, after anything you already typed, so you can read and fix them
before you send. Nothing is sent until you press Send yourself.

- **While it listens** the microphone turns red and pulses, with a timer
  beside it. It stops by itself at two minutes, keeping what it heard.
- **Who turns speech into text.** If your box can transcribe voice notes
  (it has an OpenAI key, and is not on a managed AI key), the recording goes
  to the box, which sends it to OpenAI for the words and then deletes it. The
  recording is never kept and never becomes part of the conversation. One
  recording is transcribed at a time, and one that takes more than a minute
  is given up on.
  Otherwise your browser's own speech recognition does it, and the words
  show as you speak. That can send your voice to your browser's maker (Apple
  or Google, for example).
- **No microphone button?** Your browser offers neither way, or the page was
  opened over plain `http://` on your network (browsers only allow the
  microphone on secure pages). Use the secure link from `/app`.
- **The first time**, your browser asks to use the microphone. If you said
  no, the page tells you how to turn it back on.
- It works while the assistant is still answering. What you send waits its
  turn as usual.

### Talking with your assistant (voice chat)

The waveform button beside the microphone starts a live voice call inside the
chat you have open. You talk, your assistant talks back, you can interrupt it,
and it keeps talking while it looks things up. It is the same live
conversation as `/voice/live` (see the setup guide), without a separate link:
the web app's sign-in is enough.

- **While a call is on** a red bar above the message box shows a running
  clock, Mute and End call. The waveform turns red too; tapping it again also
  ends the call. What you both say shows in the chat as you go.
- **Choosing the voice.** The bar has a voice list. Pick one before you
  start or during the call; changing it mid-call hangs up and reconnects in
  the new voice a moment later, and what was said so far stays in the chat.
  The last pick is remembered on that browser, and it is the same choice as
  on the voice page. Until you pick, the box's `LIVE_VOICE` is used.
- **What the call sends to OpenAI.** Your voice goes to OpenAI, which runs
  the call. So that the assistant can follow on from what you were typing,
  starting a call also sends the chat's 12 latest messages (yours and the
  assistant's, cut down to about a page of text) to OpenAI along with it. If
  something in this chat should not go to OpenAI, start the call in a new
  chat instead.
- **When the call ends** what was said is added to the chat, each line marked
  Voice call, so the conversation reads in order. The next message you type
  in that chat is told what was said on the call. Longer answers (a list, a
  draft) that the assistant puts in the chat during the call appear in place.
  The call is also saved under Calls on the live voice page.
- **Cost.** Calls are billed by the second to the box's OpenAI account, about
  $0.05 a minute plus the thinking. After a minute of silence a call pauses and
  costs about $0.02 a minute until someone speaks; Settings > Voice usage
  counts the paused time at that rate. A call ends when you press End, open
  another chat, delete the chat, close or reload the page, type `/cancel`,
  sign out, or after five minutes in which nobody speaks. Each call is capped
  at 45 minutes, and at most two can run on a box at once. If the box loses
  its own connection to the call, it ends the call and the page hangs up
  too, and what was said up to then is kept in the chat.
- **Typing still works** during a call, and messages wait their turn as
  usual. Dictation is off while a call has the microphone.
- **No waveform button?** The box has no OpenAI key, or uses a managed AI
  key. A dimmed button means this browser cannot make calls, or the page was
  opened over plain `http://`; tapping it says which.
- **The first time**, your browser asks to use the microphone. On a laptop,
  headphones stop the assistant hearing itself.

### Model and effort

Each conversation has two pickers at the top.

- **Model.** Which AI answers: Default, or any model `/model` offers (below).
  It lists the latest models from each AI company whose key is in your
  settings.
- **Effort.** How hard it thinks before answering: Low is quick, High and
  Extra high take longer and go deeper. Default leaves it to the assistant.
  It shows only the levels the chosen model offers, and is greyed out for a
  model with no effort setting.

### Commands

The slash commands from your chat app work here too, and they do the same
thing: `/schedule`, `/cancel`, `/skill`, `/memory`, `/support`, `/update`
and the rest. Type `/` in the message box to see the list. A command's answer
shows up in the conversation, buttons included.

- **`/model`** picks this conversation's model, the same as the picker.
- **`/effort`** sets this conversation's effort, the same as its picker.
- **`/newchat`** starts this conversation fresh. Your chat app's thread is
  left alone, and `/newchat` there leaves the web app alone.
- **`/secret set`** works as it does in your chat app. The message holding the
  key is never saved in the conversation history.
- A command the assistant does not know goes to the assistant as a normal
  message, as it does in your chat app.

## What the file panel hides, and why

The file panel never shows your assistant's working parts, data that covers
every chat on the box, or anything secret. It hides:

- **Program files and build output:** `src`, `scripts`, `tests`, `templates`,
  `deploy`, `public`, `dist`, `dist-installer`, `node_modules` and `coverage`.
- **Stores and operational data:** `store` (the database and saved keys),
  `logs`, `support-requests`, `certification`, and `workspaces` (copies
  left by shared workspaces before 1.96.0, which may hold access keys).
- **Saved settings and keys:** anything whose name starts with a dot, such as
  `.env`, `.git` or `.claude`, plus `roles.json` and `key_pair.txt`.
- **Anything that looks like a credential:** names with `token`, `secret` or
  `credential` in them, key and certificate files (`.key`, `.pem` and the like),
  `id_rsa`-style keys, and database files.

These names are hidden wherever they appear, not only at the top. A hidden file
looks the same in the panel as a file that does not exist. The panel is the only
thing that hides them: your assistant itself still works with your whole
folder. Files you add in the chat box wait in `workspace/uploads/tray/<chat>/`
until you send them, and are cleared after a day if you never do; a file with
the same name is kept and the new one gets a number added. Anything sent with a
chat message moves to `workspace/uploads/chat/<conversation>/` and is deleted
with the conversation.

**Whose files you see.** The main chat, the owner's, sees everything. When
someone else signs in from their own chat, the panel shows them, inside
`workspace/uploads`, only their own chats, their own projects and the files
they have not sent yet. Another chat's files, and files with no owner such as
Telegram downloads, answer the same as a missing file. A message can only carry
files the same chat added.

## Hosted boxes

A hosted assistant only answers on the addresses its provider has opened. Ask
your provider to run this on the box, once:

```
sudo node /opt/havn/dist/scripts/hosted/enable-teams.js <hostname> --web
```

It opens `/app`, records the address, and needs a service restart. If the box
also uses the voice page or Teams, they must pass those flags in the same run
(`--voice`), because running it again rewrites the whole list of open addresses.

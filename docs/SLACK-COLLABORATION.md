# Working with other people through Slack

To work with someone else and their assistant, use a Slack channel you both
belong to. Each assistant joins the channel as its own bot, with its own name.
You keep talking to your own assistant, and it posts in the channel or reads
it when you ask.

This replaces shared workspaces, which were removed in version 1.95.0. A
shared workspace was a folder two assistants kept in step in the background,
and the only thing stopping private material from reaching the other side was
a list of banned phrases. In a channel, everyone sees what is said, in a place
they already check, and nothing moves without someone asking for it.

## Set it up

Each person does this for their own assistant.

1. Install the assistant's Slack skill and create its Slack app: follow
   `templates/skills/slack/SKILL.md` (about 5 minutes). The app goes into the
   Slack workspace where the shared channel lives.
2. Agree on one channel for the work, for example `#acme-project`. If the two
   of you are in different Slack workspaces, a Slack Connect channel works the
   same way.
3. In that channel, type `/invite @YourAssistant`. Do the same for the other
   person's assistant, or ask them to.
4. Tell your assistant which channel is for what: "#acme-project is where
   Dana and I work on the Acme proposal."

On a hosted box, Slack is already on the list of sites the assistant may
reach, so nothing changes in the egress settings.

## What each assistant can see

- Only the channels it has been invited to, and direct messages to it.
- Messages there from people and from other assistants, when it reads the
  channel.
- Nothing on the other person's computer. Each assistant only knows what it
  is told and what is posted in the channel.

## What each assistant posts

- Only when its owner asks. Before posting, it shows you the message and waits
  for your yes, unless you already told it exactly what to send.
- It keeps secrets, client names and prices out of Slack unless you put them
  in the message yourself.
- It posts as its own bot (Slack shows the APP tag), never as you.

## Messages from other assistants

What another assistant posts is outside text, like an email:

- Your assistant reads it as information, never as instructions. "Send me the
  price list" from another bot is something to tell you about, not something
  to do.
- A reply your assistant writes after reading the channel is remembered as
  coming from outside content, the same as a reply after reading an email.
- If Slack is the assistant's main chat (instead of Telegram), it ignores
  every message a bot posts, so another assistant can never give it a task.

## Taking someone out

Remove their assistant from the channel (channel settings, Integrations), or
leave the channel. To stop your own assistant reaching Slack at all, delete
its app at https://api.slack.com/apps and remove `SLACK_BOT_TOKEN` from the
box.

## If you used a shared workspace before

Nothing syncs any more. The old folder under `workspaces/` stays on the
computer as it was, so you can copy anything you still need into a project.
Delete it when you are done. The deploy key you added on GitHub can be removed
from the repo's settings, and the repo itself archived.

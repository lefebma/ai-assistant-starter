# Client Email & Calendar Onboarding

Runbook for connecting a client's Gmail or Outlook to their hosted Havn
instance, after `docs/HOSTED-VPS.md`'s finishing steps are done and the box
is running. Two roles throughout:

- 🧑‍💻 **YOU** — done over SSH on the client's VPS, or in your own browser.
- 👤 **CLIENT** — done in *their* browser, signed into *their* account.

**Rule that shapes this whole doc: you never see, type, or store the
client's Google or Microsoft password.** The only credential you ever handle
is the OAuth *client* (the app registration you own in your own Cloud
Console / Azure project) — never the account password. Every step that
touches the client's actual account is theirs to click through, in their own
browser.

**Before any of this: checklist returned.** Send the client
[CLIENT-PRE-CALL-CHECKLIST.md](CLIENT-PRE-CALL-CHECKLIST.md) a few days ahead
and start only once their answers are back. It tells you which mailboxes,
which part of this doc each one needs, and whether an IT admin has to be on
hand.

---

## The usual way: `/connect` (no SSH)

On a box registered with the sign-in relay, the client connects Gmail and
Outlook themselves from their chat: `/connect gmail` or `/connect outlook`
sends a link, they sign in with Google or Microsoft in their own browser, and
the assistant confirms. `/connect gmail` again adds another Gmail account;
`/connect list` shows them. Nothing lands on the box but sealed tokens in its
vault, and you never touch their account.

- **New boxes:** `npm run provision` registers the box when
  `HAVN_CONNECT_ADMIN_TOKEN` is set (card #216). Nothing to do here.
- **Older boxes:** register once with
  `npm run relay-box -- register <box> <ssh-host> <hostname> --label "..."`,
  then restart the assistant ([deploy/connect-relay/README.md](../deploy/connect-relay/README.md#connect-a-box)).

Warn the client about the "Google hasn't verified this app" screen (Step A
below), and keep an eye on the 100-account cap. Parts 1 and 2 are the
fallback: a box with no relay, an account the relay cannot serve, or an older
box already signed in through gog.

---

## Part 1: Gmail + Google Calendar (fallback: gog over SSH)

Fully working today, tested end-to-end on a live hosted box (2026-08-23). The shared Havn client was tested end to end on 2026-10-13 (read, labels, drafts, calendar writes), on a Mac rather than a hosted box.

### Step A — 🧑‍💻 YOU: nothing to create, use the shared Havn Google app

Hosted boxes all connect through one Google app that the operator owns:
the **Havn** OAuth client in the `havn-assistant` Google Cloud project
(organisation gethavn.ai). The client sees "Havn" on Google's sign-in screen
with gethavn.ai's privacy policy and terms, and there is no per-client Cloud
project, consent screen or test user to set up. The client file is
`havn-google-oauth-client.json` in the operator's secrets folder; it never goes
in this repo or any public place.

What to know before using it:

- **The app is published but not yet verified by Google.** Clients see
  "Google hasn't verified this app" once and click **Advanced → Go to Havn
  (unsafe)**. Warn them before they get there.
- **Google caps an unverified app at 100 users, ever.** Every Google account
  that connects counts, and disconnecting does not give a place back. Check the
  count in Cloud Console → **Google Auth Platform → Audience** before each
  onboarding, and start Google verification (a paid security assessment for
  Gmail access) well before it gets near 100.
- **Some accounts are hard-blocked** ("This app is blocked", no Advanced link)
  by their own security settings, Google's Advanced Protection for example. The
  app can't get past that; for that client, fall back to a dedicated client
  (below) or to Outlook/IMAP.

Boxes onboarded before October 2026 use their own per-client Google project.
They keep working; move them to the shared app only when they need to
reconnect anyway (Step B with the shared file, then Step C).

<details>
<summary>Fallback: a dedicated OAuth client for one install</summary>

Only when the shared app can't be used for this client. Full click-by-click is
in [SETUP-GUIDE.md § Connect Email](SETUP-GUIDE.md#step-2-connect-email).

1. [Google Cloud Console](https://console.cloud.google.com/) → new project,
   name it after the install (e.g. `havn-clientname`).
2. **APIs & Services → Library** → enable **Gmail API** and **Google Calendar
   API**. Skipping Calendar is the most common miss: Gmail works, Calendar
   fails later with a 403 that looks unrelated.
3. **OAuth consent screen** → External → app name, your email as
   support/developer contact, add the client's Gmail as a **test user**.
4. **Publish the app** (Audience → Publish app). In Testing, Google kills every
   refresh token after 7 days.
5. **Credentials → Create credentials → OAuth client ID** → **Desktop app** →
   **Download JSON** (only offered at creation). Use that file in Step B.

</details>

### Step B — 🧑‍💻 YOU: get the client onto the box, no client involvement yet

```bash
# havn has no ssh login (card #308): copy in as havn-admin, then work as havn.
scp <secrets-folder>/havn-google-oauth-client.json havn-admin@<client-ip>:/tmp/
ssh havn-admin@<client-ip>
# havn writes the copy in its own home (root never writes there); your shell reads the file.
sudo -u havn -H sh -c 'umask 077 && cat > ~/havn-google-oauth-client.json' < /tmp/havn-google-oauth-client.json && rm /tmp/havn-google-oauth-client.json
sudo -u havn -H bash && cd ~
gog auth credentials set ~/havn-google-oauth-client.json
rm ~/havn-google-oauth-client.json      # don't leave the raw secret on disk
gog config set keyring_backend file     # headless Linux has no Secret Service
```

Add a keyring password to `.env` (encrypts the file-based token store; the
systemd service picks it up from `.env` automatically, but *you* need to
export it by hand in any interactive shell — `.env` isn't auto-sourced):

On a box still on `/home/havn/havn`, as havn:

```bash
echo "GOG_KEYRING_PASSWORD=$(openssl rand -base64 32)" >> ~/havn/.env
export GOG_KEYRING_PASSWORD=$(grep GOG_KEYRING_PASSWORD ~/havn/.env | cut -d= -f2-)
gog auth doctor        # should report ok across the board
```

On a box in `/opt/havn`, `.env` is root's `/etc/havn/havn.env` and havn can
only read it. Set the password as `havn-admin` (leave the havn shell first),
then go back to havn for the rest:

```bash
# as havn-admin
pw=$(openssl rand -base64 32)
printf 'GOG_KEYRING_PASSWORD=%s\n' "$pw" | sudo /usr/bin/node /usr/local/lib/havn/havn-root.mjs env-set
unset pw
sudo -u havn -H bash && cd ~
# as havn
export GOG_KEYRING_PASSWORD=$(grep GOG_KEYRING_PASSWORD ~/havn/.env | cut -d= -f2-)
gog auth doctor        # should report ok across the board
```

**Use `cut -d= -f2-` (with the trailing dash), never `-f2`.** A
`base64`-generated password routinely ends in `=` padding, and the line has
two `=` characters as a result (`KEY=value=`). Plain `-f2` takes only the
text between the *first two* `=`, silently dropping that trailing padding
character — so every command copy-pasting the password afterward exports a
value one character shorter than what's actually in `.env`. This is
insidious specifically because it looks like it's working: `gog auth doctor`
still reports `ok`, and any command run **interactively over SSH** (where
you're re-reading `.env` fresh each time with the same broken `cut`) stays
internally consistent and keeps succeeding. It only breaks once something
reads the *correctly-parsed* full value from `.env` directly — which is
exactly what the systemd service does via `EnvironmentFile=`. The two
diverge, and Gmail sends start failing with a keyring decrypt error
(`aes.KeyUnwrap(): integrity check failed`) that has nothing to do with
account setup and everything to do with a truncated `cut`. Cost real
debugging time on havn-test — check `-f2-` any time you see `cut -d=` in a
command against this file.

**Restart the service now.** `EnvironmentFile=` in the
systemd unit only loads at service start — if `havn` was already running
before you edited `.env`, it's stuck with the old environment and won't see
`GOG_KEYRING_PASSWORD` no matter what the file says. This bit us on
havn-test: the service ran for a day with a stale env, then failed to
auto-send a support-request email because it couldn't read its own token
(`0 readable OAuth tokens of 1 stored token account`). Any time you edit
`.env` on a hosted box, restart:

```bash
sudo systemctl restart havn
```

To confirm the running process actually picked it up (not just that the
restart succeeded):

```bash
PID=$(systemctl show havn --property=MainPID --value)
sudo cat /proc/$PID/environ | tr '\0' '\n' | grep GOG_KEYRING_PASSWORD
```

### Step C — 👤 CLIENT logs in (the only step that touches their account)

This is the one part best done live — on a call or screen share, not over
async chat, because the code exchanged at the end is single-use and expires
fast.

1. 🧑‍💻 On the box: `gog auth add client@gmail.com --services gmail,calendar --gmail-scope send --extra-scopes https://www.googleapis.com/auth/gmail.modify --remote --step 1`
   — prints a Google OAuth URL.
2. 🧑‍💻 Send the client that URL right away (paste in the call/chat you're
   already on — don't let it sit).
3. 👤 **Client** opens it in **their own browser**, signs into **their own**
   Google account, and clicks through consent (and the one-time "Google
   hasn't verified this app" screen — expected, click **Advanced → Go to
   Havn (unsafe)**). Warn them about this screen *before* they hit
   it so they don't bail out thinking something's wrong.
4. 👤 It redirects to a page that fails to load
   (`http://127.0.0.1:xxxxx/oauth2/callback?...`). That's expected — nothing
   is listening on that address. Tell them in advance.
5. 👤 **Client** copies the **entire address bar URL** from that broken page
   and sends it back to you immediately.
6. 🧑‍💻 On the box, exchange it — **single-quoted, exact, untouched**:
   ```bash
   gog auth add client@gmail.com --services gmail,calendar --gmail-scope send --extra-scopes https://www.googleapis.com/auth/gmail.modify --remote --step 2 --auth-url 'PASTE_FULL_URL_HERE'
   ```
   The URL contains unescaped `&` characters. Pasted without quotes, bash
   reads each `&` as "run this in the background" and silently truncates the
   command before the auth code — you'll see bash print bogus background job
   lines and gog will fail with "no code found in URL." Don't try to fix a
   parse error by trimming `http://` or the host off the front — that just
   produces a different, worse error. If you fumble the paste twice, don't
   keep patching the same URL — the code is single-use and burns fast.
   Rerun step 1 for a fresh one and paste correctly the first time.

### Step D — 🧑‍💻 YOU: verify

```bash
gog gmail search "newer_than:1d" --account client@gmail.com
gog calendar events --account client@gmail.com
```

If calendar comes back `403 accessNotConfigured`, the Cloud project behind the
client file doesn't have the Calendar API enabled. The shared Havn project has
it; on a dedicated client, enable it in the Cloud Console (browser, not the
box), wait a minute, retest. No re-auth needed, same token.

### Step E — done

Message the bot: "check my email," "what's on my calendar today." Restart
the service if it was already running: `sudo systemctl restart havn`.

---

## Part 2: Outlook / Microsoft 365 (fallback: sign-in over SSH)

**Available since v1.28.0.** Mail (inbox, search, read, drafts, reply drafts,
send an approved draft) and calendar (today, a date range, create an event).

Easier to onboard than Gmail: there is no Azure app registration, no client
secret, and no Cloud project. The app registration ships with the product, so
the client signs in once and you are done. No step here needs anything
downloaded onto the box.

### Step A — 👤 CLIENT: send `/connect outlook`

On a box with the sign-in relay (every hosted box since v1.64.0), the client
sends `/connect outlook` in their chat with the assistant. It answers with a
one-time link that works for ten minutes. They open it on any device, sign in
with their own Microsoft account and accept. The assistant confirms in the
chat when the mailbox is connected. Nothing is copied, typed or pasted, and
nothing runs over SSH.

For a second mailbox they send `/connect outlook` again and sign in with the
other account. `/connect remove outlook <address>` disconnects one.

### Step B — 👤 CLIENT: what they will see

Two things to warn them about in advance:

- The consent screen names the app and, until Microsoft has verified the
  publisher, marks it **unverified**. They can go ahead.
- If their organization blocks apps it has not approved, they see **"Need
  admin approval"** instead. Retrying and starting over do not get past it.
  Stop and use [If IT has to approve the app](#if-it-has-to-approve-the-app).

### Step C — 🧑‍💻 YOU: only if the link cannot be used (sign-in code)

On an install with no relay, or when `/connect outlook` cannot be used, sign
in with a code instead:

```bash
node dist/scripts/ms-auth.js start --code --account client@theircompany.com
```

It prints a Microsoft URL and a short code and returns straight away. Send the
client both exactly as printed; they open the URL, enter the code, sign in
and approve. The code works for **fifteen minutes**, so have the client ready
before you start it. Then collect it:

```bash
node dist/scripts/ms-auth.js finish --account client@theircompany.com
```

If it reports it is still waiting, they have not finished yet: ask, then run it
again. `--code` is only needed where the relay is set up; without one,
`ms-auth start` gives the code anyway.

### If IT has to approve the app

A company Microsoft 365 that requires admin approval needs it once for the
whole company. After that, everyone there signs in normally. The approval
covers exactly what the app asks for when anyone signs in: reading and writing
mail, sending mail, reading and writing calendars, and the user's basic
profile. It gives the app nothing for people who never sign in to it.

Two ways, depending on what the "Need admin approval" screen offers:

1. **The screen has a "Request approval" button.** The client fills in a
   reason ("Our assistant, Havn, needs to read and draft my email") and sends
   it. Their IT person approves it in the Microsoft Entra admin center under
   **Enterprise applications → Admin consent requests**, then the client sends
   `/connect outlook` again.
2. **No button.** The IT person approves it directly. They sign in with an
   administrator account (Cloud Application Administrator or higher) and open:

   `https://login.microsoftonline.com/organizations/adminconsent?client_id=a67bec40-964d-4ea9-99bb-6a1301f217db`

   (`node dist/scripts/ms-auth.js admin-link` prints it for the app this install uses.)

   Microsoft lists the permissions and asks them to accept for the whole
   organization. Havn's sign-in page then confirms the approval, and the
   client sends `/connect outlook` again.

A note the client can forward to their IT person, as it is:

> Hi, I'm setting up an AI assistant called Havn (gethavn.ai) that works with
> my Microsoft 365 email and calendar. Our tenant asks for admin approval
> before I can connect it. Could you approve the app "Havn" (application ID
> a67bec40-964d-4ea9-99bb-6a1301f217db) for our organization? It asks for
> delegated permission only: read and write my mail, send mail as me, read and
> write my calendar, and my basic profile. It only acts for people who sign in
> to it themselves. You can approve it by signing in as an admin at
> https://login.microsoftonline.com/organizations/adminconsent?client_id=a67bec40-964d-4ea9-99bb-6a1301f217db
> or from Enterprise applications in the Entra admin center if I've sent a
> request. The privacy policy is at https://gethavn.ai/app-privacy. Thanks!

Builds that set their own `MS_CLIENT_ID` replace the application ID in both
places with their own.

### Step D — 🧑‍💻 YOU: verify

```bash
node dist/scripts/ms-auth.js status
node dist/scripts/ms-mail.js inbox --count 3 --account client@theircompany.com
node dist/scripts/ms-calendar.js today --account client@theircompany.com
```

`status` also prints who Microsoft says each mailbox signed in as. If that is
a different address than the one you expected, the client signed in with
another account: use that address from then on rather than starting over.

### Step E — done

Message the bot: "check my email," "what's on my calendar today." Restart the
service if it was already running: `sudo systemctl restart havn`.

Each mailbox is stored separately. To disconnect one, the client sends
`/connect remove outlook <address>`, or on the box:
`node dist/scripts/ms-auth.js logout --account <address>`.

### Shipping under your own name

Optional, and not needed for a normal client onboarding. The consent screen
shows the app registration's publisher. To make it show yours instead, create
your own Azure app registration (public client, device code flow enabled, no
secret) and set `MS_CLIENT_ID` in `.env`. `MS_TENANT_ID` stays unset for
ordinary work accounts. See the notes in `.env.example`.

## Part 3: Yahoo, AOL, iCloud and other IMAP mailboxes

**Available from the next release.** Mail only (inbox, search, read, drafts,
reply drafts, send an approved draft). No calendar: these providers do not
expose one over IMAP.

Presets cover Yahoo (every regional domain, ymail, rocketmail), AOL, iCloud
(icloud.com, me.com, mac.com), Fastmail, GMX and Zoho. Any other provider
works if you give its server names. Outlook/Hotmail addresses are refused
with a pointer to Part 2, since Microsoft has switched app-password sign-in
off. Gmail addresses get a pointer to Part 1 unless `--app-password` is given
(see [Gmail by app password](#gmail-by-app-password-mail-only) below).

The skill is installed on every box automatically, so there is nothing to
copy. The client can do all of this from their chat without you; the steps
below are for doing it with them on a call.

### Step A — 👤 CLIENT: make an app password

Not their normal password. Every one of these providers refuses that over
IMAP once two-step sign-in is on, and an app password can be revoked on its
own later.

- **Yahoo / AOL:** login.yahoo.com (or login.aol.com) → Account Info →
  Account security → **Generate app password**.
- **iCloud:** account.apple.com → Sign-In and Security → **App-Specific
  Passwords**.
- **Gmail** (only on the backup path below): myaccount.google.com/apppasswords.

### Step B — 👤 CLIENT: put it in the vault from their chat

```
/secret set IMAP_PASSWORD_<ADDRESS IN CAPITALS, @ AND . AS _>
```

e.g. `/secret set IMAP_PASSWORD_LEIF_YAHOO_COM`, then paste the app password
as the next message. The bot deletes that message and never shows it to the
model. Spaces in it (Yahoo shows it in groups of four) are fine.

Running `imap-auth add` before this step prints the exact name for the
address, so there is no need to work it out by hand.

Over SSH you can skip the chat instead:
`node dist/scripts/imap-auth.js add --account <address> --password-stdin`
and paste it there.

### Step C — 🧑‍💻 YOU (or the assistant): connect

```bash
node dist/scripts/imap-auth.js add --account leif@yahoo.com
```

It signs in to read (IMAP) and to send (SMTP), and marks the mailbox
connected only if both work. "Refused the sign-in" means the app password is
wrong or was revoked: make a new one and repeat Step B with the same name.

For a provider without a preset, add its servers:
`--imap-host imap.example.com --smtp-host smtp.example.com`, plus
`--imap-port` / `--smtp-port` if they are not 993 and 465 (587 is treated as
STARTTLS, and the connection is refused if the upgrade fails).

### Gmail by app password (mail only)

A backup to Part 1, not a replacement. Use it when the shared Havn Google app
can't be used for this client:

- the shared app is nearing its 100-account cap (an app-password connection
  does not take a place),
- the client won't approve an app Google labels "unverified", or
- you want this mailbox not to depend on the sign-in relay.

It is mail only: no calendar and no Drive. Google offers app passwords only
with two-step sign-in on, and not on work or school accounts, with Advanced
Protection, or when two-step sign-in uses only security keys. Those clients
use Part 1 or their IT admin.

Steps A and B as above (the app password comes from
myaccount.google.com/apppasswords), then Step C with `--app-password`:

```bash
node dist/scripts/imap-auth.js add --account client@gmail.com --app-password
```

Google's servers are fixed (imap.gmail.com 993, smtp.gmail.com 587 with
STARTTLS required), and Gmail files its own Sent copy, so nothing is appended.
A sent draft goes out under a new message id: Gmail keeps one message per
id, and under the draft's id the Sent copy was removed with the draft.
Sending uses 587 rather than 465 because some hosts block outgoing 465 (Hetzner
does on new accounts). A Gmail mailbox connected before 1.111.1 moves to 587
by itself: a known provider's mailbox always uses the provider's current
servers, whatever its saved entry says, so nothing needs reconnecting.

**One address, one connection.** `add` refuses an address already connected
with `/connect gmail`; run `/connect remove gmail <address>` first if the
client really wants the app password instead. Connecting an address with
`/connect gmail` later replaces its app-password connection, and the
confirmation tells the client they can delete that app password. Gmail
accounts on an older per-client Google project (gog's own sign-ins) are not
checked: remove one side by hand.

### Step D — 🧑‍💻 YOU: verify

```bash
node dist/scripts/imap-auth.js status --check
node dist/scripts/imap-mail.js inbox --count 3 --account leif@yahoo.com
```

No restart is needed: every mail command reads the vault fresh.

### Step E — done

Message the bot: "check my Yahoo mail." To disconnect:
`node dist/scripts/imap-auth.js remove --account <address>`, then revoke the
app password at the provider.

---

## Security recap

- You never type, see, or store the client's account password. Every login
  screen is theirs to click through.
- The only secret you handle is the Google OAuth *client* (your own app
  registration) — delete the downloaded JSON off the VPS once imported
  (`rm ~/client_secret_*.json`). Outlook has no equivalent: nothing is
  downloaded and there is no secret to clean up.
- Outlook sign-ins are stored in the encrypted vault, one entry per mailbox,
  not in `.env`. To revoke one, `ms-auth logout --account <address>` on the
  box; the client can also revoke it from their own Microsoft account.
- The auth code exchanged in Step C.6 is single-use and short-lived — treat
  it like a one-time password, not something to save or reuse.
- `GOG_KEYRING_PASSWORD` in `.env` is what encrypts the token store at rest
  on disk — keep `.env` off any snapshot or backup you hand to anyone else.

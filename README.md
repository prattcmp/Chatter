# Chatter

## Disclaimer

This project was started for educational purposes and is [licensed under the MIT License](#License). You are welcome to contribute to it, fork it, or report on security issues to [security@tochatter.app](mailto:security@tochatter.app). I make no guarantees or warranties about the security, quality, performance, or safety of the code or application.

Security researchers should test following recognized ethical hacking practices and guidelines, such as:

- [OWASP Web Security Testing Guide](https://owasp.org/www-project-web-security-testing-guide/)
- [Penetration Testing Execution Standard (PTES)](http://www.pentest-standard.org/)
- [NIST SP 800-115](https://csrc.nist.gov/pubs/sp/800/115/final)

## Live Demo

Live Demo: [https://tochatter.app](https://tochatter.app)

**_While I try to ensure that it is safe and secure, I make no guarantees or warranties about the security, quality, performance, or safety of this application. Use at your own risk._**

## Screenshots

Taken from a local copy of Chatter with made-up demo accounts and messages.

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/sign-in-phone.png" alt="Sign-in page on a phone" width="200"><br>Sign in</td>
    <td align="center"><img src="docs/screenshots/chat-phone.png" alt="A chat on a phone" width="200"><br>A chat</td>
    <td align="center"><img src="docs/screenshots/chats-drawer-phone.png" alt="The chats drawer on a phone" width="200"><br>Chats drawer</td>
    <td align="center"><img src="docs/screenshots/settings-messages-phone.png" alt="Settings, Messages, on a phone" width="200"><br>Settings → Messages</td>
  </tr>
</table>

**Chats on a computer**, in light and dark mode:

![Chat list beside an open chat](docs/screenshots/chat-desktop.png)

![The same chat in dark mode](docs/screenshots/chat-desktop-dark.png)

**Settings → Messages:**

![Settings, Messages section](docs/screenshots/settings-messages-desktop.png)

**The public `/compare` page:**

![How Chatter compares with Signal and WhatsApp](docs/screenshots/compare-desktop.png)

## Getting started

Only Git is needed. The setup script installs Node and pnpm if they're missing
(asking first), creates `.env` with a fresh `APP_KEY` and sets up a local SQLite
database. It's safe to run again.

**Windows** (PowerShell or Command Prompt):

```powershell
winget install --id Git.Git --exact     # skip if you have Git
git clone https://github.com/prattcmp/Chatter.git
cd Chatter
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
pnpm dev                                # in a new terminal if Node was just installed
```

**macOS and Linux:**

```sh
git clone https://github.com/prattcmp/Chatter.git
cd Chatter
./scripts/setup.sh
pnpm dev
```

The scripts install [fnm](https://github.com/Schniz/fnm), Node 26 and pnpm. A
minimal Linux system also needs `curl` and `unzip`.

**Already have Node 24+?** Run `pnpm install`, then `pnpm run bootstrap`
(creates `.env`, `APP_KEY` and the database), then `pnpm dev`.

Then open [http://localhost:3333](http://localhost:3333). Every other setting is
optional and explained in `.env.example`.

If something goes wrong:

- **`node` or `pnpm` not found** right after setup: open a new terminal.
- **Windows still runs an old Node:** uninstall the one from nodejs.org in
  Settings → Apps.
- **`winget` not recognized:** install "App Installer" from the Microsoft Store.
- **Port 3333 in use:** change `PORT` in `.env`.
- **Start over:** stop `pnpm dev`, delete `tmp/db.sqlite3*` and run
  `pnpm run bootstrap`.

## Authentication

Off by default: the app runs as one local account that only asks for a name.
Set `AUTH_ENABLED=true` to require sign-in by email (magic link, optional
password) or Google, Microsoft or Facebook, with optional authenticator-app 2FA.
The two modes never share data. Without SMTP, magic links print in the terminal.

### Before you deploy

- **Auth disabled means no login at all.** Anyone who can reach the app _is_ the
  user, so use it only locally or on a private network.
- **Keep `APP_KEY` stable and backed up** with the database. It encrypts 2FA
  secrets, and losing it breaks two-factor sign-in.
- **Run `node ace auth:prune-tokens` daily** to clear expired sign-in links.
- **Add your own Terms and Privacy Policy** as HTML at
  `frontend/pages/legal/terms_and_conditions.html` and `privacy_policy.html`
  (gitignored; paths in `config/chatter.ts`). `/terms` and `/privacy` serve them
  as-is (inline styles allowed, scripts blocked), and sign-in links to them once
  they exist. Until then they return 404.

### How sign-in protects accounts

- **Magic links need a click** on a "Continue" page, so email scanners can't use
  them up and other sites can't sign someone in.
- **Social logins that don't verify emails** (Facebook, Microsoft) can't create or
  link an account until the address is confirmed by link.
- **Security changes ask you to confirm it's you** unless you signed in within
  10 minutes. Changing the password or 2FA signs out other sessions.
- **Sessions last 2 hours** unless "Keep me signed in" is ticked on /login (on
  by default in the iOS app, off in browsers). Then a "stay signed in" token,
  stored only as a hash, keeps you signed in until you log out or go 90 days
  without opening Chatter. Each use replaces the token, as OAuth servers rotate
  refresh tokens: a replaced token that turns up again more than 30 seconds later
  signs out that device and any copy of it. It only counts as replaced once the
  new one is used, so a reply that gets lost signs nobody out.
- **Sign-in never reveals whether an account exists**, and link requests are
  rate-limited per email and per IP.
- **Adding an email or phone number doesn't either.** Whoever tries sees what they'd
  see for any other. An email that's on another account stays there, and its inbox
  gets a notice instead of a link, at most one a day and three in 30 days. Every
  number is texted a code: numbers get reassigned, so one whose code comes back moves
  to the account that asked, and the account it leaves is emailed. It stays only when
  it's that account's only way in, which only whoever brought the code back is told.
  An account can ask 5 times an hour and 10 a day, a network 20 a day, and one email
  or number can be asked for 3 times a day from one network and 6 in all.
- **Passwords never leave the browser.** Argon2id (64 MiB, 3 passes, salted with
  the email) turns the password into a login key pair (Ed25519 + ML-DSA-87) and a
  separate key-unlock value. The server stores only the public key, and every
  check signs a fresh one-time challenge, so a captured request can't be
  replayed, even with a quantum computer.

## Chat and end-to-end encryption

`/chats` shows your chat list beside the open chat. Add people by email, phone
number or @username in the "To:" bar; nothing is created until the first
message. You can use a different name in any chat, and a chat under another name
is always separate.

**Usernames** are optional, set in Settings → Messages, and only a way for
people to start a chat with you: they never sign anyone in, and sign-up doesn't
ask for one. Each is 3 to 24 letters, numbers or underscores, starting with a
letter, stored in lowercase and unique (the database enforces it), so `@Ada` and
`@ada` are one person. Typed with its @, a username works wherever an email or
number does, allowlists included. Looking one up gets real keys or a lasting
decoy like any address, so chats never reveal whether a name is taken; only
saving one does, to signed-in accounts, 10 tries per 10 minutes. A name that's
changed, removed or left by a deleted account is held for 30 days (the time
other people's apps keep looking it up), and only its last owner can take it
back meanwhile. An account holds at most 3 at a time. The rules are in
`shared/username.ts`.

Messages can disappear after 1 minute to 1 year, set for all chats (Settings →
Messages), one chat or one message. The most specific setting wins, the time
counts from sending, and only the sender sets it. Each message shows its own
beside a clock, like "6 hr", to everyone in the chat. Deleting your own message
deletes it for everyone; deleting someone else's removes it from your devices
only. The browsers handle both, and to the server they look like any other
message.

**Group chats** (three or more people) have a name anyone in them can change,
and an optional photo. Whoever starts one owns it. The owner can hand it to
someone else (staying on as an admin), make admins, and delete the group for
everyone. The owner and admins can delete anyone's message for everyone and
change the photo; they can remove people, though only the owner removes admins.
Anyone but the owner can leave. A group starts with notifications off, and each
phone asks once whether to turn them on.

**Deleting your account** (Settings → Security) first hands each group you own
to whoever was added to it first and is still in it (or deletes the group if
nobody is), leaves every chat and deletes your encrypted vaults. Then the server
deletes the account. The server can't do the chat part, because it doesn't know
which chats are yours; it needs your chats unlocked in that browser.

**Profile pictures** are set in Settings → Messages and shown in chats where you
use your account name, from your next message in each. They and group photos
travel inside messages, about 6 KB each, so viewing one fetches nothing.

**Paying with Venmo:** the $ button above the message box fills in a payment and
opens Venmo with it: the app on an iPhone that has it, Venmo's website
everywhere else. You confirm it in Venmo. Nothing comes back, so Chatter never
says that a payment went through, writes nothing in the chat, and our server
never hears of it. It pays the phone number you typed to reach that person, or
else the email. If you know them another way (they wrote to you first, or you
used their @username), it asks you for one, because chats never show an address
you didn't type. In a group you pick who to pay. Venmo doesn't document the
addresses this opens, so they can stop working; they're in `shared/venmo.ts`.

### What the server never learns

- **Message content and names,** encrypted in the browser.
- **Who is in which chat.** Each browser has a random **mailbox** per chat,
  guarded only by a send token. No mailbox, board or vault is tied to an account
  unless notifications are on for that chat.
- **Your chat list, contacts and history,** kept in an encrypted **vault** under
  an id derived from your keys.
- **Who invited whom.** The server only learns that _someone_ invited an
  address. Invite emails say "Someone", at most one per address per hour.

**Notifications are opt-in per chat.** Turning them on links that mailbox to the
phone's push registration, so the server learns whose chat it is. Every message
carries a `ring` token that's different each time, so the server can tell a new
text from anything else only with the mailbox's key, which it holds only while
notifications are on. A first message from someone new always notifies.
Notifications carry nothing about the message, not even sealed: they say "New
message", and only the phone can tell which chat it's in.

**Reminders about unread messages** come from the iPhone itself, since the
server never learns what was read. In Settings → Messages, each can be turned on
or off: after 10 minutes (one for every message), and after 1 hour, 24 hours, 3
days, 7 days and 1 month, counted from the oldest unread message in the chat. The
first three are on by default. Reading the chat, or the message being deleted
or disappearing, takes its reminders back. A chat read on another browser stops
reminding once the iPhone app next opens and catches up.

**The number on the iPhone app's icon** is what the Messages and Email tabs show
together: chats with something unread (one each, however many messages wait),
plus unread mail in the Inbox. The phone works it out by itself, and the server
only learns what it knew. While the app is closed:

- A new message adds its chat at once, if the chat notifies this phone, and so
  does a first message from someone new. One in a chat with notifications off
  counts from when the app next opens.
- Mail counts whenever the phone fetches it in the background (see
  [Email](#email-and-calendar)), so it can be 20 minutes late or more, and it stands still
  after the app is swiped away.
- A chat read on another device comes off when the app next opens, since only
  then does the phone hear of it. Mail read elsewhere comes off with the next
  background fetch.

It needs notifications allowed, with Badges on (iPhone Settings → Apps → Chatter →
Notifications).

Chat requests go to `/m/*`, handled by `AnonymousGatewayMiddleware` before
sessions and logging, and refused if they carry a cookie. Blind-signed,
single-use **passes** (RFC 9474) limit abuse without revealing whose they are.
The open chat's id is after the `#` in the URL, which browsers don't send.

Other people can't learn whether an address has an account (lookups return real
keys or a lasting **decoy**), that two names are the same person (identities and
safety numbers differ per chat), or addresses they didn't type (shown as
"Invited participant" until that person writes).

**`/compare`** is a public page, open to anyone without signing in, that sets
these protections beside Signal's and WhatsApp's, weak spots included. Its facts
and sources are in `shared/comparison.ts`; when you check them again, update
them there along with `CHECKED_ON`.

**`/`** is the public homepage (`frontend/pages/home.vue`): the features with
screenshots, and the key rows of the same comparison. It shows only on the
website, with sign-in on, to someone signed out; everyone else (the apps, a
server with sign-in off) opens on the chats. Its screenshots are resized
copies of `docs/screenshots/` in `frontend/img/home/`.

### Protocol

Signal's design, hardened against quantum attackers. The code is in
`shared/e2ee/` and `shared/chat/`, shared by the browser and the server, and
uses the audited noble libraries plus WebCrypto.

- **Key agreement:** PQXDH with X25519 and ML-KEM-1024 (FIPS 203).
- **Ratchet:** a Double Ratchet with an ML-KEM-1024 encapsulation mixed into
  every root step, so recovery after a compromise also holds against quantum
  attackers. The extra 3 KB rides on each chain's first message.
- **Encryption:** AES-256-GCM, padded to 160-byte buckets.
- **Identity:** hybrid Ed25519 + ML-DSA-87 (FIPS 204) signatures that verify
  only if both halves do. Identities sign each device's certificate, so the
  server can't add a device or swap keys. One-time prekeys are uploaded in
  signed Merkle batches. 60-digit safety numbers differ per chat.
- **First messages** use one-time keys. Invitation keys change every 28 days for
  everyone, decoys included, so a refill can't reveal a real account.
- **Signed handshake:** whoever starts a session signs it, so nobody can start
  one in their name. The trade-off, chosen on purpose: the recipient can prove a
  session was started (not what was said), unlike Signal's deniable handshake.
- **Groups:** messages are encrypted separately for every browser. The chat's
  creator signs who may join, so nobody can take someone else's place. Roles,
  removals, leaving and deleting the group are numbered entries on the chat's
  board, signed by whoever makes them. The server can't check them (it doesn't
  know who's in the chat), so every member's app applies them in order and
  refuses what the rules don't allow, along with deletes of others' messages
  and photo changes from people who aren't owner or admin.
- **New keys when someone goes:** after a removal (by whoever removed them) or
  a leave (by the owner), the group moves to a new board. Its secret comes from
  the mover's chat identity and goes only to the members still in, inside their
  end-to-end encrypted messages, and the old board is closed with a signed entry
  naming the new one. Every mailbox then gets a new send token, listed only on
  the new board, so push ring keys change too. The old token keeps working until
  everyone still in has moved (30 days at most), so nothing sent meanwhile is lost.

### Keys on new browsers

Private keys never reach the server unwrapped. A random master key wraps the
identity and history keys, and is itself wrapped by a **passkey** (WebAuthn PRF,
the default), the **account password** (the only place a first password is
created; it then unlocks new browsers at sign-in) and a **recovery key** shown
once at setup. Locally, keys and messages live in IndexedDB, sealed with a
non-extractable WebCrypto key, and logging out wipes them. The chat you had open
last is kept there too, so the app opens on it again. An account can have 10
browsers; another one retires the least recently used.

Apart from that, a browser deletes what it has only when the server says that it
was revoked or that encryption was reset, or once new keys are saved in its
place. Storage that fails to answer is an error to try again, never a reason to
start over, and only a secret that opens nothing is called wrong.

### Offline

The app is a single page that routes on its own and fetches each page's data as JSON from the same URL. On the website a service worker keeps a copy of it, and the iOS app carries its own copy, so both open without a connection: your chats show from what's saved on the device, and sending waits for the connection. Settings and sign-in need the server. The iOS app runs from its own origin, so its session travels in a header kept in the Keychain instead of cookies.

After changing the frontend, rebuild the iOS app with `pnpm mobile:sync` (the website picks it up on the next deploy).

### On the iPhone

Settings → Security offers options kept on that iPhone, which the server never
hears about: a **Face ID lock** (Touch ID or the passcode where there's no Face
ID) asked on opening and after 5 minutes away, a **saved password** released by
Face ID, Touch ID or the passcode, and a **PIN lock** (4 to 6 digits) asked at
the same times. Ten wrong PINs delete the local key; the password, a passkey or
the recovery key then brings the chats back.

The Face ID lock never signs you in. It's offered only while you stay signed in
("Keep me signed in"), and turns itself off when you log out or the app finds
itself signed out, so signing in again always takes your usual sign-in.

### Limits to know about

- **The server serves the JavaScript.** Whoever controls it could ship code that
  steals keys. The CSP in `config/shield.ts` only stops injected scripts.
- **Traffic can be watched.** Someone controlling the live server could link
  chats by IP address and timing. Don't log `/m/*` in a proxy.
- **Several browsers show.** A lookup returns one key set per browser, and a
  decoy always has one, so more than one means a real account.
- **In a group,** you get only the creator's messages until you reply.
- **Group roles are enforced by everyone's app,** not the server. A modified app
  can show its own user anything, but nobody else's app accepts a change the
  rules don't allow. Someone who leaves or is removed keeps what they already
  had, and the old board up to their departure, but not the new board, the new
  send tokens or anything after. An owner who deletes their account from a
  browser where their chats are locked leaves the group with no owner, since
  nobody else can tell the account is gone.
- **Deleting a group** empties it in every member's app as they next connect.
  Its board stays on the server, unreadable, until it expires.
- **Usernames are first come, first served.** A message to a name nobody has
  goes to whoever takes it within 30 days, so check a username with its owner.
  Saving one shows whether it's taken.
- **Resetting encryption** without a way to unlock loses your chats.
- **Unverified identities:** until safety numbers are compared, a malicious
  server could swap keys, or keep decoy keys and read first messages sent to
  people without an account.
- **Post-quantum size:** a key bundle is about 27 KB, and a session's first
  messages are about 21 KB each until the recipient replies.
- **The vault** is readable by anyone holding your account keys.
- **Disappearing messages rely on the other person's app** and clock. A
  screenshot or a modified app can keep one.
- **Deletes wait 30 days** for the other person's devices to connect, unless the
  message had a timer. Server backups keep old encrypted copies until replaced.
- **Deleting a message to someone who hasn't replied** goes out as another
  invitation, so it can notify or email them.
- **Password strength matters.** A stolen database allows offline guessing (one
  Argon2id run per guess). Passkeys and recovery keys can't be guessed.
- **The iPhone PIN** stops someone holding the phone, not someone who can break
  into its Keychain. With a saved password, the passcode gets past the PIN.
- **Forgetting the password** means signing in by email link and unlocking with
  a passkey or the recovery key. A new password set without the old one signs
  in, but can't unlock keys from before it.
- **Audit needed:** the hybrid KEM ratchet, the decoys and the anonymous
  mailboxes are custom designs. Have `shared/e2ee/`, `shared/chat/` and the
  `/m/*` gateway audited before relying on them in production.
- **Scaling:** live updates (Transmit and `/m/mailbox/watch`) work within one
  server process only.

## Email and Calendar

Beside Messages, the app has an **Email** and a **Calendar** tab: along the
bottom on phones, in the header everywhere else. Each tab reopens where you left
it. One sign-in covers all three.

**Calendar isn't end-to-end encrypted:** the server reads calendars you subscribe
to and serves the ones you share, so events can be read there. **Email** reaches
you unencrypted from other people's servers, but Chatter's server doesn't have to
see it: that's up to each mailbox (next section). Nothing about this changes for
chats.

### Private and Always on

Each mailbox is one of two things. You pick when you add it, **Private** unless
you say otherwise, and can switch in Settings → Email → Accounts.

|                             | **Private**                                                   | **Always on**                                                 |
| --------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------- |
| Who signs in to the mailbox | Each of your devices, itself                                  | The Chatter server too                                        |
| Who sorts and searches it   | Your devices                                                  | The server                                                    |
| What the server gets        | Sealed pieces with random names, to pass between your devices | Each message as it passes through, then only encrypted copies |
| Comes in and goes out       | While Chatter runs on one of your devices                     | Always                                                        |

Mailboxes from before there was a choice stay as they were until you switch them.
Ones kept "on this computer only" (Desktop app, below) go on working, and can be
made Private. With sign-in off (`AUTH_ENABLED`) there are no keys, so every
mailbox is Always on and stored as it is.

#### Private mailboxes

Your devices do what the server does for other mail, with the same code
(`shared/mail/`): they fetch from your provider, file, thread, run your rules,
search and send. Each keeps a copy, so mail opens and changes offline, and logging
out deletes it. Search keeps an index beside it.

To stay alike they share a **vault** on the server (`shared/mail/vault/`): one for
mail, beside the one for chats. Messages, files, drafts, mailboxes, labels,
folders, rules, templates and signatures go in as pieces sealed with AES-256-GCM.
Your devices make the vault's id, its token, each piece's name and the key from
your account's keys, so the names mean nothing to anyone else.

**What the server can tell:**

- **How many pieces there are, about how big, and when each came, changed, went or
  was asked for.** Sizes are rounded up, by a quarter at most. Mail coming in
  looks like a few new pieces at once, and opening a message like one being asked
  for.
- **That one of its users has a mail vault.** Nothing stored says who: vaults are
  made with a blind-signed pass and used without a session, through `/m/*`. But
  they're asked for from the same network address as the rest of your Chatter, so
  whoever runs the server could guess.
- **When you'll want to send something later:** a random ID and a time, tied to
  your account so it can wake your iPhone.
- **That your iPhone fetches mail itself,** and wants to be woken for it.
- **Pictures from elsewhere,** when you show them: it fetches them for you, so the
  sender doesn't see your device's address, but it sees theirs.
- **Which mail server you use,** when and how much, if you use another provider
  than Gmail or Microsoft 365 on the website (below).

It can't tell which mailboxes you have, who wrote or when, which pieces belong
together, what's read, or what your labels and rules are. It can't change a piece,
swap two or bring back an older one without your devices noticing. It could
withhold them.

**On the website** you also trust the server with the page itself: like any web
app, whoever runs it could change what the page does. The iPhone and desktop apps
carry their own copy.

**What works how:**

- **Fetching:** the desktop app does it while it's open. The iPhone app does it
  while it's open, and when iOS gives it a moment. The website does it while it's
  open (below). You sign in to the mailbox once on each device that should. A check
  looks in the Inbox and the open folder first, and other folders and older mail follow by themselves.
- **Sending, now or later:** the message waits in the vault. When it's time, each
  device that's running tries to claim it, the server lets one claim through, and
  that one sends it. If it loses its connection just as the mail server takes the
  message, Chatter can't know whether it went, says so, and leaves it to you:
  nothing is ever sent twice by itself. If no device is on, it goes once one is,
  and your iPhone asks you to open Chatter.
- **Vacation replies:** Gmail and Microsoft send their own, which your device sets
  up there. For any other mailbox, Yahoo's too, the server has to: once you've agreed, it gets
  the mailbox's sign-in for the dates you pick, looks at the header lines of new mail to
  see who to answer, keeps none of them, and then deletes the sign-in
  (`app/services/mail/mail_responders.ts`).
- **Rules** run on the device that brings a message in. **Rules that ask the local
  AI** run in the desktop app, with a model on that computer. Mail that comes in
  elsewhere waits for it, for up to 30 days.
- **With an Always on mailbox too,** your labels, folders, rules, templates and
  trusted senders are kept on the server, which needs them for that one. With only
  Private ones they're in the vault, and the server deletes its copies.
- **Switching** fetches the mailbox again on the other side. Drafts come along;
  labels, snoozes and flags that only Chatter knew don't.

**Space:** a vault holds about 1.5 GB of mail. It's deleted after 24 months in which
none of your devices opened it.

**If you reset your encryption** or lose every way to unlock it, nobody can open
the vault. Add the mailboxes again: their mail comes from your provider. Drafts,
labels and anything else that was only in Chatter are lost.

**On the iPhone,** the keys to the mail vault and your mailboxes' sign-ins are in
the Keychain, so it can fetch while the app is closed. The app's PIN doesn't lock
those.

The code is in `shared/mail/private/` (what the tab does), `shared/mail/device/`
(fetching and sending), `frontend/mail/lib/private_mail.ts`,
`desktop/mail_worker/`, and `mobile/engine/` with `MailEngine.swift`.

#### Always on mailboxes

What the server stores of these is encrypted, but it does the work, so it sees the
mail go by. A mail key pair (X25519 + ML-KEM-1024) is derived on each device, and
the server gets the public half, signed by your account's identity. It seals each
message and file to it with AES-256-GCM under a key of its own
(`shared/e2ee/mail.ts`, `app/services/mail/mail_seal.ts`,
`frontend/mail/lib/sealed.ts`).

**What the server sees of an Always on mailbox:**

- **Its sign-in,** encrypted with `APP_KEY`. Whoever runs the server could use
  that to read the mail at your provider.
- **Each message as it passes through,** in memory: when it arrives, while you
  write a draft and when you send one. Rules, the local AI and the vacation reply
  run then.
- **A message you ask it to work on:** your device sends that one message's key
  along when you send, reply to or forward it, save it as an .eml file, answer its
  invite, unsubscribe, or try the AI on it. The server doesn't keep the key.
- **A message waiting to go out:** its key is kept, encrypted with `APP_KEY`, until
  it's sent or called back. Then it's sealed again under a new one.
- **About each stored message:** when it came, its size, its folder, labels and
  flags, whether it's read, how many files it has, and which messages belong
  together. Message-IDs, and the addresses you've written to, are kept as keyed
  hashes: the server can check a guess, but not read them back.
- **What you type into settings:** the mailbox's address and name, rules and which
  messages they matched, templates, signatures, trusted senders, and the names of
  folders and labels.

**What's different once it's encrypted:** search and address suggestions come from
a copy on each device, and "Run now" and trying a rule happen there.

**Mail from before encryption** stays as it was until you press **Encrypt my
stored mail** in Settings → Email → Accounts. **Update the iPhone and desktop apps
first:** older ones can't open it. It can't be turned off again.

**If you reset your encryption** or lose every way to unlock it, nobody can open
the stored mail. Chatter offers to fetch it again from your mail accounts.
Drafts, labels, snoozes and mail of accounts you've removed are lost.

**Older copies:** backups made before you encrypted your mail, or before you made
a mailbox Private, still hold it as it was. Deploys keep 14 daily ones and 14 from
before deploys: delete them in `/opt/chatter/backups` once you're happy, along with
any copies elsewhere. On SQLite the old text is overwritten as it goes; MySQL may
keep it in its binary logs until they expire.

#### Signing in to Gmail and Microsoft 365

Private mailboxes there sign in with OAuth from each device, so each needs its own
registration. None of these ids is a secret. What isn't registered isn't offered.

Left unset, the website's ids and `CHATTER_APPS_MICROSOFT_CLIENT_ID` are the ones
Always on mailboxes use (`GOOGLE_MAIL_CLIENT_ID` or `GOOGLE_CLIENT_ID`,
`MICROSOFT_MAIL_CLIENT_ID` or `MICROSOFT_CLIENT_ID`): add the redirects and
platforms below to those apps. Google's iPhone and desktop clients have to be
their own, since a web client can't sign in from an app.

| Where   | Google                                                            | Microsoft (one app for all)                     | Set                                                                                                                          |
| ------- | ----------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| iPhone  | iOS client, bundle id `app.tochatter.chatter`                     | iOS / macOS platform, same bundle id            | `CHATTER_IOS_GOOGLE_CLIENT_ID`, `CHATTER_APPS_MICROSOFT_CLIENT_ID` when building                                             |
| Desktop | Desktop app client (its "secret" ships in the app, and isn't one) | Mobile and desktop platform, `http://localhost` | `CHATTER_DESKTOP_GOOGLE_CLIENT_ID`, `CHATTER_DESKTOP_GOOGLE_CLIENT_SECRET`, `CHATTER_APPS_MICROSOFT_CLIENT_ID` when building |
| Website | Web application client, redirect `APP_URL/mail-signed-in.html`    | Single-page application platform, same redirect | `GOOGLE_WEBSITE_MAIL_CLIENT_ID`, `MICROSOFT_WEBSITE_MAIL_CLIENT_ID` on the server                                            |

- **Google:** enable the Gmail API. Scopes: `https://mail.google.com/`, and
  `https://www.googleapis.com/auth/gmail.settings.basic` for vacation replies.
  While the project is in "Testing", sign-ins end after 7 days.
- **Microsoft,** delegated: `IMAP.AccessAsUser.All` and `SMTP.Send` (Exchange
  Online) for the apps; Microsoft Graph `Mail.ReadWrite` and `Mail.Send` for the
  website, and `MailboxSettings.ReadWrite` for vacation replies.

**On the website** the page talks to Gmail's and Microsoft's own web services and
keeps the sign-in in its tab, for about an hour at a time. It looks at the newest
200 or so messages of the Inbox. It doesn't notice mail that another app moved, and
deletes only as far as the provider's Trash: a phone or computer does the rest.

#### Proton Mail

Proton Mail has no IMAP of its own. Its mail only opens through Proton's own app,
**Proton Mail Bridge**, so the Chatter server runs that, and Proton Mail is **Always
on only**. Once Bridge is set up, everyone here can add a Proton account in Settings
→ Email → Accounts. They need a paid Proton Mail plan, and not one that signs in
with a security key alone.

They type their Proton password, and what Proton asks for next (a code, a second
password, its "are you human" page), in Chatter. The server hands each to Bridge
once and drops it: none is stored, logged or put on a command line. Serve Chatter
over HTTPS, or they'd cross the network in the open.

**One Bridge holds everyone's accounts** (`app/services/mail/proton_mail/`), and has no
limit on how many. Each has its own sign-in at Proton and its own password for Bridge.
Which account is whose is in the database, and a Proton account connected to one person
here can't be connected to another. Bridge does one sign-in at a time, so people take
turns: three minutes for each step, ten for Proton's check. Reading and sending mail
never waits for that.

**The first sync takes hours for a big mailbox.** Bridge gets all of it, newest first.
Chatter takes in what's there every minute, keeps the newest, and shows how far Bridge
is in Settings → Email → Accounts. Several people's first syncs share Bridge's speed. A
restart goes on where it was.

**What the server can see:** Bridge keeps the sign-in and a copy of the _whole_
mailbox, encrypted, with the key in `pass`, locked with one that comes from
`APP_KEY`. The server can open all of that, unlike the mail Chatter itself stores.
Removing the account in Chatter, or deleting the Chatter account, signs Bridge out
at Proton and deletes its copy.

**Setting it up,** on the server (Linux):

1. Run `setup-vm.sh` (again: `sudo bash /opt/chatter/current/deploy/setup-vm.sh`). It
   installs `pass` and `gnupg`, and Proton Mail Bridge's latest release, which it keeps
   up to date (below). There's nothing to set up in them: Chatter makes a store and a
   key of its own for Bridge, and unlocks them itself at each start.
2. Find Bridge's own program: `dpkg -L protonmail-bridge | grep '/bridge/bridge$'`. Not
   `protonmail-bridge`, its launcher: that starts Bridge's window.
3. In `/opt/chatter/.env`, set `EMAIL_PROTON_BRIDGE` to that path and
   `EMAIL_PROTON_FOLDER=/opt/chatter/data/proton-bridge`.
4. `sudo systemctl restart chatter`, then `sudo journalctl -u chatter -f` until it
   says "Proton Mail Bridge is running". If something's missing, it says what.

**A Bridge you started by hand** (`protonmail-bridge -c`) is a separate one, with its
own folders, keys and accounts. Chatter neither uses nor needs it, and it may run
beside Chatter's. An account in both is downloaded and stored twice, though, so take
it out there first: `delete` in its shell, then `exit`. Then add it in Chatter.

Chatter starts Bridge with the web server and stops it with it, so there's no service
of its own to run. After a crash, a restart or a deploy it comes back with everyone's
accounts, and nobody signs in again. Two Chatter processes never run two Bridges in one
folder: the second waits until the first is gone. Only the one that runs it can take
sign-ins, so run Chatter as one process, as `chatter.service` does. Bridge listens on
127.0.0.1 only, on free ports, and Chatter takes only its own certificate there. Good to
know:

- **Memory and disk:** Bridge may use up to 2 GB of memory, or half the machine's if
  that's less (but at least 800 MB), while it brings in mailboxes. That's shared, not for each account. On
  disk it needs room for all of each mailbox, however many messages Chatter keeps. On
  a disk that's nearly full, nobody can add one.
- **Without `pass` and `gnupg`** Bridge isn't started, since it would keep its accounts
  unencrypted. Signing in to Proton then says that Bridge isn't running, and the rest
  of Chatter goes on.
- **Updates:** Bridge's own updater is off. Instead, every night at about 4:30,
  `chatter-bridge-update.timer` runs `deploy/update-bridge.sh` as root (installed as
  `/usr/local/sbin/chatter-update-bridge`). It takes the newest release from Proton's
  GitHub, installs it only if Proton signed it with Bridge's key (whose fingerprint is
  in the script), and then restarts Chatter. With the newest one there already it does
  nothing. To update now: `sudo chatter-update-bridge`. To see what it did:
  `journalctl -u chatter-bridge-update`. Proton turns old versions away after a while;
  that's in the log.
- **Restarts:** while Bridge restarts, everyone's Proton mail waits for a few seconds.
- **Backups** of the database don't hold Bridge's folder. If it's lost, or `APP_KEY`
  changes (then delete the folder), people sign in to Proton again.
- **Proton's terms** limit who may be given an account's sign-in, and Proton can
  restrict accounts it thinks break them. Read them before you offer this to others.

#### Other providers on the website

A browser can't open a connection to a mail server. For Yahoo, iCloud and any
other provider with IMAP and SMTP, the server opens it and passes bytes along
(`app/controllers/mail/tunnel_controller.ts`). They're encrypted from the page to
the mail server by [libcurl.js](https://github.com/ading2210/libcurl.js) (libcurl
and Mbed TLS as WebAssembly), which checks the mail server's certificate in the
browser and turns away one that's forged, expired or for another name.

- **The server learns** which mail server you use, when, and how much goes back and
  forth. Not the password, the mailbox's user name or any mail.
- **The password stays in that browser,** encrypted with a key from your message
  keys, until you sign out.
- **Limits:** someone signed in, ports 993, 465 and 587, and public addresses (or
  as `EMAIL_PRIVATE_SERVERS` says). 8 connections at a time each, for up to 30
  minutes.
- **The library is loaded only when it's used,** in a worker of its own. It has its
  own list of certificate authorities, so update it now and then. It doesn't ask
  whether a certificate was revoked.

**Turning it off:** set `EMAIL_WEBSITE_TUNNEL=false` and restart. The website
stops offering it and forgets the passwords. The mailboxes, their mail and your
other devices go on as before.

**Taking it out:** nothing that's stored depends on it, so there's nothing to
migrate. Revert the newest commit called "Reach other providers from the website
through libcurl.js", or by hand:

1. Delete `shared/mail/tunnel/`, `frontend/mail/lib/tunnel/`,
   `app/controllers/mail/tunnel_controller.ts`,
   `tests/functional/email/website_tunnel.spec.ts`, `tests/tls_library.ts` and
   `tests/certificates.ts`, and run `pnpm remove -w libcurl.js`.
2. Remove what `grep -rniE "tunnel|libcurl"` and the type checker still find: the
   routes and their limit, the setting, one header in `config/static.ts`, and
   `others` in `frontend/mail/lib/website_mail.ts`. Leave the line there that
   clears `chatter:website-mail-passwords`.

**Its license** is LGPL-3.0-or-later. Chatter serves it unchanged, in files of its
own that whoever runs the server can replace, with its notice and license
(`frontend/mail/lib/tunnel/NOTICE.txt`, linked where a mailbox is added). Chatter's
own code stays under the MIT License. Keep it that way if you change how it's
built.

#### Everything else in the tab

**Email** works with the accounts you add in Settings → Email, over IMAP and
SMTP: folders, labels, conversations, search, formatting, attachments, rules,
templates, snooze, send later, undo send, vacation replies and calendar invites.
Mail always goes out through your own account's server. HTML mail is cleaned,
drawn in a sandboxed frame that can't run scripts, and shows pictures from
elsewhere only when you ask. The apps search a copy kept on the device, which
logging out deletes. Rules can ask a small AI model that runs on this server, or
in the desktop app for Private mailboxes; nothing is sent to anyone else.

**Yahoo Mail** connects with an app password, which you make at Yahoo (Account
security → Create app password): Chatter has the servers, and checks it before
adding the account. For Always on mailboxes, Yahoo's own sign-in page would do
too, but Yahoo gives mail access only to apps it has approved, on request. A
server with such an app sets `YAHOO_MAIL_CLIENT_ID` and `YAHOO_MAIL_CLIENT_SECRET` (see
`.env.example`), and people then sign in with Yahoo as they do with Gmail. Either
way everything after that is the same as for any other account. A Private mailbox
always takes an app password, typed once on each device (the same one works), and
only the device gets it. Yahoo keeps no flag colors, so those stay in Chatter.

**Each mailbox has two switches** in Settings → Email → Accounts, both on to
begin with and the same on all your devices:

- **Show in the Inbox:** off keeps its mail out of the unified Inbox, and so out
  of the Inbox's search, "Mark all as read" and unread count, the Email tab's
  badge, the iPhone app's icon and what the iPhone fetches while closed. It's still synced, and opens
  under Mailboxes in the sidebar with a count of its own. Archive, Sent, Junk,
  labels and the other folders still hold every mailbox's mail. Removing such an
  account moves what's in its Inbox to Archive.
- **Notify me about its new mail:** for the website and the desktop app, on
  devices with "New mail alerts" on, while Chatter is open. The two don't depend
  on each other: a mailbox left out of the Inbox can still notify. The iPhone
  shows no notifications for mail.

**On the iPhone, new mail is there when the app opens.** For Always on mailboxes,
the server checks the accounts of people who use the app every 5 minutes
(`EMAIL_CHECK_MINUTES`). When something new reaches the unified Inbox, it wakes
the phone with a silent notification that says nothing about it, at most every
20 minutes (Apple asks for no more than two or three an hour). The phone then
fetches the Inbox's first page and its 30 newest messages whole, though not big ones or
attachments. It also fetches when you leave the app, and whenever iOS gives it a
moment (Background App Refresh). Private mailboxes it fetches from the provider
itself at those moments. The server can't know of new mail there, so it wakes the
phone for a look every so often, whether there's any or not.

- **iOS decides.** It delays or skips these in Low Power Mode, with Background
  App Refresh off, or for an app that's rarely opened. After you swipe the app
  away in the app switcher, nothing is fetched until you open it again. Whatever
  is missing loads as the app opens, as before.
- **It needs** "Keep me signed in", and for the silent notifications,
  notifications allowed and the server's `APNS_*` settings.
- **The mail is kept in a file** the phone can't read while it's locked, left out
  of backups and deleted on signing out. The phone fetches it with a key of its
  own that only reads this mail, and that ends 90 days after the app was last
  opened, or when other sessions are signed out.

**Calendar** has year, month, week, 3-day, day and agenda views, repeating
events, quick add ("Lunch with Sam Friday noon"), .ics import and export, and
subscriptions to other calendars' links. It keeps a copy on the device, so it
opens and takes changes offline. Alarms ring on whichever tab is open; the
iPhone app rings them when it's closed too, as real alarms on iOS 26 and later.
A calendar you share waits in the other person's Calendar tab until they accept
it, and nothing tells you whether an address has an account.

With sign-in on, mail servers and calendar links must be on public addresses, so
the server can't be used to reach machines on its own network (see
`EMAIL_PRIVATE_SERVERS` and `CALENDAR_PRIVATE_LINKS` in `.env.example`).

The code for each is in folders of its own: `mail/` and `calendar/` under
`frontend/`, `shared/` and each folder of `app/`. `shared/areas.ts` and
`frontend/lib/areas.ts` list the tabs.

## Desktop app

`desktop/` is an [Electron](https://www.electronjs.org/) app for macOS, Windows
and Linux. Like the iPhone app, it carries its own copy of the frontend, opens
offline and talks to the server at `CHATTER_CAPACITOR_URL`.

```sh
pnpm desktop:start   # build and open it
pnpm desktop:engine  # build its mail engine (once, and after server changes; desktop:dist does it)
pnpm desktop:dist    # installers: .dmg (on a Mac), .exe (on Windows), AppImage and .deb (on Linux)
pnpm test:desktop    # its own tests
```

It fetches and sends Private mailboxes itself (`desktop/mail_worker/`), and keeps
their sign-ins with the system's keychain.

It can also run the Chatter server itself as its mail engine
(`desktop/src/engine.ts`), on 127.0.0.1 with a token that changes each launch, in
a mail-only mode (`config/local_mail.ts`). It does that for two things:

- **The local AI,** for rules on Private mailboxes. A model is downloaded only when
  you pick one in Settings → Email → Local AI.
- **Mailboxes kept "on this computer only",** from before there were Private ones.
  New ones can't be added this way. Their mail and passwords stay in the app's data
  folder, and the Chatter server never hears of them. Settings such as labels and
  rules stay on the server and are copied to the engine.

Its pages run sandboxed and can ask the app for only a few things
(`desktop/src/preload.ts`). The session is kept with the system's keychain. Mail
messages can open in windows of their own, and ⌘1, ⌘2 and ⌘3 (Ctrl elsewhere)
switch tabs. Social sign-in opens your browser and comes back by itself. A
sign-in link sent by email signs in the browser that opens it and then the app;
if you open it on another device, paste it into the app instead. Passkeys work only on the
website and in the iPhone app, so unlock chats here with your password or
recovery key.

### Releasing the desktop app

GitHub builds the installers (`.github/workflows/desktop.yml`): one for Macs with
Apple silicon, one for Macs with an Intel processor, and one for Windows.

1. On GitHub, open **Actions → Desktop app → Run workflow** and type a version, such
   as `0.2.0`. It builds `main`.
2. Each app is installed and opened on GitHub's machines. If all three work, a
   draft appears under **Releases**.
3. Try the installers from the draft, then press **Publish release**. That makes the
   `v0.2.0` tag. The repository is public, so then anyone can download them.

The app doesn't update itself: people install the new version over the old one. An
installed app asks GitHub for the list of releases when it opens and every 6 hours
(`desktop/src/updates.ts`). A banner at the top then says when one has a higher
version and an installer for that computer, pre-releases included, and links to its
page. Closing the banner hides it until the version after that. A pull request that
changes `desktop/` gets the same builds, unsigned, as files on its run.

**Secrets** go in the repository's **Settings → Secrets and variables → Actions**.
Each group works without the others. With only part of a group for signing, the build
stops and says what's missing.

| Group                   | Secret                                 | What it is                                                                            |
| ----------------------- | -------------------------------------- | ------------------------------------------------------------------------------------- |
| Mac signing             | `MAC_CERTIFICATE`                      | "Developer ID Application" certificate with its key, .p12 in base64                   |
|                         | `MAC_CERTIFICATE_PASSWORD`             | The password you gave the .p12                                                        |
|                         | `APPLE_API_KEY`                        | The text of an App Store Connect team key's .p8 file                                  |
|                         | `APPLE_API_KEY_ID`                     | That key's ID                                                                         |
|                         | `APPLE_API_ISSUER_ID`                  | The Issuer ID above the list of keys                                                  |
| Windows signing         | `AZURE_TENANT_ID`                      | Directory (tenant) ID of an app registration in Microsoft Entra                       |
|                         | `AZURE_CLIENT_ID`                      | Its Application (client) ID                                                           |
|                         | `AZURE_CLIENT_SECRET`                  | The value of a client secret of it                                                    |
|                         | `AZURE_SIGNING_ENDPOINT`               | The Artifact Signing account's URI, for its region                                    |
|                         | `AZURE_SIGNING_ACCOUNT`                | The Artifact Signing account's name                                                   |
|                         | `AZURE_SIGNING_PROFILE`                | The certificate profile's name                                                        |
| Gmail and Microsoft 365 | `CHATTER_DESKTOP_GOOGLE_CLIENT_ID`     | As in [Signing in to Gmail and Microsoft 365](#signing-in-to-gmail-and-microsoft-365) |
| (Private mailboxes)     | `CHATTER_DESKTOP_GOOGLE_CLIENT_SECRET` | The same                                                                              |
|                         | `CHATTER_APPS_MICROSOFT_CLIENT_ID`     | The same                                                                              |

- **Without Mac signing,** macOS refuses to open the app until people press **Open
  Anyway** in System Settings → Privacy & Security.
- **Without Windows signing,** Windows says it "protected your PC", and people press
  **More info → Run anyway**. It can say so for a new signed app too, until enough
  people have installed it.
- **Without the Gmail and Microsoft 365 ids,** the app can't sign in to those
  mailboxes itself.

`pnpm desktop:dist` signs too, with the same names in the environment. An Azure
client secret lasts two years at most: make a new one before it ends.

## Deploying

`pnpm deploy:vm` ships the working folder to an Ubuntu VM over SSH. It scans for
security holes ([below](#security-scan)), tests, builds, uploads, backs up the
database, migrates and restarts, and restores the previous version and data if
anything fails. `--skip-tests` skips the tests, `--skip-security` the scan.

One-time setup:

1. Copy `deploy/` to the VM and run `sudo ./setup-vm.sh`. It installs Node and
   the service, and creates the `chatter` user with your SSH keys.
2. Set the `DEPLOY_SSH_*` values in your local `.env`.
3. On the VM, create `/opt/chatter/.env` from `.env.example` (without
   `DEPLOY_SSH_*`) with `NODE_ENV=production`, `AUTH_ENABLED=true`,
   `LIMITER_STORE=database`, your public `APP_URL` and a new `APP_KEY`
   (`node ace generate:key --show`). Then run
   `sudo chown chatter: /opt/chatter/.env && sudo chmod 600 /opt/chatter/.env`.
4. For MySQL 8 (with `mysql` and `mysqldump` on the VM), create the database
   below and set `DB_CONNECTION=mysql`, `DB_HOST`, `DB_PORT`, `DB_USER`,
   `DB_PASSWORD` and `DB_DATABASE`. Deploys create the tables.

   ```sql
   CREATE DATABASE chatter;
   CREATE USER 'chatter'@'localhost' IDENTIFIED BY '...';
   GRANT ALL ON chatter.* TO 'chatter'@'localhost';
   ```

Use `HOST=127.0.0.1` behind a reverse proxy on the VM. For a proxy on another
machine, use `HOST=0.0.0.0`, set `TRUST_PROXY` to its address and let only the
proxy reach the port. The proxy must not buffer `/__transmit/events`.

On the VM, run `release.sh` as the `chatter` user:

| Task                                    | Command                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------- |
| Logs                                    | `sudo journalctl -u chatter -f`                                              |
| Apply `.env` changes                    | `sudo systemctl restart chatter`                                             |
| Previous version (code only)            | `/opt/chatter/current/deploy/release.sh rollback`                            |
| Restore a backup (loses newer messages) | `/opt/chatter/current/deploy/release.sh restore /opt/chatter/backups/<file>` |

Backups run daily and before each deploy, keeping 14 of each. Copy them and
`APP_KEY` somewhere off the VM.

### Security scan

`pnpm security` runs before each deploy, and by itself whenever you like:

1. [Opengrep](https://github.com/opengrep/opengrep) reads the code, following
   what a client sends from file to file. The rules are ours: `security/rules/`.
2. [ZAP](https://www.zaproxy.org) attacks a running copy: a production build on
   127.0.0.1 with an empty database, and none of your `.env`. Never the live server.
3. If either finds something new, Claude Code fixes it, `pnpm typecheck`, `lint` and
   `test` run, and both scan again, up to 3 times. The fix is committed on its own.
   If it isn't clean by then, or a scanner fails, the deploy stops and the fix is undone.

One-time setup: Java 17 or newer (on a Mac, `brew install --cask temurin`), Claude Code
signed in (`claude`), then `pnpm security:install`. That downloads both scanners at fixed
versions, checked against their checksums, into `~/.cache/chatter-security`.

| Command                                  | What it does                             |
| ---------------------------------------- | ---------------------------------------- |
| `pnpm security`                          | Scan, fix, test, scan again              |
| `pnpm security --code-only`              | Only Opengrep, in seconds                |
| `pnpm security --no-fix`                 | Only report                              |
| `pnpm security --accept "why it's fine"` | Accept what's found now as a false alarm |

- **Commit first.** With uncommitted changes it only reports, so yours and Claude's
  never mix.
- **What Claude Code may do:** edit `app/`, `frontend/`, `proton/` and `shared/` in a separate
  checkout, and add tests. It has no shell, no web and no `.env`. A fix is refused if it
  touches encryption (`shared/e2ee`, `shared/chat`), the rules or an existing test, silences
  a check, or changes more than 400 lines. Each round stops at 40 turns or about $5 of usage.
- **Nobody reviews the fixes.** A fix can pass every test and still change something they
  don't cover, so look at its commit after the deploy. To review first, use `--no-fix`.
- **What it can't see:** the encryption's soundness, pages in a browser, and the steps of
  signing in. The copy is empty and has rate limits, so ZAP reaches only part of the server.
- **Reports** are in `tmp/security/`. `opengrep.sarif` opens in an editor's SARIF viewer. In
  `zap.html`, `/planted-bug` is ours: a scan that misses it doesn't count.

## Testing

```sh
pnpm test                # unit and functional tests
pnpm test:all            # unit, functional and browser tests (deploys run this)
pnpm test:browser        # browser tests only
pnpm test:desktop        # the desktop app's own tests
```

`pnpm test` and `pnpm test:browser` split the files over several processes, up to
8 (4 with a browser) depending on the CPU cores (`TEST_PROCESSES` changes that),
each with its own database. A process that fails shows all its output. With
arguments (`pnpm test --files users`) it's one process instead, showing every test.

Nothing can hang; what takes too long fails and says what it was:

| What                                    | Limit                                    | Set in                     |
| --------------------------------------- | ---------------------------------------- | -------------------------- |
| A test                                  | unit 10 s, functional 20 s, browser 90 s | `adonisrc.ts`              |
| A setup, teardown or cleanup            | 10 s                                     | `tests/time_limits.ts`     |
| A step in a browser (opening, clicking) | 15 s                                     | `tests/time_limits.ts`     |
| Loading the tests                       | 60 s                                     | `tests/time_limits.ts`     |
| Exiting once they're done               | 10 s                                     | `tests/time_limits.ts`     |
| A whole process                         | 5 min, browser 15 min                    | `tests/time_limits.ts`     |
| A desktop test, and all of them         | 10 s, 30 s                               | `desktop/scripts/test.mjs` |

A test that needs longer says so with `.timeout()`. An endless loop, which no
timer in its own process can stop, is ended from a thread beside it.

Functional tests sign with Node's own crypto, which is several times faster than
the JavaScript the app needs in browsers (`tests/native_crypto.ts`). Unit and
browser tests use the app's own.

Browser tests need `npx playwright install chromium` once, or Google Chrome with
`PLAYWRIGHT_CHANNEL=chrome`. Tests never contact real services: `.env.test`
blanks out SMTP and OAuth settings, email goes to a local SMTP server
(`tests/smtp.ts`), the OAuth token and profile endpoints are answered locally
(`tests/oauth.ts`), Proton Mail Bridge is a stand-in (`tests/fake_bridge.mjs`), and
the 2FA QR code is decoded from a screenshot.

**Live tests** in `tests/functional/live.spec.ts` run only when their keys are
set in `.env.test`:

| Test                       | Keys                                                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Magic-link email over SMTP | `LIVE_SMTP_HOST`, `LIVE_SMTP_PORT`, `LIVE_SMTP_USERNAME`, `LIVE_SMTP_PASSWORD`, `LIVE_MAIL_FROM`, `LIVE_MAIL_TO` |
| Google OAuth app           | `LIVE_GOOGLE_CLIENT_ID`                                                                                          |
| Microsoft OAuth app        | `LIVE_MICROSOFT_CLIENT_ID`, `LIVE_MICROSOFT_TENANT` (default `common`)                                           |
| Facebook OAuth app         | `LIVE_FACEBOOK_CLIENT_ID`                                                                                        |

Each OAuth app must allow `${LIVE_APP_URL}/auth/<provider>/callback`
(`LIVE_APP_URL` defaults to `APP_URL`). The OAuth tests stop at the provider's
login page, since reaching it proves the app is set up correctly.

## License

The MIT License

Copyright © 2026 Christopher M. Pratt

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

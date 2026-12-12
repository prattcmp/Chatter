# Chatter

## Disclaimer
This project was started for educational purposes and is [licensed under the MIT License](#License). You are welcome to contribute to it, fork it, or report on security issues to [security@tochatter.app](mailto:security@tochatter.app). I make no guarantees or warranties about the security, quality, performance, or safety of the code or application.

Security researchers should test following recognized ethical hacking practices and guidelines, such as:
- [OWASP Web Security Testing Guide](https://owasp.org/www-project-web-security-testing-guide/)
- [Penetration Testing Execution Standard (PTES)](http://www.pentest-standard.org/)
- [NIST SP 800-115](https://csrc.nist.gov/pubs/sp/800/115/final)

## Live Demo

Live Demo: [https://tochatter.app](https://tochatter.app)

__*While I try to ensure that it is safe and secure, I make no guarantees or warranties about the security, quality, performance, or safety of this application. Use at your own risk.*__

## Getting started

You don't need anything installed except Git. The setup script installs Node
and pnpm if they're missing, and asks before it does. Then it creates `.env`
with a fresh `APP_KEY` and sets up a local SQLite database. Run it again
whenever you like: it never overwrites your settings.

### Windows

In PowerShell or Command Prompt:

```powershell
winget install --id Git.Git --exact     # skip if you already have Git
git clone https://github.com/prattcmp/Chatter.git
cd Chatter
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
```

If the script installed Node, **open a new terminal** in the `Chatter` folder
so it picks up Node. Then run:

```powershell
pnpm dev
```

The script installs [fnm](https://github.com/Schniz/fnm) (a Node version
manager) with `winget`, then Node 26 and pnpm. `-ExecutionPolicy Bypass`
applies to that one run and doesn't change your system's settings.

### macOS and Linux

In Terminal:

```sh
git clone https://github.com/prattcmp/Chatter.git
cd Chatter
./scripts/setup.sh
pnpm dev
```

The script installs [fnm](https://github.com/Schniz/fnm) (with Homebrew on
macOS if you have it), Node 26 and pnpm. fnm adds a few lines to your shell's
startup file (`~/.zshrc` or `~/.bashrc`) so new terminals find Node. If
`pnpm dev` says a command isn't found, open a new terminal and try again.

macOS asks to install Git the first time you run `git`. On Linux, install it
with your package manager, for example `sudo apt install git`. On a minimal
Linux system, the fnm installer also needs `curl` and `unzip`.

### Then

Open [http://localhost:3333](http://localhost:3333). Sign-in is off by
default, so Chatter runs as a single local account and only asks for a name.
To try real accounts, set `AUTH_ENABLED=true` in `.env` and restart
`pnpm dev`. Magic links print in the terminal instead of being emailed until
you configure SMTP (see [Authentication](#authentication)).

Every other setting, such as email, social sign-in, texted codes and the
iPhone app, is optional and explained in `.env.example`.

### Setting it up yourself

If you already use Node 24 or newer, or would rather not run the scripts:

1. Install [Node.js](https://nodejs.org) 24 or newer (`.nvmrc` has the version
   we use) and [pnpm](https://pnpm.io/installation).
2. `pnpm install`
3. `pnpm run bootstrap` creates `.env` and `APP_KEY` and runs the migrations.
   It's `scripts/setup.mjs` and works the same on every OS.
4. `pnpm dev`

### If something goes wrong

- **`node` or `pnpm` isn't found** right after setup: open a new terminal.
  Installers change `PATH` only for terminals opened afterwards.
- **Windows still runs an old Node:** an older Node from nodejs.org's installer
  takes priority over fnm's. Uninstall it under Settings → Apps.
- **`winget` isn't recognized:** install "App Installer" from the Microsoft
  Store, or install [Node.js](https://nodejs.org) yourself and follow
  [Setting it up yourself](#setting-it-up-yourself).
- **Port 3333 is in use:** change `PORT` in `.env`.
- **Start over with an empty database:** stop `pnpm dev`, delete
  `tmp/db.sqlite3*`, and run `pnpm run bootstrap`.

## Authentication

Auth is off by default. Set `AUTH_ENABLED=true` in `.env` to require sign-in.

- **Disabled:** the app runs as a single default account. The first visit asks
  for a name; after that everyone goes straight to the app.
- **Enabled:** people sign in with an email (magic link, optional password) or
  Google, Microsoft or Facebook, with optional authenticator-app 2FA.

The two modes never share data: the default account is only usable while auth
is disabled, and real accounts only while it's enabled.

See `.env.example` for every setting (SMTP, OAuth apps, rate limiting).

### Before you deploy

- **Auth disabled means no login at all.** Anyone who can reach the app _is_
  the user. Only run with `AUTH_ENABLED=false` locally or on a private network.
- **Keep `APP_KEY` stable and backed up.** It encrypts each user's 2FA secret.
  Changing or losing it breaks two-factor sign-in for every user who has it on.
  Back it up alongside the database.
- **Clean up expired sign-in links** now and then. Used links are deleted right
  away and expired ones on each send, but a daily cron of
  `node ace auth:prune-tokens` keeps the table tidy.
- **Add your own Terms and Privacy Policy.** None ship with Chatter: whoever
  runs it writes their own. Save them as HTML at
  `frontend/pages/legal/terms_and_conditions.html` and `privacy_policy.html`
  (gitignored; the paths are in `config/chatter.ts`). `/terms` and `/privacy`
  send the files as-is, with inline styles allowed and scripts blocked, and
  sign-in and Settings link to them once they exist. Until then those URLs
  return 404 and no links show. `pnpm deploy:vm` copies the folder into the
  build.

### How sign-in protects accounts

- **Magic links need a click.** Opening a link shows a "Continue" page and
  only that button signs in. Email security scanners open links but don't
  press buttons, so they can't use them up, and another site can't sign
  someone in.
- **Social logins that don't verify emails** (Facebook, Microsoft) can't
  create or link an account until the email's owner confirms it with a link.
- **Security changes ask you to confirm it's you** (password, authenticator
  code or an emailed link) unless you signed in within the last 10 minutes.
  Changing the password or 2FA signs out your other sessions.
- **Sign-in never reveals whether an account exists**, and link requests are
  rate-limited per email and per IP.
- **Passwords never leave the browser.** The browser stretches the password
  with Argon2id (64 MiB, 3 passes, salted with the email) into a login key
  pair (Ed25519 + ML-DSA-87) and a separate key-unlock value. The server
  stores only the public key. Every password check (sign-in, "confirm it's
  you", changing it) signs a fresh one-time challenge for that purpose, so a
  captured or logged request can't be replayed, even with a quantum computer.
  Challenges are spent in the database, whatever the session store.

## Chat and end-to-end encryption

Signing in opens `/chats`: a list of chats on the left (it can be hidden) and the open chat on the right. Add people by email or phone number in the "To:" bar at the top. Changing that list opens the existing chat with exactly those people, or starts a new one. Nothing is created or sent until the first message.

Everyone has an account name, and can use a different name in any chat (the person icon in the chat's header). A new chat under another name is always separate, so the same person can be in two of your chats without you knowing.

### Disappearing and deleted messages

You choose how long the messages you send last, from 1 minute to 1 year: for all chats (Settings → Messages), one chat (the timer in its header) or one message (the timer next to the message box). The most specific choice wins. The time counts from sending, for every copy, read or not. It can't be changed afterwards, and nobody can set it for someone else's messages.

Deleting your own message deletes it for everyone. Deleting someone else's deletes it on your devices only, and they aren't told.

The browsers do all of this. The time travels inside the encrypted message, the settings are in the vault, and a delete looks like any other message to the server. An erased message leaves an empty entry in the vault (who wrote, when, and under which name), which keeps names working and stops a late copy from bringing it back.

### What the server never learns

- **Message content and names.** Both are encrypted in the browser. Every message carries its sender's current name for that chat.
- **Who is in which chat.** Each browser has a random **mailbox** per chat. The server knows only that whoever holds a mailbox's send token may write to it. No mailbox, board or vault is tied to an account, unless its owner turns on notifications for that chat (see below).
- **Your chat list, contacts and history.** They're in an encrypted **vault**, under an id derived from your keys.
- **Who invited whom.** Accounts only matter for being found: the server learns that _someone_ invited an address. Invite emails say "Someone", at most one per address per hour.

**Notifications are a choice per chat.** The iOS app asks when a chat starts. Turning them on links that mailbox to the phone's push registration, so the server knows whose chat it is, and who talks to whom if both sides do it. Turning them off or signing out removes the link. Every message carries a `ring` token: on a new text to someone else it's computed from a key only chat members have, and on everything else it's random. It's different every time, so the server can't tell a message from a copy or a name change. It gets a mailbox's key only while its owner has notifications on. The first message from someone new always notifies, because invitations go to an account anyway.

Requests about chats go to `/m/*`, handled by `AnonymousGatewayMiddleware` before sessions and logging, and refused if they carry a cookie. Abuse is limited with blind-signed, single-use **passes** (RFC 9474): the server can check one, but not tell whose it was. The open chat's id is after the `#` in the URL, which browsers don't send.

Other people don't learn these either:

- **Whether an address has an account.** Looking one up returns real keys or a lasting **decoy**, and you only join a chat once you reply.
- **That two names are the same person.** Each person has a separate identity, mailboxes and safety number in every chat.
- **Addresses they didn't type.** Others in a group show as "Invited participant" until they write.

### Protocol

The design follows Signal, hardened against quantum attackers:

- **Key agreement:** PQXDH with X25519 and ML-KEM-1024 (FIPS 203).
- **Ratchet:** a Double Ratchet with an extra ML-KEM-1024 encapsulation mixed into every root step, so recovery after a key compromise also holds against quantum attackers. The ML-KEM key and ciphertext (about 3 KB) travel only on the first message of each chain; a later message that arrives before its chain's first message waits in the mailbox and is retried.
- **Encryption:** AES-256-GCM, with messages padded to 160-byte buckets.
- **Identity:** every signature is hybrid, Ed25519 **and** ML-DSA-87 (FIPS 204), and only verifies if both halves do. Identities sign each device's certificate (which covers its signed and last-resort prekeys), so the server can't add a device or swap keys. One-time prekeys are uploaded in Merkle batches, so one signature covers a whole batch and each key carries a short proof. People can compare 60-digit safety numbers, which include the ML-DSA key and are different in every chat.
- **First messages:** a session between two mailboxes starts with one-time keys, deleted after use. Invitations use keys that change every 28 days and are deleted about a month later. Everyone's change at the same time, decoys' too, because a one-time supply that gets refilled would show that an address is in use.
- **Signed handshake:** whoever starts a session signs the handshake with their hybrid identity key, so nobody can start a session in their name, even with a quantum computer. The trade-off, chosen on purpose: the recipient can prove that the sender's device started a session with them (not what was said). Signal's unsigned handshake keeps that deniable.
- **Groups:** messages are encrypted separately for every browser (participants are fixed per chat). Members list their mailboxes on an encrypted board; whoever started the chat signs who may join, so nobody can take someone else's place.

The protocol code is in `shared/e2ee/` (keys and sessions) and `shared/chat/` (chats). It's shared by the browser and the server, which uses it to verify signatures and build decoys. It uses the audited noble libraries plus WebCrypto.

### Keys on new browsers

Private keys never reach the server unwrapped. A random account master key wraps the identity and history keys, and is itself wrapped by:

- **A passkey,** via the WebAuthn PRF extension. This is the default: nothing to remember.
- **A password,** the alternative to a passkey. It is the account password: people who don't have one yet create it here, the only place a first password is made, and from then on it also signs them in. The browser derives the unlock value from it (see "Passwords never leave the browser"). Signing in with the password unlocks a new browser with no second prompt. Changing the password re-wraps the key; if that can't be done, the old wrap is deleted. Creating a password needs a recent "confirm it's you", like any security change.
- **A recovery key,** shown once at setup. Always created.

Locally, keys and decrypted messages live in IndexedDB, sealed with a non-extractable WebCrypto key. Logging out revokes the browser's device and wipes them.

An account can have 10 browsers. When another one unlocks, the one used least recently is retired and has to unlock again.

### On the iPhone

The iOS app has two options in Settings → Security. Both use the Keychain on that iPhone only, and the server never hears about them. Logging out removes them.

- **Saved password.** Face ID, Touch ID or the passcode releases it, for signing in and for unlocking messages.
- **PIN lock,** 4 to 6 digits. The key that seals the local data moves to the Keychain, encrypted with the PIN. The app asks when it opens and after 5 minutes away. Ten wrong tries delete that key; the password, a passkey or the recovery key then brings the chats back. The PIN never signs you in or unlocks another device.

### Limits to know about

- **The server serves the JavaScript,** like any web app. Someone who controls the server could ship code that steals keys. The strict CSP in `config/shield.ts` guards against injected scripts, not against the server itself.
- **Traffic can still be watched.** The database doesn't link chats to accounts, but someone controlling the live server could guess from IP addresses and timing. Don't log `/m/*` in a proxy. Hiding this too would need a relay run by someone else.
- **Several browsers show.** Looking up an address returns one set of keys per browser, and a decoy always has one. More than one means a real account.
- **Before you reply in a group,** you only get messages from whoever started it. The rest arrive once you do.
- **Resetting encryption** without a way to unlock it loses your chats. People have to invite you again.
- **Unverified identities:** until two people compare safety numbers, a malicious server could swap keys. With decoys, it could also keep the decoy keys and read first messages sent to people without an account.
- **Size of post-quantum signatures:** a key bundle with one-time prekeys is about 27 KB, and a session's first messages (until the recipient replies) are about 21 KB each, because they carry the sender's ML-DSA identity and handshake signature.
- **The vault:** anyone holding your account keys can read all of it, as with Signal's backups.
- **Disappearing messages rely on the other person's app.** A screenshot or a modified app can keep one. A device that's off or locked erases its copy the next time Chatter opens there, and never shows it after its time. Timers use each device's clock.
- **Deletes wait 30 days.** If none of someone's devices connect in that time, they keep the message, unless it had a timer. Backups of the server keep the old encrypted copies until they're replaced.
- **Deleting a message to someone who hasn't replied yet** goes out as another invitation, so it can notify or email them. Marking it as a delete would tell the server.
- **Password strength matters.** A stolen database lets an attacker guess passwords offline against the stored login key (each guess costs one Argon2id run), and a correct guess also unlocks that user's keys. Passkeys and recovery keys are not guessable.
- **The iPhone PIN** stops someone holding the phone, not someone who can break into its Keychain: a PIN that short can then be guessed. If the password is saved too, the iPhone's passcode gets past the PIN.
- **Forgetting the password** means signing in by email link and unlocking with a passkey or the recovery key; the old password's wrap can't be recovered.
- **Audit needed:** the hybrid KEM ratchet, the decoys and the anonymous mailboxes are custom designs. Have `shared/e2ee/`, `shared/chat/` and the `/m/*` gateway audited before relying on it in production.
- **Scaling:** live updates (Transmit and `/m/mailbox/watch`) work within one server process. Both need a shared transport before running more than one.

## Deploying

`pnpm deploy:vm` ships the working folder to an Ubuntu VM over SSH. It runs the
checks, builds, uploads, backs up the database, migrates and restarts. If that
fails, the previous version and its data come back. Add `--skip-tests` to skip
the test suite.

### One-time setup

1. Copy `deploy/` to the VM and run `sudo ./setup-vm.sh` there. It installs Node
   and the service, and creates the `chatter` user with your SSH keys.
2. Set the `DEPLOY_SSH_*` values in `.env` on your computer.
3. Create `/opt/chatter/.env` on the VM from `.env.example`, without the
   `DEPLOY_SSH_*` values. Use `NODE_ENV=production`, `AUTH_ENABLED=true`,
   `LIMITER_STORE=database`, your public `APP_URL` and a new `APP_KEY`
   (`node ace generate:key --show`). Then run
   `sudo chown chatter: /opt/chatter/.env && sudo chmod 600 /opt/chatter/.env`.

4. For MySQL 8 (with `mysql` and `mysqldump` on the VM), create an empty database
   and its user, and set `DB_CONNECTION=mysql`, `DB_HOST`, `DB_PORT`, `DB_USER`,
   `DB_PASSWORD` and `DB_DATABASE` in that `.env`. Deploys create the tables.

   ```sql
   CREATE DATABASE chatter;
   CREATE USER 'chatter'@'localhost' IDENTIFIED BY '...';
   GRANT ALL ON chatter.* TO 'chatter'@'localhost';
   ```

`HOST=127.0.0.1` suits a reverse proxy on the VM itself. For a proxy on another
machine, use `HOST=0.0.0.0`, set `TRUST_PROXY` to its address, and let only the
proxy reach the port. The proxy must not buffer `/__transmit/events`.

### On the VM

Run `release.sh` as the `chatter` user.

| Task                                    | Command                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------- |
| Logs                                    | `sudo journalctl -u chatter -f`                                              |
| Apply `.env` changes                    | `sudo systemctl restart chatter`                                             |
| Previous version (code only)            | `/opt/chatter/current/deploy/release.sh rollback`                            |
| Restore a backup (loses newer messages) | `/opt/chatter/current/deploy/release.sh restore /opt/chatter/backups/<file>` |

Backups are made daily and before each deploy, keeping 14 of each. Copy them and
`APP_KEY` somewhere off the VM.

## Testing

```sh
pnpm test                # unit, functional and browser tests
pnpm test:browser        # browser tests only
```

Browser tests use Playwright's Chromium (`npx playwright install chromium`
once), or an installed Google Chrome with `PLAYWRIGHT_CHANNEL=chrome`.

### Real services are mocked by default

Tests never contact real services. `.env.test` blanks out any SMTP or OAuth
settings from `.env`, and:

- **Email** goes through a real SMTP connection to a local server started by
  the test (`tests/smtp.ts`), or `mail.fake()` where delivery doesn't matter.
- **Google, Microsoft and Facebook** sign-ins run the real drivers; only their
  token and profile endpoints are answered locally (`tests/oauth.ts`).
- **The 2FA QR code** is screenshotted and decoded like an authenticator app
  would, in `tests/browser/two_factor.spec.ts`.

### Live tests (opt-in)

`tests/functional/live.spec.ts` checks the real services. Each test is skipped
unless its keys are set in `.env.test`:

| Test                                               | Keys                                                                                                             |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Send a magic-link email through a real SMTP server | `LIVE_SMTP_HOST`, `LIVE_SMTP_PORT`, `LIVE_SMTP_USERNAME`, `LIVE_SMTP_PASSWORD`, `LIVE_MAIL_FROM`, `LIVE_MAIL_TO` |
| Google accepts the client ID and callback URL      | `LIVE_GOOGLE_CLIENT_ID`                                                                                          |
| Microsoft accepts the client ID and callback URL   | `LIVE_MICROSOFT_CLIENT_ID`, `LIVE_MICROSOFT_TENANT` (default `common`)                                           |
| Facebook accepts the app ID and callback URL       | `LIVE_FACEBOOK_CLIENT_ID`                                                                                        |

Each OAuth app must allow the callback URL
`${LIVE_APP_URL}/auth/<provider>/callback` (`LIVE_APP_URL` defaults to
`APP_URL`). A full social sign-in needs a person at the provider's login page,
so the live OAuth tests stop there: reaching it proves the app is set up
correctly.

## License

The MIT License

Copyright © 2026 Christopher M. Pratt

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

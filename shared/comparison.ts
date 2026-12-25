/**
 * The data behind /compare: how Chatter's security and privacy compare with
 * Signal's and WhatsApp's. Chatter's side comes from this repository (the
 * README and shared/e2ee/, shared/chat/, app/); the others' from their own
 * posts and documents, or reputable reporting, listed in SOURCES with the date
 * each was checked. Keep it honest: where Chatter is weaker, it says so.
 *
 * Update CHECKED_ON whenever the facts are checked again.
 */

export const CHECKED_ON = 'December 22, 2026'

export const APPS = ['chatter', 'signal', 'whatsapp'] as const
export type AppId = (typeof APPS)[number]

export const APP_NAMES: Record<AppId, string> = {
  chatter: 'Chatter',
  signal: 'Signal',
  whatsapp: 'WhatsApp',
}

/**
 * strong: does this well. partial: does some of it, or with a real catch.
 * weak: doesn't, or does it poorly. none: doesn't offer the feature at all,
 * so it isn't counted for or against.
 */
export type Rating = 'strong' | 'partial' | 'weak' | 'none'

export const RATING_LABELS: Record<Rating, string> = {
  strong: 'Strong',
  partial: 'Partial',
  weak: 'Weak or missing',
  none: 'Not offered',
}

/** Points per rating for the rough tally (none isn't counted). */
export const RATING_POINTS: Record<Exclude<Rating, 'none'>, number> = {
  strong: 2,
  partial: 1,
  weak: 0,
}

export const CATEGORIES = [
  { id: 'encryption', name: 'Encryption', short: 'Encryption' },
  { id: 'quantum', name: 'Quantum resistance', short: 'Quantum' },
  { id: 'metadata', name: 'What the server learns', short: 'Metadata' },
  { id: 'accounts', name: 'Accounts and backups', short: 'Accounts' },
  { id: 'trust', name: 'Trust and verification', short: 'Trust' },
  { id: 'openness', name: 'Openness and audits', short: 'Openness' },
] as const
export type CategoryId = (typeof CATEGORIES)[number]['id']

export type SourceId = keyof typeof SOURCES

export type Cell = {
  rating: Rating
  summary: string
  detail?: string
  sources: SourceId[]
}

export type Row = {
  id: string
  category: CategoryId
  feature: string
  /** What the row asks, in plain words. */
  question: string
  cells: Record<AppId, Cell>
}

export const SOURCES = {
  'chatter-readme': {
    title: 'Chatter README: chat and end-to-end encryption, and its limits',
    publisher: 'Chatter on GitHub',
    url: 'https://github.com/prattcmp/Chatter#chat-and-end-to-end-encryption',
  },
  'chatter-code': {
    title: 'Chatter protocol code (shared/e2ee)',
    publisher: 'Chatter on GitHub',
    url: 'https://github.com/prattcmp/Chatter/tree/main/shared/e2ee',
  },
  'eff-signal': {
    title: 'How to: use Signal',
    publisher: 'EFF Surveillance Self-Defense, reviewed June 15, 2026',
    url: 'https://ssd.eff.org/module/how-to-use-signal',
  },
  'signal-pqxdh': {
    title: 'Quantum resistance and the Signal Protocol (PQXDH)',
    publisher: 'Signal blog, September 2023',
    url: 'https://signal.org/blog/pqxdh/',
  },
  'signal-spqr': {
    title: 'Signal Protocol and post-quantum ratchets (SPQR)',
    publisher: 'Signal blog, October 2025',
    url: 'https://signal.org/blog/spqr/',
  },
  'signal-sealed-sender': {
    title: 'Technology preview: sealed sender for Signal',
    publisher: 'Signal blog, October 29, 2018',
    url: 'https://signal.org/blog/sealed-sender/',
  },
  'signal-contact-discovery': {
    title: 'Technology preview: private contact discovery for Signal',
    publisher: 'Signal blog, September 2017',
    url: 'https://signal.org/blog/private-contact-discovery/',
  },
  'signal-usernames': {
    title: 'Keep your phone number private with Signal usernames',
    publisher: 'Signal blog, February 20, 2024',
    url: 'https://signal.org/blog/phone-number-privacy-usernames/',
  },
  'signal-key-verification': {
    title: 'Introducing automatic key verification',
    publisher: 'Signal blog, August 11, 2026',
    url: 'https://signal.org/blog/automatic-key-verification/',
  },
  'signal-backups': {
    title: 'Introducing Signal Secure Backups',
    publisher: 'Signal blog, September 8, 2025',
    url: 'https://signal.org/blog/introducing-secure-backups/',
  },
  'signal-reproducible': {
    title: 'Reproducible builds for Signal Android',
    publisher: 'Signal-Android on GitHub',
    url: 'https://github.com/signalapp/Signal-Android/blob/main/reproducible-builds/README.md',
  },
  'signal-subpoena': {
    title: 'Grand jury subpoena for Signal user data, Central District of California',
    publisher: 'Signal, April 2021',
    url: 'https://www.signal.org/bigbrother/central-california-grand-jury',
  },
  'signal-metadata-analysis': {
    title: 'Researcher outlines what metadata Signal can potentially access',
    publisher: 'Privacy Guides, December 17, 2026',
    url: 'https://www.privacyguides.org/news/2026/12/17/researcher-outlines-what-metadata-signal-can-potentially-access.md',
  },
  'whatsapp-whitepaper': {
    title: 'WhatsApp encryption overview, technical white paper (version 3)',
    publisher: 'WhatsApp, October 22, 2020',
    url: 'https://www.whatsapp.com/security/WhatsApp-Security-Whitepaper.pdf',
  },
  'whatsapp-privacy-policy': {
    title: 'WhatsApp privacy policy',
    publisher: 'WhatsApp, effective January 4, 2021',
    url: 'https://www.whatsapp.com/legal/privacy-policy?eea=0',
  },
  'whatsapp-key-transparency': {
    title: 'Deploying key transparency at WhatsApp',
    publisher: 'Meta Engineering, April 13, 2023 (updated since)',
    url: 'https://engineering.fb.com/2023/04/13/security/whatsapp-key-transparency/',
  },
  'whatsapp-akd-review': {
    title: 'Public report: WhatsApp auditable key directory implementation review',
    publisher: 'NCC Group',
    url: 'https://www.nccgroup.com/research/public-report-whatsapp-auditable-key-directory-akd-implementation-review/',
  },
  'whatsapp-backups': {
    title: 'Encrypting your WhatsApp chat backup just got easier',
    publisher: 'WhatsApp blog, October 30, 2025',
    url: 'https://blog.whatsapp.com/encrypting-your-whatsapp-chat-backup-just-got-easier',
  },
  'whatsapp-pq-beta': {
    title: 'WhatsApp is testing post-quantum encryption on Android',
    publisher: 'WABetaInfo, December 9, 2026',
    url: 'https://wabetainfo.com/whatsapp-is-testing-post-quantum-encryption-on-android/',
  },
} satisfies Record<string, { title: string; publisher: string; url: string }>

export const ROWS: Row[] = [
  // Encryption
  {
    id: 'e2ee-default',
    category: 'encryption',
    feature: 'End-to-end encryption by default',
    question: 'Is every conversation encrypted so only the people in it can read it?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: 'Every chat, groups included',
        detail:
          'Messages, names, photos and link previews are encrypted on your device before they leave it. The server stores and forwards only ciphertext.',
        sources: ['chatter-readme', 'chatter-code'],
      },
      signal: {
        rating: 'strong',
        summary: 'Every chat, group and call',
        detail: 'Messages, group chats, and voice and video calls are all end-to-end encrypted.',
        sources: ['eff-signal'],
      },
      whatsapp: {
        rating: 'strong',
        summary: 'Personal chats, groups, calls and status',
        detail:
          "WhatsApp's white paper says chats with a business are not end-to-end encrypted when a vendor, including Meta, runs that business's endpoint.",
        sources: ['whatsapp-whitepaper'],
      },
    },
  },
  {
    id: 'ratchet',
    category: 'encryption',
    feature: 'Forward secrecy and recovery',
    question: 'If a key leaks, are past and future messages still safe?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: 'Double Ratchet, fresh keys per message',
        detail:
          "Signal's Double Ratchet design, with AES-256-GCM and messages padded to 160-byte buckets so their length shows less.",
        sources: ['chatter-readme', 'chatter-code'],
      },
      signal: {
        rating: 'strong',
        summary: 'Double Ratchet, now a Triple Ratchet',
        detail:
          'The Double Ratchet gives forward secrecy and recovery after a compromise; SPQR adds a post-quantum ratchet beside it.',
        sources: ['signal-spqr'],
      },
      whatsapp: {
        rating: 'strong',
        summary: 'Signal Protocol ratchets',
        detail:
          'Curve25519, AES-256 in CBC mode and HMAC-SHA256, with a new key for every message.',
        sources: ['whatsapp-whitepaper'],
      },
    },
  },
  {
    id: 'groups',
    category: 'encryption',
    feature: 'Group chats',
    question: 'Are groups encrypted, and can the server change who is in them?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: 'Encrypted per device; membership signed',
        detail:
          "Each message is encrypted separately for every member's browser. The creator signs who may join, and role changes are signed entries every member's app checks. When someone leaves, the group moves to new keys.",
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'strong',
        summary: 'End-to-end encrypted groups',
        sources: ['eff-signal'],
      },
      whatsapp: {
        rating: 'strong',
        summary: 'Sender Keys, reset when someone leaves',
        sources: ['whatsapp-whitepaper'],
      },
    },
  },
  {
    id: 'calls',
    category: 'encryption',
    feature: 'Voice and video calls',
    question: 'Can you call, and are calls encrypted?',
    cells: {
      chatter: {
        rating: 'none',
        summary: 'No calls yet',
        detail: 'Chatter is text, photos and video messages only for now.',
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'strong',
        summary: 'End-to-end encrypted calls',
        sources: ['eff-signal'],
      },
      whatsapp: {
        rating: 'strong',
        summary: 'End-to-end encrypted calls',
        sources: ['whatsapp-whitepaper'],
      },
    },
  },

  // Quantum resistance
  {
    id: 'pq-handshake',
    category: 'quantum',
    feature: 'Quantum-safe first contact',
    question: 'Could traffic recorded today be decrypted by a future quantum computer?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: 'PQXDH with ML-KEM-1024',
        detail: 'Key agreement mixes X25519 with ML-KEM-1024 (FIPS 203).',
        sources: ['chatter-readme', 'chatter-code'],
      },
      signal: {
        rating: 'strong',
        summary: 'PQXDH since 2023',
        sources: ['signal-pqxdh'],
      },
      whatsapp: {
        rating: 'weak',
        summary: 'In development, not released',
        detail:
          'Post-quantum encryption turned up in an Android beta in December 2026, marked as under development and not yet available to testers.',
        sources: ['whatsapp-pq-beta'],
      },
    },
  },
  {
    id: 'pq-ratchet',
    category: 'quantum',
    feature: 'Quantum-safe ongoing ratchet',
    question: 'Does recovery after a key leak also hold against a quantum attacker?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: 'ML-KEM-1024 in every ratchet step',
        detail:
          'An ML-KEM-1024 encapsulation is mixed into every root step. The extra 3 KB rides on the first message of each chain.',
        sources: ['chatter-readme', 'chatter-code'],
      },
      signal: {
        rating: 'strong',
        summary: 'SPQR Triple Ratchet (ML-KEM-768)',
        detail:
          'Rolling out gradually since October 2025; Signal plans to require it once every client supports it.',
        sources: ['signal-spqr'],
      },
      whatsapp: {
        rating: 'weak',
        summary: 'Not yet',
        sources: ['whatsapp-pq-beta'],
      },
    },
  },
  {
    id: 'pq-identity',
    category: 'quantum',
    feature: 'Quantum-safe identity signatures',
    question: 'Could a quantum attacker impersonate someone?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: 'Hybrid Ed25519 + ML-DSA-87',
        detail:
          'Signatures verify only if both the classical and the post-quantum (FIPS 204) halves do.',
        sources: ['chatter-readme', 'chatter-code'],
      },
      signal: {
        rating: 'weak',
        summary: 'Elliptic-curve identity keys',
        detail:
          "Signal's post-quantum work protects secrecy. Its PQXDH design still relies on elliptic curves to authenticate who you're talking to.",
        sources: ['signal-pqxdh'],
      },
      whatsapp: {
        rating: 'weak',
        summary: 'Elliptic-curve identity keys',
        sources: ['whatsapp-whitepaper'],
      },
    },
  },

  // What the server learns
  {
    id: 'who-talks',
    category: 'metadata',
    feature: 'Who talks to whom',
    question: 'Can the service tell who is messaging whom?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: 'Hidden behind anonymous mailboxes',
        detail:
          "Each browser has a random mailbox per chat, reached through a cookie-free gateway with blind-signed, single-use passes, so chat traffic isn't tied to an account. The catch: whoever runs the server could still link chats by IP address and timing, and turning on notifications for a chat links that mailbox to your phone.",
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'partial',
        summary: 'Sender hidden; recipient known',
        detail:
          "Sealed sender hides who sent a message, but the server must know where to deliver it, and IP addresses and timing aren't hidden.",
        sources: ['signal-sealed-sender'],
      },
      whatsapp: {
        rating: 'weak',
        summary: 'Visible to WhatsApp',
        detail:
          'Its privacy policy says it collects usage information, including the time, frequency and duration of your activities and interactions.',
        sources: ['whatsapp-privacy-policy'],
      },
    },
  },
  {
    id: 'contacts',
    category: 'metadata',
    feature: 'Your contacts and chat list',
    question: 'Does the service see your address book or who you have chats with?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: 'Kept in an encrypted vault',
        detail:
          "Your chat list, contacts and history sit in a vault the server can't read, under an id derived from your keys. Anyone who gets your account keys can read it.",
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'strong',
        summary: 'Matched inside secure enclaves',
        detail:
          "Contact discovery runs in Intel SGX enclaves, designed so Signal's servers can't see the numbers you check.",
        sources: ['signal-contact-discovery'],
      },
      whatsapp: {
        rating: 'weak',
        summary: 'Address book upload, if you allow it',
        detail:
          "Its privacy policy says you can upload your address book's phone numbers, including non-users', which it says it handles so they can't be identified.",
        sources: ['whatsapp-privacy-policy'],
      },
    },
  },
  {
    id: 'account-data',
    category: 'metadata',
    feature: 'What is kept about you',
    question: 'What does the service store about your account and devices?',
    cells: {
      chatter: {
        rating: 'partial',
        summary: 'Sign-in email or phone, devices, encrypted vault',
        detail:
          "With sign-in on, the server holds your email or phone number, your browsers' public keys and the encrypted vault, plus the phone's push registration for chats with notifications on. Notifications say only \"New message\", and unread reminders are set on the iPhone, so the server never learns what you've read.",
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'partial',
        summary: 'Phone number plus account and device records',
        detail:
          "In published subpoena responses Signal has handed over only when an account was created and last connected. A December 2026 analysis of Signal's public code argues its servers also hold the phone number, a username hash, push tokens and each device's platform; it didn't test live servers.",
        sources: ['signal-subpoena', 'signal-metadata-analysis'],
      },
      whatsapp: {
        rating: 'weak',
        summary: 'Device, network, usage and location data',
        detail:
          'Its privacy policy lists hardware model, OS, battery level, signal strength, IP address, phone number, carrier, device identifiers and location estimated from IP or area code, and says it shares information with other Meta companies, including to show relevant offers and ads.',
        sources: ['whatsapp-privacy-policy'],
      },
    },
  },

  // Accounts and backups
  {
    id: 'signup',
    category: 'accounts',
    feature: 'What you need to sign up',
    question: 'Do you have to hand over a phone number?',
    cells: {
      chatter: {
        rating: 'partial',
        summary: 'Email or phone number',
        detail:
          "Or Google, Microsoft or Facebook. A self-hosted server can run without sign-in, but then anyone who can reach it is you, so that's for a private network only.",
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'weak',
        summary: 'Phone number required',
        detail: 'Usernames let you chat without sharing it, but signing up still needs a number.',
        sources: ['signal-usernames'],
      },
      whatsapp: {
        rating: 'weak',
        summary: 'Phone number required',
        sources: ['whatsapp-privacy-policy'],
      },
    },
  },
  {
    id: 'discoverability',
    category: 'accounts',
    feature: 'Who can find or recognize you',
    question: 'Can strangers learn you use it, or connect you across chats?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: 'Decoys and per-chat identities',
        detail:
          "A lookup returns real keys or a lasting decoy, so it can't show whether an address has an account. Identities and safety numbers differ per chat, so two chats can't be linked to one person. One gap: more than one browser's keys gives away a real account.",
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'strong',
        summary: 'Number hidden by default; usernames',
        detail:
          'Your number is hidden from people who don\'t already have it. "Who can find me by number" defaults to Everybody and can be set to Nobody.',
        sources: ['signal-usernames'],
      },
      whatsapp: {
        rating: 'weak',
        summary: 'Your account is your phone number',
        sources: ['whatsapp-privacy-policy'],
      },
    },
  },
  {
    id: 'backups',
    category: 'accounts',
    feature: 'Encrypted backups',
    question: 'Are your chats backed up where the service can’t read them?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: 'Always encrypted, on by default',
        detail:
          "The vault's key is wrapped by a passkey, your password or a recovery key. A weak password is the weak spot: a stolen database allows offline guessing, one Argon2id run per guess.",
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'strong',
        summary: 'Opt-in, end-to-end encrypted',
        detail:
          'Secure Backups use a 64-character recovery key Signal never sees. Text and the last 45 days of media are free; full media history is paid.',
        sources: ['signal-backups'],
      },
      whatsapp: {
        rating: 'partial',
        summary: 'End-to-end encryption is opt-in',
        detail:
          'You turn it on in Settings > Chats > Chat backup; passkeys can protect it since October 2025.',
        sources: ['whatsapp-backups'],
      },
    },
  },

  // Trust and verification
  {
    id: 'safety-numbers',
    category: 'trust',
    feature: 'Manual key check',
    question: 'Can you confirm nobody is in the middle?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: '60-digit safety numbers per chat',
        detail:
          "Your identity also signs each device's certificate, so the server can't quietly add a device.",
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'strong',
        summary: 'Safety numbers',
        sources: ['signal-key-verification'],
      },
      whatsapp: {
        rating: 'strong',
        summary: '60-digit security code or QR code',
        sources: ['whatsapp-whitepaper'],
      },
    },
  },
  {
    id: 'key-transparency',
    category: 'trust',
    feature: 'Automatic key verification',
    question: 'Does the app check keys for you, without comparing numbers?',
    cells: {
      chatter: {
        rating: 'weak',
        summary: 'Not yet',
        detail:
          'Until two people compare safety numbers, a malicious server could swap keys, or read first messages sent to people without an account.',
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'strong',
        summary: 'Key transparency since August 2026',
        detail:
          "Audited by Cloudflare and Trail of Bits. It needs the other person's phone number, so it doesn't cover username-only contacts.",
        sources: ['signal-key-verification'],
      },
      whatsapp: {
        rating: 'strong',
        summary: 'Key transparency on Android and iOS',
        detail: 'Built on an open-source, append-only key directory that anyone can audit.',
        sources: ['whatsapp-key-transparency'],
      },
    },
  },
  {
    id: 'trusted-signature',
    category: 'trust',
    feature: 'Trusted signature',
    question: 'Is every new conversation signed by whoever started it?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: 'Signed handshake, classical and post-quantum',
        detail:
          "Whoever starts a session signs it with their hybrid Ed25519 + ML-DSA-87 identity, so nobody can start one in your name, even with a quantum computer. The trade-off, chosen on purpose: the recipient can prove a session was started (not what was said), so it isn't deniable.",
        sources: ['chatter-readme', 'chatter-code'],
      },
      signal: {
        rating: 'weak',
        summary: 'Unsigned, deniable handshake',
        detail:
          'The identity keys authenticate a session only implicitly, with elliptic curves, and nothing signs it. That keeps it deniable, but it gives the recipient no signature to trust.',
        sources: ['chatter-readme', 'signal-pqxdh'],
      },
      whatsapp: {
        rating: 'weak',
        summary: "Unsigned, like Signal Protocol's handshake",
        sources: ['whatsapp-whitepaper'],
      },
    },
  },

  // Openness and audits
  {
    id: 'open-source',
    category: 'openness',
    feature: 'Open-source code',
    question: 'Can anyone read the code of the apps and the server?',
    cells: {
      chatter: {
        rating: 'strong',
        summary: 'App and server, MIT license',
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'strong',
        summary: 'Free and open source',
        sources: ['eff-signal', 'signal-reproducible'],
      },
      whatsapp: {
        rating: 'weak',
        summary: 'Closed source',
        detail: 'Only pieces such as the key transparency library are open source.',
        sources: ['whatsapp-key-transparency'],
      },
    },
  },
  {
    id: 'verifiable-code',
    category: 'openness',
    feature: 'Code you can verify',
    question: 'Can you check that what runs on your device matches the published code?',
    cells: {
      chatter: {
        rating: 'weak',
        summary: 'The server sends the web app each visit',
        detail:
          'Whoever controls the server could ship code that steals keys. The iOS app carries its own copy of the code.',
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'partial',
        summary: 'Reproducible Android builds',
        detail:
          "The Android app can be rebuilt and compared byte for byte; Signal's guide doesn't cover iOS.",
        sources: ['signal-reproducible'],
      },
      whatsapp: {
        rating: 'weak',
        summary: 'Not possible',
        sources: ['whatsapp-key-transparency'],
      },
    },
  },
  {
    id: 'audits',
    category: 'openness',
    feature: 'Independent review',
    question: 'Has anyone outside checked the design or code?',
    cells: {
      chatter: {
        rating: 'weak',
        summary: 'Not audited yet',
        detail:
          'The hybrid post-quantum ratchet, the decoys and the anonymous mailboxes are custom designs. The README asks for an audit before anyone relies on them.',
        sources: ['chatter-readme'],
      },
      signal: {
        rating: 'strong',
        summary: 'Formally verified; audited key log',
        detail:
          'SPQR is modeled in ProVerif and its code checked with hax and F* on every change. Cloudflare and Trail of Bits audit its key transparency log.',
        sources: ['signal-spqr', 'signal-key-verification'],
      },
      whatsapp: {
        rating: 'partial',
        summary: 'Key directory reviewed; apps closed',
        detail:
          "NCC Group reviewed its key directory, and its protocol is Signal's, but the apps themselves can't be inspected.",
        sources: ['whatsapp-akd-review', 'whatsapp-whitepaper'],
      },
    },
  },
]

/**
 * "What the server can see", for the infographic: one line per kind of
 * information, drawn from the rows above.
 */
export type Exposure = 'hidden' | 'partly' | 'seen'

export const EXPOSURE_LABELS: Record<Exposure, string> = {
  hidden: 'Hidden from the server',
  partly: 'Partly visible',
  seen: 'Visible to the server',
}

export const SERVER_VIEW: { item: string; exposure: Record<AppId, Exposure>; row: string }[] = [
  {
    item: 'What you write',
    exposure: { chatter: 'hidden', signal: 'hidden', whatsapp: 'hidden' },
    row: 'e2ee-default',
  },
  {
    item: 'Who you write to',
    exposure: { chatter: 'hidden', signal: 'partly', whatsapp: 'seen' },
    row: 'who-talks',
  },
  {
    item: 'Your contacts and chat list',
    exposure: { chatter: 'hidden', signal: 'hidden', whatsapp: 'partly' },
    row: 'contacts',
  },
  {
    item: 'Your phone number or email',
    exposure: { chatter: 'seen', signal: 'seen', whatsapp: 'seen' },
    row: 'signup',
  },
  {
    item: 'Your IP address and timing',
    exposure: { chatter: 'seen', signal: 'seen', whatsapp: 'seen' },
    row: 'who-talks',
  },
  {
    item: 'Device and usage details',
    exposure: { chatter: 'partly', signal: 'partly', whatsapp: 'seen' },
    row: 'account-data',
  },
]

/** Where Chatter is weaker today, stated plainly on the page. */
export const CHATTER_GAPS = [
  'No independent audit yet, and its post-quantum ratchet, decoys and anonymous mailboxes are custom designs.',
  'On the web, the server sends the app’s code on every visit, so you have to trust whoever runs it.',
  'No automatic key verification: compare safety numbers to rule out a server swapping keys.',
  'Whoever runs the server could still link chats by IP address and timing.',
  'No voice or video calls yet.',
]

/** Points scored and possible, per app, for the given rows. */
export function tally(rows: Row[], app: AppId) {
  let points = 0
  let possible = 0
  const counts: Record<Rating, number> = { strong: 0, partial: 0, weak: 0, none: 0 }
  for (const row of rows) {
    const { rating } = row.cells[app]
    counts[rating]++
    if (rating === 'none') continue
    points += RATING_POINTS[rating]
    possible += 2
  }
  return { points, possible, percent: possible ? Math.round((points / possible) * 100) : 0, counts }
}

/**
 * Each app's color on the charts, for the light and dark themes. Use as a
 * `color` and draw with currentColor. Dashes tell them apart without color.
 */
export const APP_COLORS: Record<AppId, string> = {
  chatter: 'light-dark(#6b4ce6, #a996ff)',
  signal: 'light-dark(#2c6bed, #6f9bff)',
  whatsapp: 'light-dark(#128c4a, #3ddc84)',
}

export const APP_DASHES: Record<AppId, string | undefined> = {
  chatter: undefined,
  signal: '6 4',
  whatsapp: '2 3',
}

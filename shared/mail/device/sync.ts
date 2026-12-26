/**
 * One turn at a mailbox, on a device of its owner's: makes the changes made
 * in Chatter on the mail server, brings new mail in, sees what other mail
 * apps did, then brings in some older mail. What MailSyncService does on the
 * Chatter server, for mailboxes that server mustn't see.
 *
 * It can be stopped at any point (iOS gives about 30 seconds in the
 * background): how far it got is saved after every message.
 */
import {
  type CourierFolder,
  type CourierRule,
  MAX_FILE,
  MAX_SOURCE,
  type Marks,
} from '../courier.js'
import { FLAG_BIT_KEYWORDS, colorFromKeywords, flagKeywords } from '../flags.js'
import { ruleMatches } from '../rules.js'
import { BACKFILL_ORDER, backfillBatch } from '../server_folders.js'
import { CourierApi, CourierRefused, type Chatter } from './courier_api.js'
import { type Endpoint, type Host, type Login, mailProblem } from './host.js'
import { type Fetched, ImapClient } from './imap.js'
import { readMessage } from './read_message.js'
import { Sealer, type SealingKeys, ruleSubject } from './seal_message.js'

export type Mailbox = { accountId: number; incoming: Endpoint; login: Login }

export type SyncOptions = {
  /** Stop starting anything new after this (ms since 1970). */
  until?: number
  /** Bring in older mail too, not only what's new. */
  older?: boolean
}

export type SyncOutcome = {
  /** Messages brought in. */
  fetched: number
  /** Another device was at it. */
  busy: boolean
  /** It ran out of time, or there's older mail to come: worth another turn. */
  more: boolean
  /** What to tell the person. */
  problem: string | null
}

/** Bytes of a message that's too large, for its headers and the start of its text. */
const START_OF_LARGE = 256 * 1024

export async function syncMailbox(
  host: Host,
  chatter: Chatter,
  keys: SealingKeys,
  mailbox: Mailbox,
  options: SyncOptions = {}
): Promise<SyncOutcome> {
  const api = new CourierApi(chatter, mailbox.accountId)
  let start
  try {
    start = await api.begin()
  } catch (error) {
    if (error instanceof CourierRefused && error.code === 'E_MAILBOX_BUSY') {
      return { fetched: 0, busy: true, more: false, problem: null }
    }
    throw error
  }
  const turn = new Turn(host, api, keys, mailbox, options, start.rules, start.room)
  let problem: string | null = null
  try {
    await turn.run(start.changes)
    if (turn.full) problem = FULL
  } catch (error) {
    if (error instanceof CourierRefused) throw error
    problem = mailProblem(error, 'incoming')
  } finally {
    turn.close()
    // If it can't be said, the mailbox is free again by itself in a while.
    await api.end(problem).catch(() => undefined)
  }
  return { fetched: turn.fetched, busy: false, more: turn.more, problem }
}

const FULL =
  'Your synced mail is full. New mail waits on your mail server until you delete some here.'

type Change = Awaited<ReturnType<CourierApi['begin']>>['changes'][number]

class Turn {
  fetched = 0
  more = false
  /** Something didn't fit in what the person may keep: nothing newer comes in either. */
  full = false
  private client: ImapClient | null = null
  private sealer: Sealer
  private messagesLeft: number
  private bytesLeft: number
  private host: Host
  private api: CourierApi
  private mailbox: Mailbox
  private options: SyncOptions
  private rules: CourierRule[]

  constructor(
    host: Host,
    api: CourierApi,
    keys: SealingKeys,
    mailbox: Mailbox,
    options: SyncOptions,
    rules: CourierRule[],
    room: { messages: number | null; bytes: number | null }
  ) {
    this.host = host
    this.api = api
    this.sealer = new Sealer(keys)
    this.mailbox = mailbox
    this.options = options
    this.rules = rules
    this.messagesLeft = room.messages ?? Number.POSITIVE_INFINITY
    this.bytesLeft = room.bytes ?? Number.POSITIVE_INFINITY
  }

  private get late() {
    return this.options.until !== undefined && Date.now() >= this.options.until
  }

  close() {
    this.sealer.close()
    this.client?.close()
  }

  async run(changes: Change[]) {
    const client = await ImapClient.open(this.host, this.mailbox.incoming, this.mailbox.login)
    this.client = client
    const folders = await this.api.folders(await client.list())
    // First, so what's on the mail server isn't taken for newer than what was done here.
    for (const change of changes) {
      if (this.late) return void (this.more = true)
      await this.make(client, change)
    }
    folders.sort((a, b) => BACKFILL_ORDER.indexOf(a.folder) - BACKFILL_ORDER.indexOf(b.folder))
    for (const folder of folders) {
      if (this.late) return void (this.more = true)
      await this.catchUp(client, folder)
    }
    if (this.options.older) await this.bringOlder(client, folders)
    await client.logout()
  }

  /* --------------------------------- Changes -------------------------------- */

  private async make(client: ImapClient, change: Change) {
    const { id, version, path, uid } = change
    await client.openFolder(path, true)
    const there = await client.search(`UID ${uid}`)
    if (!there.includes(uid)) {
      // Another mail app moved or deleted it: catching up sees that.
      return void (await this.api.done(id, version, null))
    }
    if (change.kind === 'delete') {
      await client.delete(path, uid)
      return void (await this.api.done(id, version, null))
    }
    const { isRead, isStarred, flagColor, moveTo } = change
    await client.flag(path, [uid], isRead ? 'add' : 'remove', ['\\Seen'])
    await client.flag(path, [uid], isStarred ? 'add' : 'remove', ['\\Flagged'])
    await this.color(client, path, uid, isStarred ? flagKeywords(flagColor ?? 'red') : [])
    let to: { path: string; uid: number | null } | null = null
    if (moveTo) {
      // There by now, made by another of the person's devices: that's fine too.
      if (moveTo.create) await client.create(moveTo.path).catch(() => undefined)
      to = { path: moveTo.path, uid: await client.move(path, uid, moveTo.path) }
    }
    await this.api.done(id, version, to)
  }

  /** The flag's color, as Apple Mail keeps it. A server that takes no keywords just keeps the flag. */
  private async color(client: ImapClient, path: string, uid: number, wanted: readonly string[]) {
    const unwanted = FLAG_BIT_KEYWORDS.filter((keyword) => !wanted.includes(keyword))
    try {
      await client.flag(path, [uid], 'add', [...wanted])
      await client.flag(path, [uid], 'remove', [...unwanted])
    } catch {
      // The color stays in Chatter.
    }
  }

  /* -------------------------------- New mail -------------------------------- */

  private async catchUp(client: ImapClient, folder: CourierFolder) {
    const now = await client.openFolder(folder.path)
    if (folder.uidValidity !== now.uidValidity) {
      // New here, or renumbered: new mail from here on, and older mail back from here.
      Object.assign(folder, {
        uidValidity: now.uidValidity,
        lastUid: Math.max(0, now.uidNext - 1),
        oldestUid: now.uidNext,
        backfilled: now.exists === 0,
        held: 0,
      })
      await this.api.saveCursor(folder)
      return
    }
    const last = folder.lastUid ?? now.uidNext - 1
    if (now.uidNext > last + 1 && now.exists) {
      // "N:*" always includes the newest message, even an old one.
      const found = await client.search(`UID ${last + 1}:*`)
      const messages = await client.info(found.filter((uid) => uid > last))
      for (const message of messages.sort((a, b) => a.uid - b.uid)) {
        if (this.late) return void (this.more = true)
        if (!this.fits(message)) break
        await this.bringIn(client, folder, message, false)
        folder.lastUid = message.uid
        await this.api.saveCursor(folder)
      }
    }
    await this.compare(client, folder)
  }

  /** Read, flagged and gone, for the newest messages kept from a folder. */
  private async compare(client: ImapClient, folder: CourierFolder) {
    const known = await this.api.known(folder)
    if (!known.length || this.late) return
    const lowest = Math.min(...known.map((message) => message.uid))
    const items = await client.info(await client.search(`UID ${lowest}:*`))
    const present = new Map(items.map((item) => [item.uid, item]))
    const changed: (Marks & { id: number })[] = []
    const gone: number[] = []
    for (const message of known) {
      const item = present.get(message.uid)
      if (!item) gone.push(message.id)
      else {
        const marks = marksOf(item)
        // A color only when the server keeps one; else the one here stays.
        if (marks.isStarred && !colorFromKeywords(item.flags)) {
          marks.flagColor = message.flagColor ?? 'red'
        }
        if (
          marks.isRead !== message.isRead ||
          marks.isStarred !== message.isStarred ||
          marks.flagColor !== message.flagColor
        ) {
          changed.push({ id: message.id, ...marks })
        }
      }
    }
    if (changed.length || gone.length) await this.api.seen(folder, changed, gone)
  }

  /* ------------------------------- Older mail ------------------------------- */

  /** A round at a time, a few from each folder, so every folder soon shows something. */
  private async bringOlder(client: ImapClient, folders: CourierFolder[]) {
    for (let going = true; going;) {
      going = false
      for (const folder of folders) {
        if (folder.backfilled || folder.oldestUid === null) continue
        if (this.messagesLeft <= 0 || this.full) return
        if (this.late) return void (this.more = true)
        await this.olderFrom(client, folder)
        going ||= !folder.backfilled
      }
    }
  }

  private async olderFrom(client: ImapClient, folder: CourierFolder) {
    await client.openFolder(folder.path)
    const count = Math.min(backfillBatch(folder.held), this.messagesLeft)
    const uids = await this.olderUids(client, folder.oldestUid!, count)
    if (!uids.length) folder.backfilled = true
    else {
      const messages = await client.info(uids)
      for (const message of messages.sort((a, b) => b.uid - a.uid)) {
        if (this.late) return void (this.more = true)
        if (!this.fits(message)) return
        await this.bringIn(client, folder, message, true)
        this.messagesLeft--
        folder.oldestUid = message.uid
        await this.api.saveCursor(folder)
      }
      // Ones that were gone by the time they were asked about.
      folder.oldestUid = Math.min(...uids)
    }
    await this.api.saveCursor(folder)
  }

  /** The `count` highest UIDs below one, asked for in widening ranges (MailSyncService.olderUids). */
  private async olderUids(client: ImapClient, below: number, count: number) {
    const found: number[] = []
    let top = below - 1
    let width = Math.max(count * 4, 100)
    while (top >= 1 && found.length < count) {
      const bottom = Math.max(1, top - width + 1)
      const uids = await client.search(`UID ${bottom}:${top}`)
      found.push(...uids.filter((uid) => uid >= bottom && uid <= top).sort((a, b) => b - a))
      top = bottom - 1
      width *= 4
    }
    return found.slice(0, count)
  }

  /* -------------------------------- A message ------------------------------- */

  private fits(message: Fetched) {
    if (this.full || message.size > this.bytesLeft) this.full = true
    return !this.full
  }

  private async bringIn(
    client: ImapClient,
    folder: CourierFolder,
    info: Fetched,
    history: boolean
  ) {
    const large = info.size > MAX_SOURCE
    const source = await client.source(info.uid, large ? START_OF_LARGE : undefined)
    if (!source) return
    const message = readMessage(source, this.host)
    if (large) message.files = []
    const { upload, files } = await this.sealer.seal(message, noteOn(message.files, large))
    const isNew = !history && folder.folder === 'inbox'
    const stored = await this.api.store(folder, {
      ...upload,
      uid: info.uid,
      size: info.size,
      marks: marksOf(info),
      history,
      ...(isNew ? await this.matching(message) : { rules: [], waiting: [] }),
    })
    for (const { index, id } of stored.files) await this.api.storeFile(id, files[index])
    this.bytesLeft -= info.size
    folder.held++
    if (stored.id !== null) this.fetched++
  }

  /**
   * The person's rules that a message matches, in order, and those that wait:
   * their question for the local AI is asked later, by the desktop app.
   */
  private async matching(message: Parameters<typeof ruleSubject>[0]) {
    const rules: number[] = []
    const waiting: number[] = []
    if (!this.rules.length) return { rules, waiting }
    const subject = ruleSubject(message, this.mailbox.accountId)
    for (const rule of this.rules) {
      let asks = false
      const later = async () => {
        asks = true
        return false
      }
      const matches = await ruleMatches(rule, subject, later)
      if (matches) rules.push(rule.id)
      else if (asks) waiting.push(rule.id)
      if (matches && rule.stopProcessing) break
    }
    return { rules, waiting }
  }
}

const marksOf = ({ flags }: Fetched): Marks => {
  const isStarred = flags.has('\\Flagged')
  return {
    isRead: flags.has('\\Seen'),
    isStarred,
    flagColor: isStarred ? (colorFromKeywords(flags) ?? 'red') : null,
  }
}

/** What was left on the mail server, said at the end of the text. */
function noteOn(files: { filename: string | null; size: number }[], large: boolean) {
  if (large) {
    return '\n\n[This message is over 40 MB. Chatter brought in only its beginning, without its files.]'
  }
  const left = files.filter((file) => file.size > MAX_FILE)
  if (!left.length) return ''
  const names = left.map((file) => file.filename ?? 'unnamed').join(', ')
  return `\n\n[Chatter left out ${left.length === 1 ? 'a file' : `${left.length} files`} over 25 MB: ${names}]`
}

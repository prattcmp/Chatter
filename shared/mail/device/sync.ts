/**
 * One turn at a mailbox, on a device of its owner's: makes the changes made
 * in Chatter on the mail server, brings new mail in, sees what other mail
 * apps did, then brings in some older mail. What MailSyncService does on the
 * Chatter server, for mailboxes that server knows nothing of.
 *
 * It can be stopped at any point (iOS gives about 30 seconds in the
 * background): how far it got goes to the vault with what it brought in.
 */
import { FLAG_BIT_KEYWORDS, colorFromKeywords, flagKeywords } from '../flags.js'
import { BACKFILL_ORDER, backfillBatch, listFor } from '../server_folders.js'
import { type Change, Courier, type FolderState } from '../private/courier.js'
import type { Marks } from '../private/records.js'
import { MAX_SOURCE } from '../private/take_in.js'
import type { MailVault } from '../vault/vault.js'
import { type Endpoint, type Host, type Login, MailServerError, mailProblem } from './host.js'
import { type Fetched, ImapClient } from './imap.js'
import { readMessage } from './read_message.js'

/** `name`: the mailbox's, in the vault. */
export type Mailbox = { name: string; incoming: Endpoint; login: Login }

export type SyncOptions = {
  /** Stop starting anything new after this (ms since 1970). */
  until?: number
  /** Bring in older mail too, not only what's new. */
  older?: boolean
  /** Only the Inbox: someone is waiting for it. The rest takes another turn. */
  inbox?: boolean
  /** With `inbox`, also the folder of the list they have open ("sent", "folder-3"). */
  open?: string
}

export type SyncOutcome = {
  /** Messages brought in. */
  fetched: number
  /** It ran out of time, or there's older mail to come: worth another turn. */
  more: boolean
  /** What to tell the person. */
  problem: string | null
}

/** Bytes of a message that's too large, for its headers and the start of its text. */
const START_OF_LARGE = 256 * 1024
/** A message another device is just moving looks deleted, until that device has said so (ms). */
export const movedByThen = { after: 5000 }
/** How often it's looked whether to go on waiting for that (ms). */
const LOOK_MS = 200

/** Mailboxes whose Inbox someone is waiting for. */
const hurried = new Set<string>()

/** Someone is waiting for a mailbox's Inbox: a longer turn at it stops as soon as it can. */
export const hurry = (mailbox: string) => void hurried.add(mailbox)

export async function syncMailbox(
  host: Host,
  vault: MailVault,
  mailbox: Mailbox,
  options: SyncOptions = {}
): Promise<SyncOutcome> {
  hurried.delete(mailbox.name)
  const turn = new Turn(host, vault, mailbox, options)
  let problem: string | null = null
  try {
    await turn.run()
  } catch (error) {
    problem = syncProblem(error)
  } finally {
    turn.close()
  }
  return { fetched: turn.fetched, more: turn.more, problem }
}

/** What to tell the person. Throws on if it's neither the mail server's nor Chatter's doing. */
export function syncProblem(error: unknown) {
  if (error instanceof MailServerError) return mailProblem(error, 'incoming')
  const { status, body } = error as { status?: number; body?: { error?: string } }
  if (status === 413) return FULL
  if (status === 429 || status === 507) return BUSY
  if (body?.error === 'full') return FULL
  throw error
}

const FULL =
  'Your encrypted storage is full. New mail waits on your mail server until you delete some here.'
const BUSY = 'Chatter can’t take in more mail right now. The rest comes in later.'

class Turn {
  fetched = 0
  more = false
  private client: ImapClient | null = null
  private host: Host
  private vault: MailVault
  private courier: Courier
  private mailbox: Mailbox
  private options: SyncOptions
  /** Messages that aren't where they were, and where that was. */
  private missed = new Map<string, { path: string; uid: number; at: number }>()

  constructor(host: Host, vault: MailVault, mailbox: Mailbox, options: SyncOptions) {
    this.host = host
    this.vault = vault
    this.mailbox = mailbox
    this.options = options
    this.courier = new Courier(vault, mailbox.name)
  }

  private get late() {
    if (!this.options.inbox && hurried.has(this.mailbox.name)) return true
    return this.options.until !== undefined && Date.now() >= this.options.until
  }

  close() {
    this.client?.close()
  }

  async run() {
    const client = await ImapClient.open(this.host, this.mailbox.incoming, this.mailbox.login)
    this.client = client
    const folders = this.courier.folders(await client.list())
    // First, so what's on the mail server isn't taken for newer than what was done here.
    for (const change of this.courier.changes()) {
      if (this.late) return void (this.more = true)
      await this.make(client, change)
    }
    try {
      folders.sort((a, b) => BACKFILL_ORDER.indexOf(a.folder) - BACKFILL_ORDER.indexOf(b.folder))
      if (this.options.inbox) {
        for (const folder of folders) {
          const wanted = folder.folder === 'inbox' || listFor(folder) === this.options.open
          if (wanted) await this.catchUp(client, folder)
        }
        this.courier.trim()
        // What's gone from there may be in a folder that only the next turn looks at.
        this.more = true
        return
      }
      for (const folder of folders) {
        if (this.late) return void (this.more = true)
        await this.catchUp(client, folder)
      }
      this.courier.trim()
      if (this.options.older) await this.bringOlder(client, folders)
    } finally {
      await this.courier.commit()
    }
    await this.settleMissed()
    await client.logout()
  }

  /** What's gone from its folder and turned up in no other was deleted there. */
  private async settleMissed() {
    if (!this.missed.size) return
    const last = Math.max(...[...this.missed.values()].map(({ at }) => at))
    const wait = last + movedByThen.after - Date.now()
    // With no time left, the next turn misses it again.
    if (this.options.until !== undefined && Date.now() + wait >= this.options.until) return
    for (const end = Date.now() + wait; Date.now() < end;) {
      if (this.late) return void (this.more = true)
      await new Promise((resolve) => setTimeout(resolve, Math.min(LOOK_MS, end - Date.now())))
    }
    await this.vault.sync()
    this.courier.gone([...this.missed].map(([name, { path, uid }]) => ({ name, path, uid })))
    await this.courier.commit()
  }

  private miss(name: string, path: string, uid: number) {
    this.missed.set(name, { path, uid, at: Date.now() })
  }

  /* --------------------------------- Changes -------------------------------- */

  private async make(client: ImapClient, change: Change) {
    const { name, path, uid } = change
    await client.openFolder(path, true)
    const there = await client.search(`UID ${uid}`)
    if (!there.includes(uid)) {
      // Another mail app moved or deleted it, or another of the person's devices was first.
      if (change.kind === 'delete') await this.courier.done(change, null)
      else this.miss(name, path, uid)
      return
    }
    if (change.kind === 'delete') {
      await client.delete(path, uid)
      return void (await this.courier.done(change, null))
    }
    const { isRead, isStarred, flagColor, moveTo } = change
    await client.flag(path, [uid], isRead ? 'add' : 'remove', ['\\Seen'])
    await client.flag(path, [uid], isStarred ? 'add' : 'remove', ['\\Flagged'])
    await this.color(client, path, uid, isStarred ? flagKeywords(flagColor ?? 'red') : [])
    let to: Parameters<Courier['done']>[1] = null
    if (moveTo) {
      // There by now, made by another of the person's devices: that's fine too.
      if (moveTo.create) await client.create(moveTo.path).catch(() => undefined)
      const moved = await client.move(path, uid, moveTo.path)
      to = { path: moveTo.path, uid: moved, made: moveTo.create }
    }
    await this.courier.done(change, to)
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

  private async catchUp(client: ImapClient, folder: FolderState) {
    const now = await client.openFolder(folder.path)
    if (folder.uidValidity !== now.uidValidity) {
      // New here, or renumbered: new mail from here on, and older mail back from here.
      if (folder.uidValidity !== null) this.courier.renumbered(folder)
      Object.assign(folder, {
        uidValidity: now.uidValidity,
        lastUid: Math.max(0, now.uidNext - 1),
        oldestUid: now.uidNext,
        backfilled: now.exists === 0,
      })
      return
    }
    const last = folder.lastUid ?? now.uidNext - 1
    if (now.uidNext > last + 1 && now.exists) {
      // "N:*" always includes the newest message, even an old one.
      const found = await client.search(`UID ${last + 1}:*`)
      const messages = await client.info(found.filter((uid) => uid > last))
      for (const message of messages.sort((a, b) => a.uid - b.uid)) {
        if (this.late) return void (this.more = true)
        await this.bringIn(client, folder, message, false)
        folder.lastUid = message.uid
        await this.courier.settle()
      }
    }
    await this.compare(client, folder)
  }

  /** Read, flagged and gone, for the newest messages kept from a folder. */
  private async compare(client: ImapClient, folder: FolderState) {
    const known = this.courier.known(folder)
    if (!known.length || this.late) return
    const lowest = Math.min(...known.map((message) => message.uid))
    const items = await client.info(await client.search(`UID ${lowest}:*`))
    const present = new Map(items.map((item) => [item.uid, item]))
    const changed: (Marks & { name: string })[] = []
    for (const message of known) {
      const item = present.get(message.uid)
      if (!item) this.miss(message.name, folder.path, message.uid)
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
          changed.push({ name: message.name, ...marks })
        }
      }
    }
    this.courier.marked(changed)
  }

  /* ------------------------------- Older mail ------------------------------- */

  private messagesLeft = 0

  /** A round at a time, a few from each folder, so every folder soon shows something. */
  private async bringOlder(client: ImapClient, folders: FolderState[]) {
    this.messagesLeft = this.courier.room
    for (let going = true; going;) {
      going = false
      for (const folder of folders) {
        if (folder.backfilled || folder.oldestUid === null) continue
        if (this.messagesLeft <= 0) return
        if (this.late) return void (this.more = true)
        await this.olderFrom(client, folder)
        going ||= !folder.backfilled
      }
    }
  }

  private async olderFrom(client: ImapClient, folder: FolderState) {
    await client.openFolder(folder.path)
    const count = Math.min(backfillBatch(folder.held), this.messagesLeft)
    const uids = await this.olderUids(client, folder.oldestUid!, count)
    if (!uids.length) folder.backfilled = true
    else {
      const messages = await client.info(uids)
      for (const message of messages.sort((a, b) => b.uid - a.uid)) {
        if (this.late) return void (this.more = true)
        await this.bringIn(client, folder, message, true)
        this.messagesLeft--
        folder.oldestUid = message.uid
        await this.courier.settle()
      }
      // Ones that were gone by the time they were asked about.
      folder.oldestUid = Math.min(...uids)
    }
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

  private async bringIn(client: ImapClient, folder: FolderState, info: Fetched, history: boolean) {
    const large = info.size > MAX_SOURCE
    const source = await client.source(info.uid, large ? START_OF_LARGE : undefined)
    if (!source) return
    const message = readMessage(source, this.host)
    const { uid, size } = info
    const marks = marksOf(info)
    folder.held++
    if (this.courier.movedHere(folder, message.messageId, uid, marks, this.missed)) return
    const added = await this.courier.add(folder, message, { uid, size, marks, history, large })
    if (added) this.fetched++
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

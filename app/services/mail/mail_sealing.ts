import { DateTime } from 'luxon'
import encryption from '@adonisjs/core/services/encryption'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import Attachment from '#models/mail/attachment'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import ProtonAccount from '#models/mail/proton_account'
import type User from '#models/user'
import { sqlTime, transact } from '#services/database'
import DefaultUserService from '#services/default_user_service'
import E2eeService, { E2eeError } from '#services/e2ee_service'
import LocalMailMode from '#services/local_mail_mode'
import { runInBackground } from '#services/mail/background'
import ContactsService from '#services/mail/contacts_service'
import MailSeal from '#services/mail/mail_seal'
import MailSyncService from '#services/mail/mail_sync_service'
import type { HybridSig } from '#shared/e2ee/hybrid_sig'
import { type ItemKeys, type MailPublicKey, mailKeyId, verifyMailKey } from '#shared/e2ee/mail'
import { toB64 } from '#shared/e2ee/bytes'
import { withoutContent } from '#proton/account'

export type EncryptionStatus = {
  /** Chats' keys can protect mail too: not with sign-in off, nor in the desktop app's own engine. */
  available: boolean
  /** The public key mail is sealed to, by its short name. Null: mail is kept as it is. */
  keyId: string | null
  /** Messages from before, still to be sealed. */
  left: number
}

/** Adding a mailbox whose mail was to be encrypted, before it is. */
export const NOT_ENCRYPTED = {
  code: 'E_MAIL_NOT_ENCRYPTED',
  error: 'Turn on encryption for your mail first.',
}

/**
 * A mailbox that this server would sign in to and read, without its owner
 * having picked that (`alwaysOn`). Private is what they get otherwise, so
 * whatever adds one has to say so. An app from before there was a choice
 * doesn't, and can't add any.
 */
export const NOT_CHOSEN = {
  code: 'E_MAIL_NOT_CHOSEN',
  error:
    'Choose first whether this mailbox is Private or Always on. If Chatter doesn’t ask you, update it.',
}

/** Messages sealed per background job, so other mail work runs in between. */
const AT_ONCE = 20

/** People whose older mail is being sealed. */
const working = new Set<number>()

/**
 * Turning on "stored encrypted" for someone's mail: takes their public key,
 * then seals what was here before it, in the background. From the moment
 * there's a key, everything new is sealed as it's saved (MailSeal).
 */
export default class MailSealing {
  static get available() {
    return !LocalMailMode.enabled && !DefaultUserService.isActive()
  }

  /** Whether adding a mailbox for this server to read needs its owner's word for it. */
  static mustChoose(alwaysOn: unknown) {
    return this.available && alwaysOn !== true
  }

  static async on(userId: number) {
    return Boolean(await MailSeal.keyOf(userId))
  }

  static async status(userId: number): Promise<EncryptionStatus> {
    if (!this.available) return { available: false, keyId: null, left: 0 }
    const row = await db.from('mail_keys').where('user_id', userId).first()
    if (!row) return { available: true, keyId: null, left: 0 }
    if (row.sealed_at) return { available: true, keyId: row.key_id, left: 0 }
    // Stopped halfway (the server restarted, say): it goes on.
    this.sealOlder(userId)
    const plain = await db
      .from('mail_messages')
      .where('user_id', userId)
      .whereNull('seal_key')
      .count('* as n')
      .first()
    return { available: true, keyId: row.key_id, left: Number(plain?.n ?? 0) }
  }

  /**
   * Takes someone's public key. It must be signed by their account's identity,
   * the one their chats use, so nobody at a borrowed session can have mail
   * sealed to a key of their own.
   *
   * A different key than before means their encryption was reset, and what's
   * sealed to the old one can't be opened by anyone. With `replace`, that mail
   * goes and is fetched again from their mail servers.
   */
  static async turnOn(
    user: User,
    input: { publicKey: MailPublicKey; signature: HybridSig; replace?: boolean }
  ) {
    if (!this.available) throw new E2eeError('Encrypted mail needs sign-in turned on.', 409)
    const identity = await E2eeService.identityOf(user.id)
    if (!identity) throw new E2eeError('Set up encryption first', 409)
    if (
      !verifyMailKey(identity.publicIdentity, String(user.id), input.publicKey, input.signature)
    ) {
      throw new E2eeError('That key isn’t signed by your account')
    }

    const keyId = mailKeyId(input.publicKey)
    const current = await MailSeal.keyOf(user.id)
    if (current?.id !== keyId) {
      if (current && !input.replace) {
        throw new E2eeError('Your mail is encrypted with an earlier key.', 409)
      }
      const now = sqlTime(DateTime.now())
      const row = {
        key_id: keyId,
        public_key: JSON.stringify(input.publicKey),
        sealed_at: null,
        updated_at: now,
      }
      if (current) {
        await db.from('mail_keys').where('user_id', user.id).update(row)
        await this.startOver(user.id)
      } else {
        await db.table('mail_keys').insert({ ...row, user_id: user.id, created_at: now })
      }
    }
    this.sealOlder(user.id)
    return this.status(user.id)
  }

  /** Mail nobody can open any more goes, and comes again from its mail servers. */
  private static async startOver(userId: number) {
    const accounts = await MailAccount.query().where('userId', userId)
    await transact(async (trx) => {
      await trx.from('mail_messages').where('user_id', userId).whereNotNull('seal_key').delete()
      await trx
        .from('mail_account_folders')
        .whereIn(
          'mail_account_id',
          accounts.map((account) => account.id)
        )
        .update({ last_uid: null, uid_validity: null, oldest_uid: null, backfilled: false })
    })
    for (const account of accounts) {
      runInBackground(`mail account ${account.id} again`, () => MailSyncService.sync(account))
    }
  }

  /* ------------------------------ What was here ----------------------------- */

  /** Seals everything from before there was a key, a few messages at a time. */
  static sealOlder(userId: number) {
    if (working.has(userId)) return
    working.add(userId)
    const next = () =>
      runInBackground(`sealing mail of user ${userId}`, async () => {
        let more = false
        try {
          more = await this.sealSome(userId)
        } finally {
          if (more) next()
          else working.delete(userId)
        }
      })
    next()
  }

  /** After a restart: whatever was still to be sealed. */
  static async resume() {
    if (!this.available) return
    const rows = await db.from('mail_keys').whereNull('sealed_at').select('user_id')
    for (const row of rows) this.sealOlder(Number(row.user_id))
  }

  /** One batch; true when there's more. */
  private static async sealSome(userId: number) {
    if (!(await MailSeal.keyOf(userId))) return false
    // SQLite would leave the old text in the file's freed space otherwise.
    const sqlite = db.connection().dialect.name !== 'mysql'
    if (sqlite) await db.rawQuery('PRAGMA secure_delete = ON')

    const plain = await Message.query()
      .where('userId', userId)
      .whereNull('sealKey')
      .orderBy('id', 'desc')
      .limit(AT_ONCE)
      .select('id')
    for (const { id } of plain) await this.sealStored(userId, id)
    if (plain.length === AT_ONCE) return true

    await this.sealPeople(userId)
    if (sqlite) await db.rawQuery('PRAGMA wal_checkpoint(TRUNCATE)')
    await db
      .from('mail_keys')
      .where('user_id', userId)
      .update({ sealed_at: sqlTime(DateTime.now()) })
    logger.info({ userId }, 'Stored mail is sealed')
    return false
  }

  /** A message that's about to be changed is sealed first, if it's still to be. */
  static async sealNow(message: Message) {
    if (message.sealKey || !(await this.on(message.userId))) return
    await this.sealStored(message.userId, message.id)
  }

  /** One stored message and its files, as they are. Doesn't count as a change to it. */
  private static async sealStored(userId: number, id: number) {
    const key = await MailSeal.keyOf(userId)
    if (!key) return
    const people = await transact(async (trx) => {
      const message = await Message.query({ client: trx })
        .where('id', id)
        .where('userId', userId)
        .whereNull('sealKey')
        .forUpdate()
        .first()
      if (!message) return []
      const keys: Required<ItemKeys> = { message: '', files: {} }
      const files = await Attachment.query({ client: trx }).where('messageId', id)
      for (const file of files) {
        if (file.sealKey) continue
        const fresh = MailSeal.newItem(key)
        const sealed = await MailSeal.sealedFile(file, fresh.item)
        await Attachment.query({ client: trx })
          .where('id', file.id)
          .update({ ...sealed, sealKey: fresh.sealKey, sealSalt: fresh.sealSalt })
        keys.files[file.id] = toB64(fresh.item)
      }
      const fresh = MailSeal.newItem(key)
      keys.message = toB64(fresh.item)
      const sealed = await MailSeal.sealedRow(userId, message, fresh.item)
      await Message.query({ client: trx })
        .where('id', id)
        .update({
          ...sealed,
          // Lists are JSON in their columns (Message).
          to: '[]',
          cc: '[]',
          bcc: '[]',
          replyTo: '[]',
          threadKey: MailSeal.hash(userId, message.threadKey ?? null),
          sealKey: fresh.sealKey,
          sealSalt: fresh.sealSalt,
          // One that's waiting to go out still has to open then.
          releasedKeys:
            message.folder === 'scheduled'
              ? encryption.encrypt(keys, undefined, 'mail-release')
              : null,
        })
      return message.folder === 'sent' ? [...message.to, ...message.cc, ...message.bcc] : []
    })
    await ContactsService.recordHashed(userId, people)
  }

  /**
   * What else mail left here: addresses gathered from it (whom they wrote to
   * and who got a vacation reply stay, as hashes), and the Proton bridge's list
   * of each message's subject and people.
   */
  private static async sealPeople(userId: number) {
    await db
      .from('mail_contacts')
      .where('user_id', userId)
      .whereNot('address', 'like', 'h:%')
      .delete()
    const replies = await db
      .from('mail_vacation_replies')
      .where('user_id', userId)
      .whereNot('address', 'like', 'h:%')
    for (const reply of replies) {
      await db
        .from('mail_vacation_replies')
        .where('id', reply.id)
        .update({ address: MailSeal.hash(userId, reply.address) })
    }
    for (const account of await ProtonAccount.query().where('userId', userId)) {
      account.state = withoutContent(account.state)
      await account.save()
    }
  }
}

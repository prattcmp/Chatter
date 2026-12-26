/**
 * Mail the server keeps but can't read: it's opened here, on the device, with
 * the keys that also protect chats (shared/e2ee/mail.ts, lib/e2ee/client.ts).
 *
 * The calls in lib/mail.ts pass what the server answers through `openReply`,
 * so the rest of the Email tab sees messages as it always has. When the
 * server has to read one message to do something with it (send a draft, say),
 * the call gets that message's own keys to send along (`withItemKeys`).
 */
import { watch } from 'vue'
import type { Address } from '@shared/mail/addresses'
import type { Folder } from '@shared/mail/folders'
import type { SealedFile, SealedMessage, SealedSummary } from '@shared/mail/sealed'
import { type Bytes, toB64 } from '@shared/e2ee/bytes'
import {
  type ItemKeys,
  type Seal,
  type SealedBody,
  type SealedHead,
  type SealedMeta,
  type SealedText,
  itemKey,
  openBatchKey,
  openBytes,
  openJson,
} from '@shared/e2ee/mail'
import { useE2ee } from '~/composables/use_e2ee'
import { appState as app } from '~/lib/app_state'
import { fetchFile } from '~/lib/download'
import { mailKeysOf } from '~/lib/e2ee/client'
import {
  type EncryptionStatus,
  deviceMailboxes,
  encryption,
  mailKeys,
  mailLock,
  setEncryption,
} from '~/mail/lib/encryption_state'
import { ApiError, request } from '~/mail/lib/http'

const { client, status: keysStatus, open } = useE2ee()
const keys = mailKeys
let keysFor: number | null = null

/** Looks for this device's keys, if mail needs them. Never throws. */
export async function loadMailKeys() {
  const user = app.user?.id
  if (!user || !encryption.keyId) return
  if (keysFor === user && keys.value) return
  const found = await mailKeysOf(user, client.value).catch(() => null)
  if (app.user?.id !== user) return
  keysFor = user
  keys.value = found
}

/** Gets the encryption client ready, for the gate that unlocks it. */
export async function openKeysHere() {
  const user = app.user
  if (user) await open(user).catch(() => undefined)
}

function forget() {
  keys.value = null
  keysFor = null
  batches.clear()
  known.clear()
  fileInfo.clear()
  forgetTrustedSenders()
}

// Unlocked (or set up, or reset) here, in this tab or another: the keys to use now.
watch(keysStatus, (now) => {
  if (now !== 'ready') return
  forget()
  void loadMailKeys()
})
watch(
  () => app.user?.id,
  () => {
    forget()
    setEncryption(undefined)
  }
)

/**
 * Has the server keep this account's mail encrypted from now on, and seal
 * what it has. This browser's keys must be unlocked. `replace`: they were
 * reset, so the mail sealed to the old ones is fetched again.
 */
export async function turnOnEncryption(options: { replace?: boolean } = {}) {
  await openKeysHere()
  if (!client.value || keysStatus.value !== 'ready') {
    throw new Error('Unlock your encryption keys first.')
  }
  const reply = await request<{ encryption: EncryptionStatus }>('PUT', '/api/mail/encryption', {
    ...client.value.mailKeyRegistration(),
    ...options,
  })
  setEncryption(reply.encryption)
  forget()
  await loadMailKeys()
}

export async function refreshEncryption() {
  const reply = await request<{ encryption: EncryptionStatus }>('GET', '/api/mail/encryption')
  setEncryption(reply.encryption)
}

/* ---------------------------------- Opening --------------------------------- */

/** Batch keys worked out already: messages filed together share one. */
const batches = new Map<string, Bytes>()
const MOST_BATCHES = 500

function keyFor(seal: Seal) {
  if (!keys.value) throw new Error('Locked')
  let batch = batches.get(seal.key)
  if (!batch) {
    batch = openBatchKey(keys.value, seal.key)
    batches.set(seal.key, batch)
    if (batches.size > MOST_BATCHES) batches.delete(batches.keys().next().value!)
  }
  return itemKey(batch, seal.salt)
}

/** The keys of messages opened here, by id. `whole`: its files' too. */
const known = new Map<number, { message: string; files: Record<string, string>; whole: boolean }>()
const MOST_KNOWN = 5000

function remember(id: number, item: Bytes, files: Record<string, string> | null) {
  known.delete(id)
  known.set(id, { message: toB64(item), files: files ?? {}, whole: files !== null })
  if (known.size > MOST_KNOWN) known.delete(known.keys().next().value!)
}

type Sealed<S> = { id: number; subject: string; sealed?: S }

/** What a message says when it can't be opened here. */
const unreadable = () => ({
  subject: keys.value ? 'This message can’t be opened' : 'Encrypted message',
  snippet: '',
})

/** A message in a list. */
async function openSummary<M extends Sealed<SealedSummary>>(raw: M): Promise<M> {
  if (!raw?.sealed) return raw
  const { sealed, ...rest } = raw
  try {
    const item = keyFor(sealed)
    const head = await openJson<SealedHead>(item, 'head', sealed.head)
    if (!known.get(raw.id)?.whole) remember(raw.id, item, null)
    const { from, to, subject, snippet } = head
    return { ...rest, from, to, subject, snippet } as unknown as M
  } catch {
    return { ...rest, ...unreadable() } as unknown as M
  }
}

type FileSource = { filename: string; contentType: string; size: number; contentId: string | null }

/** What a message says, all of it, straight from its sealed parts. */
export type OpenedParts = {
  id: number
  /** Changes with what the message says. */
  salt: string
  folder: Folder
  date: string
  mailAccountId: number | null
  head: SealedHead
  text: SealedText
  body: SealedBody
  files: Awaited<ReturnType<typeof openFile>>[]
}

export async function openedParts(id: number): Promise<OpenedParts> {
  type Whole = Sealed<SealedMessage> & Pick<OpenedParts, 'folder' | 'date' | 'mailAccountId'>
  const { message } = await request<{ message: Whole }>('GET', `/api/mail/messages/${id}?peek=1`)
  if (!message.sealed) throw new Error('This message isn’t encrypted yet. Try again in a moment.')
  const { sealed, folder, date, mailAccountId } = message
  const item = keyFor(sealed)
  const [head, text, body, files] = await Promise.all([
    openJson<SealedHead>(item, 'head', sealed.head),
    openJson<SealedText>(item, 'text', sealed.text),
    openJson<SealedBody>(item, 'body', sealed.body),
    Promise.all(sealed.files.map(openFile)),
  ])
  const { salt } = sealed
  return { id, salt, folder, date, mailAccountId: mailAccountId ?? null, head, text, body, files }
}

export const openedFileContent = (file: { id: number; item: Bytes }) =>
  fileContent(file.id, file.item)

/** Files opened lately, so opening the same message again doesn't fetch them again. */
const fileInfo = new Map<number, FileSource & { item: Bytes }>()

async function openFile(file: SealedFile) {
  const item = keyFor(file.sealed)
  const meta = await openJson<SealedMeta>(item, 'meta', file.sealed.meta)
  const info = { ...meta, size: file.size, item }
  fileInfo.set(file.id, info)
  return { id: file.id, ...info }
}

async function fileContent(id: number, item: Bytes) {
  const blob = await fetchFile(`/api/mail/attachments/${id}`)
  return openBytes(item, 'file', new Uint8Array(await blob.arrayBuffer()))
}

export type Pictures = 'always' | 'trusted' | 'never'

/** The senders whose pictures are always shown, asked for once. */
let trusted: Promise<Set<string>> | null = null
export function forgetTrustedSenders() {
  trusted = null
}
function trustedSenders() {
  trusted ??= request<{ senders: string[] }>('GET', '/api/mail/trusted-senders').then(
    (reply) => new Set(reply.senders.map((sender) => sender.toLowerCase())),
    () => {
      trusted = null
      return new Set<string>()
    }
  )
  return trusted
}

/**
 * A whole message: its text, its cleaned HTML with the pictures that came
 * with it, its invite and its files. `kept`: with only what's here already
 * (mail the iPhone fetched ahead), asking the server for nothing.
 */
async function openWhole<M extends Sealed<SealedMessage> & Record<string, any>>(
  raw: M,
  options: { pictures?: Pictures; kept?: boolean } = {}
): Promise<M> {
  if (!raw?.sealed) return raw
  const { sealed, inviteResponse, ...rest } = raw
  const thread = await openAll(raw.thread as Sealed<SealedSummary>[] | undefined)
  try {
    const item = keyFor(sealed)
    const [head, { text }, body, files, present] = await Promise.all([
      openJson<SealedHead>(item, 'head', sealed.head),
      openJson<SealedText>(item, 'text', sealed.text),
      openJson<SealedBody>(item, 'body', sealed.body),
      Promise.all(sealed.files.map(openFile)),
      // The HTML cleaner and the calendar reader: only for mail that's opened here.
      import('@shared/mail/present'),
    ])
    remember(raw.id, item, Object.fromEntries(files.map((file) => [file.id, toB64(file.item)])))

    const draft = raw.folder === 'drafts'
    const inside = draft || options.kept ? [] : present.shownInside(files)
    const contents = new Map(
      await Promise.all(
        inside.map(
          async (file) =>
            [file.id, await fileContent(file.id, file.item).catch(() => null)] as const
        )
      )
    )

    const trustedNow = head.from && body.html && !options.kept ? await trustedSenders() : null
    const senderTrusted = Boolean(trustedNow?.has(head.from!.address.toLowerCase()))
    const pictures = options.pictures ?? 'trusted'
    const show = pictures === 'always' || (pictures === 'trusted' && senderTrusted)
    const remoteImages =
      show && body.html && !draft && !options.kept ? await picturesFor(body.html) : undefined

    const { from, to, cc, bcc, subject, snippet } = head
    return {
      ...rest,
      from,
      to,
      subject,
      snippet,
      ...present.presentMessage(
        {
          folder: raw.folder,
          previousFolder: raw.previousFolder,
          inviteResponse: inviteResponse ?? null,
          cc,
          bcc,
          textBody: text,
          htmlBody: body.html,
          replyTo: body.replyTo,
          inReplyTo: body.inReplyTo,
          listUnsubscribe: body.listUnsubscribe,
          // One click is a request the server makes: not for mail it never opens.
          listUnsubscribePost:
            body.listUnsubscribePost && !deviceMailboxes.value.has(raw.mailAccountId),
        },
        files.map((file) => ({ ...file, content: contents.get(file.id) ?? null })),
        { remoteImages }
      ),
      senderTrusted,
      ...(thread && { thread }),
    } as unknown as M
  } catch (error) {
    console.warn('A message did not open', error)
    return { ...rest, ...unreadable(), ...(thread && { thread }) } as unknown as M
  }
}

/** Pictures from elsewhere, fetched by the server so the sender doesn't see this device. */
async function picturesFor(html: string) {
  const { remoteImageUrls } = await import('@shared/mail/message_html')
  const urls = remoteImageUrls(html)
    .filter((url) => url.length <= 8000)
    .slice(0, 60)
  if (!urls.length) return new Map<string, string>()
  const reply = await request<{ images: Record<string, string> }>('POST', '/api/mail/images', {
    urls,
  }).catch(() => ({ images: {} }))
  return new Map(Object.entries(reply.images))
}

const openAll = <M extends Sealed<SealedSummary>>(list: M[] | undefined) =>
  list && Promise.all(list.map(openSummary))

/** Opens whatever is sealed in an answer from the server: `message` or `messages`. */
export async function openReply<T>(
  reply: T,
  options: { pictures?: Pictures; kept?: boolean } = {}
): Promise<T> {
  const out: any = reply && typeof reply === 'object' ? { ...reply } : reply
  if (out?.message?.sealed) {
    out.message =
      'body' in out.message.sealed
        ? await openWhole(out.message, options)
        : await openSummary(out.message)
  }
  if (Array.isArray(out?.messages)) out.messages = await openAll(out.messages)
  return out
}

/** Messages with their text, for searching on the device or trying a rule. */
export async function openWithText<
  M extends Sealed<SealedSummary> & { cc?: Address[]; bcc?: Address[]; text?: string },
>(list: M[]) {
  return Promise.all(
    list.map(async (raw) => {
      if (!raw.sealed) return raw
      const { sealed, ...rest } = raw
      const item = keyFor(sealed)
      const [head, { text }] = await Promise.all([
        openJson<SealedHead>(item, 'head', sealed.head),
        openJson<SealedText>(item, 'text', sealed.text!),
      ])
      return { ...rest, ...head, text } as unknown as M
    })
  )
}

/* ------------------------ Keys for the server to use once ------------------------ */

/** The keys to one message (and its files), asking the server for it if it wasn't opened here. */
async function keysOf(id: number, files: boolean, again: boolean): Promise<ItemKeys | undefined> {
  const have = known.get(id)
  if (!have || again || (files && !have.whole)) {
    const { message } = await request<{ message: Sealed<SealedMessage> }>(
      'GET',
      `/api/mail/messages/${id}?peek=1`
    )
    if (!message.sealed) return undefined
    const opened = await Promise.all(message.sealed.files.map(openFile))
    remember(
      id,
      keyFor(message.sealed),
      Object.fromEntries(opened.map((file) => [file.id, toB64(file.item)]))
    )
  }
  const { message, files: its } = known.get(id)!
  return { message, ...(files && { files: its }) }
}

/**
 * Does something with a message on the server that it has to read it for,
 * with that message's keys. If they turn out to be old (it was sealed again
 * meanwhile), once more with the new ones.
 */
export async function withItemKeys<T>(
  id: number,
  options: { files: boolean },
  work: (keys: ItemKeys | undefined) => Promise<T>
): Promise<T> {
  if (mailLock.value === 'off' || id < 0) return work(undefined)
  try {
    return await work(await keysOf(id, options.files, false))
  } catch (error) {
    if (!(error instanceof ApiError && error.body?.code === 'E_MAIL_SEALED')) throw error
    return work(await keysOf(id, options.files, true))
  }
}

/** A file just added to a draft: its key is needed to send it. */
export function rememberFile(
  draftId: number,
  file: { id: number; size: number; filename: string; contentType: string },
  sealed: Seal | null | undefined
) {
  if (!sealed) return
  const item = keyFor(sealed)
  const { filename, contentType, size } = file
  fileInfo.set(file.id, { filename, contentType, size, contentId: null, item })
  const draft = known.get(draftId)
  if (draft) draft.files[file.id] = toB64(item)
}

/** A file from the server, opened if it's sealed. */
export async function openedFile(id: number): Promise<Blob | null> {
  const info = fileInfo.get(id)
  if (!info) return null
  const content = await fileContent(id, info.item)
  return new Blob([content], { type: info.contentType || 'application/octet-stream' })
}

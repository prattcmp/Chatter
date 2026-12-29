/**
 * Videos being sent or downloaded, for the whole app session. Each takes a
 * while (re-encoding, then many parts), so it lives here rather than in a
 * bubble: its status survives scrolling and switching chats, and the long
 * parts run outside the chat lock so texts still come and go meanwhile.
 */
import { computed, markRaw, reactive, watch } from 'vue'
import { newRef } from '@shared/chat/protocol'
import type { OutgoingVideo, Recipient, VideoUpload } from '@shared/chat/client'
import type { Retention } from '@shared/chat/protocol'
import { addBackgroundWork, useChat } from '~/composables/use_chat'
import { OfflineError } from '~/lib/http'
import { type VideoFile, VideoError, prepareVideo } from '~/lib/videos'

export type VideoStage = 'preparing' | 'encrypting' | 'sending' | 'downloading' | 'failed'

export type VideoJob = {
  /** `chatId/memberId/ref`, as bubbles look it up. */
  key: string
  kind: 'send' | 'fetch'
  chatId: string
  memberId: string
  ref: string
  stage: VideoStage
  /** 0 to 1 while preparing. */
  progress: number
  /** Parts done while sending or downloading. */
  done: number
  total: number
  /** What went wrong, for "Tap to retry". */
  error: string | null
  /* Ours only: */
  caption: string
  ttl: Retention
  sentAt: string
  /** The still, once it's been made. */
  poster: string | null
  width: number
  height: number
  duration: number
  /* Not watched (they're big, or not plain data): */
  file: VideoFile | null
  video: OutgoingVideo | null
  upload: VideoUpload | null
  controller: AbortController
  /** A chat still to be started for it: until then `chatId` is ''. */
  draft: DraftTarget | null
}

/** Who a video starts a new chat with, as the draft has them. */
export type DraftTarget = {
  recipients: Recipient[]
  name: string | null
  chatRetention?: Retention
  /** Once the chat exists (to open it). */
  onStarted?: (chatId: string) => void
}

/** What's happening, in words: for the bubble, or `short` for the chat list. */
export function statusOf(job: VideoJob, short = false) {
  const parts = job.total ? ` ${Math.min(job.done, job.total)} of ${job.total}` : ''
  switch (job.stage) {
    case 'preparing':
      return `Preparing video… ${Math.floor(job.progress * 100)}%`
    case 'encrypting':
      return short ? 'Sending video…' : 'Encrypting…'
    case 'sending':
      return `${short ? 'Sending video' : 'Sending'}…${parts}`
    case 'downloading':
      return `Downloading…${parts}`
    case 'failed':
      return short ? 'Video not sent' : `${job.error ?? ''} Tap to retry.`.trim()
  }
}

/** By key. Each job is reactive itself, so bubbles follow its progress. */
const jobs = reactive(new Map<string, VideoJob>())
const keyOf = (chatId: string, memberId: string, ref: string) => `${chatId}/${memberId}/${ref}`
const raw = <T extends object | null>(value: T): T => (value ? markRaw(value) : value)

const active = computed(() => [...jobs.values()].some((job) => job.stage !== 'failed'))

/** Leaving the page would stop a video halfway: ask first. */
window.addEventListener('beforeunload', (event) => {
  if (active.value) event.preventDefault()
})

function newJob(
  fields: Pick<VideoJob, 'kind' | 'chatId' | 'memberId' | 'ref'> & Partial<VideoJob>
) {
  const job = reactive<VideoJob>({
    key: keyOf(fields.chatId, fields.memberId, fields.ref),
    stage: fields.kind === 'send' ? 'preparing' : 'downloading',
    progress: 0,
    done: 0,
    total: 0,
    error: null,
    caption: '',
    ttl: null,
    sentAt: new Date().toISOString(),
    poster: null,
    width: 16,
    height: 9,
    duration: 0,
    video: null,
    upload: null,
    ...fields,
    file: raw(fields.file ?? null),
    draft: raw(fields.draft ?? null),
    controller: markRaw(new AbortController()),
  })
  jobs.set(job.key, job)
  return job
}

function reason(error: unknown, what: 'send' | 'get') {
  if (error instanceof VideoError) return error.message
  if (error instanceof OfflineError || !navigator.onLine) return "You're offline."
  const code = (error as { body?: { error?: string } })?.body?.error
  if (code === 'full') return 'Your encrypted storage is full. Delete some videos or chats.'
  if (code === 'too_many_passes') return "You've sent a lot today. Please try again tomorrow."
  if (code === 'storage_full') return "Chatter's server is out of space right now. Try again later."
  if (code === 'storage_quota') {
    return "You've uploaded a lot from this network today. Please try again tomorrow."
  }
  return what === 'send' ? "Couldn't send the video." : "Couldn't get the video."
}

const { chat, run, version } = useChat()

/* --------------------------------- Sending -------------------------------- */

/**
 * Sends a video: re-encodes it here (which also strips its metadata),
 * starts it with one pass, uploads its parts, then tells the chat. It
 * shows as a bubble with its progress the whole time.
 *
 * To a draft, the chat is only started once the video is ready, so a
 * file that can't be re-encoded leaves no empty chat behind; nobody hears
 * of it until the video is sent with the invitation.
 */
function send(to: string | DraftTarget, file: VideoFile, caption: string, ttl: Retention) {
  const draft = typeof to === 'string' ? null : to
  const chatId = typeof to === 'string' ? to : ''
  const memberId = chatId ? (chat.value?.record(chatId).selfId ?? '') : ''
  const job = newJob({ kind: 'send', chatId, memberId, ref: newRef(), caption, ttl, file, draft })
  void sending(job)
}

/** Starts the draft's chat, and files the job under it. */
async function startChat(job: VideoJob, draft: DraftTarget) {
  const { recipients, name, chatRetention } = draft
  const chatId = await run((client) =>
    client.start(recipients, name, job.caption, {
      video: true,
      retention: job.ttl,
      chatRetention,
    })
  )
  jobs.delete(job.key)
  job.chatId = chatId
  job.memberId = chat.value?.record(chatId).selfId ?? ''
  job.key = keyOf(chatId, job.memberId, job.ref)
  job.draft = null
  jobs.set(job.key, job)
  draft.onStarted?.(chatId)
}

async function sending(job: VideoJob) {
  const { signal } = job.controller
  job.error = null
  try {
    if (!job.video) {
      job.stage = 'preparing'
      job.progress = 0
      const video = await prepareVideo(job.file!, (fraction) => (job.progress = fraction), signal)
      job.video = raw(video)
      job.file = null // not needed again
      job.poster = URL.createObjectURL(new Blob([video.poster as BlobPart], { type: 'image/jpeg' }))
      Object.assign(job, { width: video.width, height: video.height, duration: video.duration })
    }
    if (!job.upload) {
      job.stage = 'encrypting'
      if (job.draft) await startChat(job, job.draft)
      signal.throwIfAborted()
      const video = job.video
      const upload = await run((client) =>
        client.reserveVideo(job.chatId, video, job.caption, job.ref, job.ttl)
      )
      job.upload = raw(upload)
    }
    signal.throwIfAborted()
    job.stage = 'sending'
    const client = chat.value
    if (!client) throw new Error('Your chats are still loading.')
    const upload = job.upload
    await client.uploadVideo(upload, (done, total) => Object.assign(job, { done, total }), signal)
    signal.throwIfAborted()
    await run((c) => c.sendVideo(upload))
    finish(job)
  } catch (error) {
    if (signal.aborted) return
    console.warn('Video not sent', error)
    job.stage = 'failed'
    job.error = reason(error, 'send')
    // A file that can't be re-encoded won't do better next time.
    if (error instanceof VideoError && !job.video) job.file = null
  }
}

/* ------------------------------- Downloading ------------------------------ */

/** Downloads someone's video into our vault, part by part. */
function download(chatId: string, memberId: string, ref: string) {
  const existing = jobs.get(keyOf(chatId, memberId, ref))
  if (existing && existing.stage !== 'failed') return
  return downloading(existing ?? newJob({ kind: 'fetch', chatId, memberId, ref }))
}

async function downloading(job: VideoJob) {
  const { signal } = job.controller
  job.stage = 'downloading'
  job.error = null
  try {
    const client = chat.value
    if (!client) throw new Error('Your chats are still loading.')
    const outcome = await client.downloadVideo(
      job.chatId,
      job.memberId,
      job.ref,
      (done, total) => Object.assign(job, { done, total }),
      signal
    )
    await run((c) => c.finishVideo(job.chatId, job.memberId, job.ref, outcome))
    finish(job)
  } catch (error) {
    if (signal.aborted) return
    console.warn('Video not fetched', error)
    job.stage = 'failed'
    job.error = reason(error, 'get')
  }
}

/* --------------------------------- Shared --------------------------------- */

function finish(job: VideoJob) {
  if (job.poster) URL.revokeObjectURL(job.poster)
  jobs.delete(job.key)
}

/** Tries a failed video again, from where it stopped. */
function retry(key: string) {
  const job = jobs.get(key)
  if (!job || job.stage !== 'failed') return
  if (job.kind === 'fetch') return void downloading(job)
  if (!job.video && !job.file) return finish(job) // nothing left to send
  job.controller = markRaw(new AbortController())
  void sending(job)
}

/** Stops sending a video. What's up already expires by itself. */
function cancel(key: string) {
  const job = jobs.get(key)
  if (!job) return
  job.controller.abort()
  finish(job)
}

/** Videos our setting says to fetch by themselves, one at a time. */
let fetching = false
async function fetchWaiting() {
  if (fetching || !chat.value) return
  fetching = true
  try {
    for (;;) {
      const next = chat.value
        ?.videosToFetch()
        .find((m) => !jobs.has(keyOf(m.payload.chatId, m.memberId, m.payload.ref)))
      if (!next) break
      await download(next.payload.chatId, next.memberId, next.payload.ref)
    }
  } finally {
    fetching = false
  }
}
watch([chat, version], () => void fetchWaiting())

// Back online, or back in the app: carry on with what stopped.
const resume = () => {
  for (const job of jobs.values()) {
    if (job.stage === 'failed' && job.error === "You're offline.") retry(job.key)
  }
}
window.addEventListener('online', resume)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') resume()
})

/** Settles once no video is on its way (or stuck, waiting for a retry). */
function idle() {
  if (!active.value) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const stop = watch(active, (busy) => {
      if (busy) return
      stop()
      resolve()
    })
  })
}
// In the iOS app, leaving it doesn't stop a video halfway while iOS allows.
addBackgroundWork(idle)

export function useVideoJobs() {
  return {
    jobs,
    active,
    keyOf,
    send,
    download: (chatId: string, memberId: string, ref: string) =>
      void download(chatId, memberId, ref),
    retry,
    cancel,
  }
}

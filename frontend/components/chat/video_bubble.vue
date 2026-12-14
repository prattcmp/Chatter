<script lang="ts">
import type { ImageState } from '@shared/chat/client'

/**
 * A video in the chat. 'waiting': not decided yet (being fetched, or the
 * chat isn't accepted). 'sending': ours, still on its way (see the job).
 */
export type BubbleVideo = {
  chatId: string
  state: ImageState | 'waiting' | 'sending'
  width: number
  height: number
  duration: number
  bytes: number
}
</script>

<script setup lang="ts">
/**
 * One video: asked about, on its way (with its progress), ready to play,
 * or a note that it wasn't kept.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Download, Film, LoaderCircle, Play, RotateCw, VideoOff, X } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { useChat } from '~/composables/use_chat'
import { statusOf, useVideoJobs } from '~/composables/use_video_jobs'
import { formatBytes, formatDuration, saveVideo } from '~/lib/videos'
import { button, iconButton } from '~/styles'

const props = defineProps<{
  video: BubbleVideo
  memberId: string
  messageRef: string
  sentAt: string
  mine: boolean
}>()

const { chat, run } = useChat()
const videoJobs = useVideoJobs()
const key = computed(() => videoJobs.keyOf(props.video.chatId, props.memberId, props.messageRef))
const job = computed(() => videoJobs.jobs.get(key.value) ?? null)

/** The still, decrypted, as a URL only this page can open. */
const posterUrl = ref<string | null>(null)
const busy = ref(false)

const poster = computed(() => job.value?.poster ?? posterUrl.value)
const length = computed(() => formatDuration(job.value?.duration || props.video.duration))
const ratio = computed(() => {
  const { width, height } = job.value?.poster ? job.value : props.video
  return `${width} / ${height}`
})

async function loadPoster() {
  if (props.video.state !== 'saved' || posterUrl.value || !chat.value) return
  try {
    const bytes = await chat.value.loadPoster(props.video.chatId, props.memberId, props.messageRef)
    if (bytes) {
      posterUrl.value = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' }))
    }
  } catch {
    // The play button still works without it.
  }
}
watch(() => props.video.state, loadPoster, { immediate: true })

/** What's happening, in words, for the bubble and screen readers. */
const status = computed(() => job.value && statusOf(job.value))
/** 0 to 1, for the ring. */
const fraction = computed(() => {
  const current = job.value
  if (!current) return 0
  if (current.stage === 'preparing') return current.progress
  if (current.stage === 'encrypting') return 0
  return current.total ? current.done / current.total : 0
})
const RING = 2 * Math.PI * 16

async function download() {
  videoJobs.download(props.video.chatId, props.memberId, props.messageRef)
}

async function decline() {
  busy.value = true
  try {
    await run((client) => client.declineVideo(props.video.chatId, props.memberId, props.messageRef))
  } catch {
    toast.error("Couldn't save that. Please try again.")
  } finally {
    busy.value = false
  }
}

/* --------------------------------- Playing -------------------------------- */

const playing = ref(false)
const playUrl = ref<string | null>(null)
const playBlob = ref<Blob | null>(null)
/** Reading it back from the vault: parts done, of how many. */
const opening = ref<{ done: number; total: number } | null>(null)
const playFailed = ref(false)
const viewer = ref<HTMLElement | null>(null)
let stopOpening: AbortController | null = null

async function play() {
  playing.value = true
  await nextTick()
  viewer.value?.focus()
  if (playUrl.value || opening.value || !chat.value) return
  playFailed.value = false
  stopOpening = new AbortController()
  opening.value = { done: 0, total: 0 }
  try {
    const found = await chat.value.loadVideo(
      props.video.chatId,
      props.memberId,
      props.messageRef,
      (done, total) => (opening.value = { done, total }),
      stopOpening.signal
    )
    if (!found) throw new Error('Missing')
    playBlob.value = new Blob(found.chunks as BlobPart[], { type: found.mime })
    playUrl.value = URL.createObjectURL(playBlob.value)
  } catch {
    if (!stopOpening?.signal.aborted) playFailed.value = true
  } finally {
    opening.value = null
  }
}

function close() {
  playing.value = false
  stopOpening?.abort()
}

function release() {
  stopOpening?.abort()
  if (posterUrl.value) URL.revokeObjectURL(posterUrl.value)
  if (playUrl.value) URL.revokeObjectURL(playUrl.value)
  posterUrl.value = playUrl.value = null
  playBlob.value = null
}
onBeforeUnmount(release)

async function save() {
  if (!playBlob.value) return
  try {
    const result = await saveVideo(playBlob.value, props.sentAt)
    if (result === 'photos') toast.success('Saved to Photos.')
    else if (result === 'denied')
      toast.error("Allow Chatter to add photos in your iPhone's Settings.")
  } catch {
    toast.error("Couldn't save the video. Please try again.")
  }
}

const notice = computed(
  () =>
    ({
      blocked: 'Video blocked',
      declined: 'Video declined',
      lost: 'This video is no longer available',
    })[props.video.state as string] ?? null
)
</script>

<template>
  <p
    v-if="notice && !job"
    class="inline-flex items-center gap-1.5 rounded-[16px] border border-dashed border-line-2 px-3 py-2 text-[13px] text-muted"
    data-testid="video-notice"
  >
    <VideoOff :size="14" /> {{ notice }}
  </p>
  <div
    v-else
    class="relative w-[min(280px,70vw)] overflow-hidden rounded-[16px] border border-line bg-black"
    :style="{ aspectRatio: ratio, maxHeight: '360px', minHeight: '140px' }"
    data-testid="video"
  >
    <img
      v-if="poster"
      :src="poster"
      alt=""
      :class="['absolute inset-0 size-full object-cover', job && 'opacity-50']"
    />

    <!-- On its way: progress, and Cancel or Retry. -->
    <div
      v-if="job"
      class="absolute inset-0 flex flex-col items-center justify-center gap-2 p-3 text-center text-white"
    >
      <button
        v-if="job.stage === 'failed'"
        type="button"
        class="grid size-11 place-items-center rounded-full bg-black/60"
        aria-label="Try again"
        data-testid="video-retry"
        @click="videoJobs.retry(key)"
      >
        <RotateCw :size="20" />
      </button>
      <svg v-else viewBox="0 0 36 36" class="size-11 -rotate-90" aria-hidden="true">
        <circle
          cx="18"
          cy="18"
          r="16"
          fill="rgb(0 0 0 / 0.55)"
          stroke="rgb(255 255 255 / 0.25)"
          stroke-width="3"
        />
        <circle
          v-if="fraction > 0"
          cx="18"
          cy="18"
          r="16"
          fill="none"
          stroke="white"
          stroke-width="3"
          stroke-linecap="round"
          :stroke-dasharray="`${RING * fraction} ${RING}`"
        />
        <circle
          v-else
          cx="18"
          cy="18"
          r="16"
          fill="none"
          stroke="white"
          stroke-width="3"
          stroke-linecap="round"
          :stroke-dasharray="`${RING / 4} ${RING}`"
          class="origin-center animate-spin"
        />
      </svg>
      <p
        class="rounded-full bg-black/60 px-2.5 py-1 text-[12.5px] font-medium"
        role="status"
        aria-live="polite"
        data-testid="video-status"
      >
        {{ status }}
      </p>
    </div>
    <button
      v-if="job?.kind === 'send'"
      type="button"
      :class="[
        iconButton,
        'absolute top-2 right-2 size-7 border-white/20 bg-black/50 text-white hover:text-white',
      ]"
      aria-label="Cancel sending"
      title="Cancel"
      data-testid="video-cancel"
      @click="videoJobs.cancel(key)"
    >
      <X :size="14" />
    </button>

    <!-- Ready: play it. -->
    <button
      v-else-if="!job && video.state === 'saved'"
      type="button"
      class="absolute inset-0 grid place-items-center text-white"
      :aria-label="`Play video, ${length}`"
      data-testid="video-play"
      @click="play"
    >
      <span class="grid size-12 place-items-center rounded-full bg-black/55">
        <Play :size="22" class="translate-x-px" />
      </span>
    </button>

    <!-- Asked about first, by the person's setting. -->
    <div
      v-else-if="!job && video.state === 'ask'"
      class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-card p-3 text-center"
      data-testid="video-ask"
    >
      <p class="flex items-center gap-1.5 text-[13px] text-muted">
        <Film :size="14" /> Video ({{ length }}, {{ formatBytes(video.bytes) }})
      </p>
      <div class="flex flex-wrap justify-center gap-1.5">
        <button
          type="button"
          :class="button({ size: 'sm' })"
          :disabled="busy"
          data-testid="video-download"
          @click="download"
        >
          Download video
        </button>
        <button
          type="button"
          :class="button({ variant: 'ghost', size: 'sm' })"
          :disabled="busy"
          data-testid="video-decline"
          @click="decline"
        >
          Decline
        </button>
      </div>
    </div>

    <div
      v-else-if="!job"
      class="absolute inset-0 grid place-items-center bg-card text-subtle"
      aria-label="Loading video"
      role="img"
    >
      <LoaderCircle :size="20" class="animate-spin" />
    </div>

    <span
      v-if="!job && video.state === 'saved'"
      class="pointer-events-none absolute bottom-1.5 left-1.5 rounded-full bg-black/65 px-1.5 py-0.5 text-[11px] font-medium text-white"
    >
      {{ length }}
    </span>
  </div>

  <Teleport to="body">
    <div
      v-if="playing"
      ref="viewer"
      class="fixed inset-0 z-50 flex flex-col bg-black/90 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
      role="dialog"
      aria-modal="true"
      aria-label="Video"
      data-testid="video-viewer"
      tabindex="-1"
      @keydown.esc="close"
    >
      <div class="flex justify-end gap-2 p-3">
        <button
          v-if="playUrl"
          type="button"
          :class="[iconButton, 'border-white/20 bg-black/40 text-white hover:text-white']"
          aria-label="Save video"
          title="Save video"
          data-testid="video-save"
          @click="save"
        >
          <Download :size="17" />
        </button>
        <button
          type="button"
          :class="[iconButton, 'border-white/20 bg-black/40 text-white hover:text-white']"
          aria-label="Close"
          @click="close"
        >
          <X :size="17" />
        </button>
      </div>
      <div class="flex min-h-0 flex-1 items-center justify-center p-3" @click.self="close">
        <video
          v-if="playUrl"
          :src="playUrl"
          :poster="poster ?? undefined"
          controls
          autoplay
          playsinline
          class="max-h-full max-w-full"
          data-testid="video-player"
        />
        <p
          v-else-if="playFailed"
          class="flex flex-col items-center gap-2 text-[13px] text-white/80"
        >
          Couldn't open the video.
          <button type="button" :class="button({ variant: 'secondary', size: 'sm' })" @click="play">
            Try again
          </button>
        </p>
        <p
          v-else
          class="flex items-center gap-2 text-[13px] text-white/80"
          role="status"
          aria-live="polite"
          data-testid="video-opening"
        >
          <LoaderCircle :size="15" class="animate-spin" />
          Opening video…{{ opening?.total ? ` ${opening.done} of ${opening.total}` : '' }}
        </p>
      </div>
    </div>
  </Teleport>
</template>

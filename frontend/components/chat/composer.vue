<script setup lang="ts">
/**
 * Message box: Enter sends, Shift+Enter adds a line. With an image or a
 * video, the text is its caption.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  CircleDollarSign,
  Film,
  ImagePlus,
  LoaderCircle,
  SendHorizontal,
  Timer,
  X,
} from '@lucide/vue'
import { type LinkPreview, type PendingPreview, firstLink, linkHref } from '@shared/chat/links'
import type { Retention } from '@shared/chat/protocol'
import LinkCard from '~/components/chat/link_card.vue'
import RetentionSelect from '~/components/chat/retention_select.vue'
import { type ComposerContents, retentionLabel, shareDraft, shortRetention } from '~/lib/chat'
import { canPreviewLinks, fetchLinkPreview } from '~/lib/native'
import { type VideoFile, formatBytes, formatDuration } from '~/lib/videos'
import { iconButton } from '~/styles'

const props = defineProps<{
  /** The chat this box writes to; null for a new chat. */
  chatId: string | null
  disabled?: boolean
  placeholder?: string
  sending?: boolean
  /** Why the last send failed, shown in red under the box. */
  notice?: string | null
  /** How long messages in this chat last, unless changed for one of them. */
  retention: Retention
}>()
const emit = defineEmits<{
  /** `preview` may still be loading: the message then waits for it. */
  send: [text: string, retention: Retention, preview?: PendingPreview]
  sendImage: [file: File, caption: string, retention: Retention]
  sendVideo: [file: VideoFile, caption: string, retention: Retention]
  /** Opens the panel that hands a payment over to Venmo. */
  pay: []
}>()

/** The image picked for the next message, and a preview of it. */
const image = ref<{ file: File; url: string } | null>(null)
/**
 * The video picked for the next message. A shared one has no preview:
 * it's only read while it's re-encoded.
 */
const video = ref<{ file: VideoFile; url: string | null; duration: number | null } | null>(null)
const attached = computed(() => Boolean(image.value || video.value))
const picker = ref<HTMLInputElement | null>(null)

function pick(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  attach(file)
  textarea.value?.focus()
}

function attach(file: File | VideoFile) {
  clearImage()
  const isVideo = !(file instanceof File) || file.type.startsWith('video/')
  if (!isVideo) {
    image.value = { file: file as File, url: URL.createObjectURL(file as File) }
    return
  }
  video.value = {
    file,
    url: file instanceof Blob ? URL.createObjectURL(file) : null,
    duration: null,
  }
}

function clearImage() {
  if (image.value) URL.revokeObjectURL(image.value.url)
  if (video.value?.url) URL.revokeObjectURL(video.value.url)
  image.value = null
  video.value = null
}
onBeforeUnmount(clearImage)

function onVideoMetadata(event: Event) {
  const { duration } = event.target as HTMLVideoElement
  if (video.value && Number.isFinite(duration)) video.value.duration = duration
}

const text = ref('')
/** For the next message only. Undefined follows the chat. */
const chosen = ref<Retention>()
const lasts = computed(() => (chosen.value === undefined ? props.retention : chosen.value))
const textarea = ref<HTMLTextAreaElement | null>(null)

/*
 * Link previews, in the app only (see canPreviewLinks). This phone fetches
 * the first link once typing pauses; the preview then goes inside the
 * encrypted message. Removing it keeps it off for that link. Sending before
 * it's ready doesn't drop it: the message waits for it (see `send`).
 */
const PREVIEW_DELAY_MS = 700
const preview = ref<LinkPreview | null>(null)
/** The link being fetched. */
const previewing = ref<string | null>(null)
const dismissed = new Set<string>()
let previewTimer: ReturnType<typeof setTimeout> | undefined
/** The fetch under way, so sending can wait for it rather than start another. */
let loading: { link: string; result: Promise<LinkPreview | null> } | null = null

watch([text, attached], ([value, picked]) => {
  clearTimeout(previewTimer)
  const link = picked || !canPreviewLinks() ? null : firstLink(value)
  if (preview.value && preview.value.url !== link) preview.value = null
  if (previewing.value !== link) previewing.value = null
  if (!link || dismissed.has(link) || preview.value || previewing.value) return
  previewTimer = setTimeout(() => loadPreview(link), PREVIEW_DELAY_MS)
})
onBeforeUnmount(() => clearTimeout(previewTimer))

/** Fetches the preview for `link`; null if there's none. Never throws. */
function loadPreview(link: string): Promise<LinkPreview | null> {
  if (loading?.link === link) {
    previewing.value = link
    return loading.result
  }
  const href = linkHref(link)
  if (!href) return Promise.resolve(null)
  previewing.value = link
  const result = fetchLinkPreview(href).then(({ title, thumb }) =>
    title ? { url: link, title, ...(thumb && { thumb }) } : null
  )
  loading = { link, result }
  result
    .then(
      (found) => {
        // Still in the box, not sent or changed meanwhile.
        if (previewing.value === link && found) preview.value = found
      },
      () => {
        // No preview: the link still goes, as text. Not asked again while typing.
        if (previewing.value === link) dismissed.add(link)
      }
    )
    .finally(() => {
      if (loading?.result === result) loading = null
      if (previewing.value === link) previewing.value = null
    })
  return result.catch(() => null)
}

/**
 * The preview to send with `value`: the one shown, or the one still on its
 * way (fetched now if typing hadn't paused long enough to start it).
 */
function previewToSend(value: string): PendingPreview | undefined {
  if (preview.value) return preview.value
  const link = canPreviewLinks() ? firstLink(value) : null
  if (!link || dismissed.has(link)) return undefined
  clearTimeout(previewTimer)
  return loadPreview(link)
}

function dismissPreview() {
  const link = preview.value?.url ?? previewing.value
  if (link) dismissed.add(link)
  preview.value = null
  previewing.value = null
}

function resize() {
  const el = textarea.value
  if (!el) return
  el.style.height = 'auto'
  // border-box: the height includes the border, scrollHeight doesn't.
  const border = el.offsetHeight - el.clientHeight
  el.style.height = `${Math.min(el.scrollHeight + border, 200)}px`
}

async function send() {
  const value = text.value.trim()
  if ((!value && !attached.value) || props.disabled || props.sending) return
  if (image.value) {
    emit('sendImage', image.value.file, value, lasts.value)
    clearImage()
  } else if (video.value) {
    emit('sendVideo', video.value.file, value, lasts.value)
    clearImage()
  } else emit('send', value, lasts.value, previewToSend(value))
  text.value = ''
  preview.value = null
  previewing.value = null
  dismissed.clear()
  chosen.value = undefined
  await nextTick()
  resize()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    send()
  }
}

/** Puts back a message that couldn't be sent, unless something else was typed. */
async function restore(value: string, retention: Retention) {
  if (text.value) return
  text.value = value
  if (retention !== props.retention) chosen.value = retention
  await nextTick()
  resize()
}

/**
 * Something shared from another app (iOS), or brought from the chat just
 * left, waiting to be sent here. Only if it's for this chat: when a chat is
 * picked, the box on screen is the one being left, and goes with it.
 */
watch(
  shareDraft,
  async (handover) => {
    if (!handover || handover.chatId !== props.chatId) return
    shareDraft.value = null
    const share = handover.contents
    if (share.image) attach(share.image)
    else if (share.video) attach(share.video)
    // Added to whatever was already typed, rather than replacing it.
    if (share.text)
      text.value = text.value.trim() ? `${text.value.trim()}\n${share.text}` : share.text
    await nextTick()
    resize()
  },
  { immediate: true }
)

/** Empties the box and gives back what was in it, if anything, to carry to another chat. */
function takeContents(): ComposerContents | null {
  const contents = {
    text: text.value.trim(),
    image: image.value?.file ?? null,
    video: video.value?.file ?? null,
  }
  if (!contents.text && !contents.image && !contents.video) return null
  clearImage()
  text.value = ''
  return contents
}

defineExpose({ focus: () => textarea.value?.focus(), restore, takeContents })
</script>

<template>
  <!-- Its background runs under the home indicator; the field stays above it.
       With the keyboard up the home indicator is hidden, so only the small gap stays.
       With tabs at the bottom, they're what sits above it (--safe-bottom is 0). -->
  <form
    class="border-t border-line bg-card px-4 pt-3 pb-[calc(0.75rem+var(--safe-bottom))] keyboard-open:pb-3"
    @submit.prevent="send"
  >
    <div v-if="image" class="mx-auto mb-2 flex max-w-[760px]" data-testid="composer-image">
      <div class="relative">
        <img :src="image.url" alt="Image to send" class="max-h-28 rounded-ui border border-line" />
        <button
          type="button"
          :class="[iconButton, 'absolute -top-2 -right-2 size-6 bg-card']"
          aria-label="Remove image"
          @click="clearImage"
        >
          <X :size="13" />
        </button>
      </div>
    </div>
    <div v-else-if="video" class="mx-auto mb-2 flex max-w-[760px]" data-testid="composer-video">
      <div class="relative">
        <video
          v-if="video.url"
          :src="video.url"
          preload="metadata"
          muted
          playsinline
          class="max-h-28 rounded-ui border border-line bg-black"
          aria-label="Video to send"
          @loadedmetadata="onVideoMetadata"
        />
        <p
          v-else
          class="flex h-16 items-center gap-2 rounded-ui border border-line px-3 text-px-12.5 text-muted"
        >
          <Film :size="15" /> Video
        </p>
        <span
          class="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full bg-black/65 px-1.5 py-0.5 text-px-11 font-medium text-white"
          data-testid="composer-video-info"
        >
          <Film :size="11" aria-hidden="true" />
          {{
            video.duration !== null ? formatDuration(video.duration) : formatBytes(video.file.size)
          }}
        </span>
        <button
          type="button"
          :class="[iconButton, 'absolute -top-2 -right-2 size-6 bg-card']"
          aria-label="Remove video"
          @click="clearImage"
        >
          <X :size="13" />
        </button>
      </div>
    </div>
    <div
      v-else-if="preview || previewing"
      class="mx-auto mb-2 flex max-w-[760px]"
      data-testid="composer-link"
    >
      <div class="relative max-w-[340px] min-w-0">
        <LinkCard v-if="preview" :preview="preview" compact />
        <p
          v-else
          class="flex items-center gap-2 rounded-[16px] border border-line px-3 py-2 text-px-12.5 text-muted"
          role="status"
        >
          <LoaderCircle :size="13" class="animate-spin" /> Getting a preview…
        </p>
        <button
          type="button"
          :class="[iconButton, 'absolute -top-2 -right-2 size-6 bg-card']"
          aria-label="Send without a preview"
          title="Send without a preview"
          @click="dismissPreview"
        >
          <X :size="13" />
        </button>
      </div>
    </div>
    <!-- Message options sit in their own row above the field, not beside it. -->
    <div class="mx-auto mb-2 flex max-w-[760px] items-center gap-2" data-testid="composer-tools">
      <!-- The select covers the icon, invisibly, so it opens the system's own list. -->
      <div
        :class="[
          iconButton,
          'size-10 shrink-0 focus-within:border-brand focus-within:shadow-[0_0_0_3px_var(--ring)]',
          lasts && 'text-ink!',
          disabled && 'opacity-60',
        ]"
        :title="`This message disappears after: ${retentionLabel(lasts)}`"
      >
        <span class="flex flex-col items-center" aria-hidden="true">
          <Timer :size="lasts ? 14 : 17" />
          <span
            v-if="lasts"
            class="text-px-10 leading-tight font-medium"
            data-testid="message-retention"
            >{{ shortRetention(lasts) }}</span
          >
        </span>
        <RetentionSelect
          v-model="chosen"
          name="messageRetention"
          aria-label="Delete this message after"
          class="absolute inset-0 z-10 size-full cursor-pointer text-base opacity-0"
          :fallback="`Same as this chat (${retentionLabel(retention)})`"
          :disabled="disabled"
        />
      </div>
      <button
        type="button"
        :class="[iconButton, 'size-10 shrink-0']"
        :disabled="disabled"
        aria-label="Add an image or video"
        title="Add an image or video"
        data-testid="add-image"
        @click="picker?.click()"
      >
        <ImagePlus :size="17" />
      </button>
      <input
        ref="picker"
        type="file"
        accept="image/*,video/*"
        class="hidden"
        data-testid="image-input"
        @change="pick"
      />
      <button
        type="button"
        :class="[iconButton, 'size-10 shrink-0']"
        :disabled="disabled"
        aria-label="Pay with Venmo"
        title="Pay with Venmo"
        aria-haspopup="dialog"
        data-testid="pay-venmo"
        @click="emit('pay')"
      >
        <CircleDollarSign :size="17" />
      </button>
    </div>
    <div class="mx-auto flex max-w-[760px] items-end gap-2">
      <textarea
        ref="textarea"
        v-model="text"
        name="message"
        rows="1"
        maxlength="10000"
        :disabled="disabled"
        :placeholder="attached ? 'Add a caption' : (placeholder ?? 'Write a message')"
        aria-label="Message"
        class="max-h-[200px] min-h-10 flex-1 resize-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden rounded-ui border border-line-2 bg-field px-3 py-2 text-px-14.5 pointer-coarse:text-touch text-ink transition-[border-color,box-shadow] duration-150 placeholder:text-subtle focus:border-brand focus:shadow-[0_0_0_3px_var(--ring)] focus:outline-none disabled:opacity-60"
        @input="resize"
        @keydown="onKeydown"
      />
      <button
        type="submit"
        :class="[
          iconButton,
          // White in both themes; `!` beats iconButton's own muted/ink colors.
          'size-10 border-transparent bg-btn text-white! hover:bg-btn hover:text-white! disabled:opacity-70',
        ]"
        :disabled="disabled || sending || (!text.trim() && !attached)"
        aria-label="Send"
      >
        <SendHorizontal :size="17" />
      </button>
    </div>
    <p
      v-if="notice"
      class="mx-auto mt-1 max-w-[760px] px-1 text-px-12 text-danger"
      role="alert"
      data-testid="send-notice"
    >
      {{ notice }}
    </p>
  </form>
</template>

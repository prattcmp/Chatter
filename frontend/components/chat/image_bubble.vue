<script lang="ts">
import type { ImageState } from '@shared/chat/client'

/**
 * An image in the chat. 'waiting': not decided yet (being fetched, or the
 * chat isn't accepted). 'sending': ours, shown from `preview` until saved.
 */
export type BubbleImage = {
  chatId: string
  state: ImageState | 'waiting' | 'sending'
  width: number
  height: number
  bytes: number
  preview?: string
}
</script>

<script setup lang="ts">
/** One image: asked about, loading, shown, or a note that it wasn't kept. */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Download, ImageOff, LoaderCircle, X } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { useChat } from '~/composables/use_chat'
import { saveImage } from '~/lib/images'
import { button, iconButton } from '~/styles'

const props = defineProps<{
  image: BubbleImage
  memberId: string
  messageRef: string
  sentAt: string
  mine: boolean
}>()

const { chat, run } = useChat()

/** The decrypted image, as a URL only this page can open. */
const url = ref<string | null>(null)
const failed = ref(false)
const busy = ref(false)
const viewing = ref(false)
const viewer = ref<HTMLElement | null>(null)
watch(viewing, async (open) => {
  await nextTick()
  if (open) viewer.value?.focus()
})

const shown = computed(() => props.image.preview ?? url.value)
const size = computed(() => {
  const mb = props.image.bytes / (1024 * 1024)
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(mb * 1024))} KB`
})

function release() {
  if (url.value) URL.revokeObjectURL(url.value)
  url.value = null
}

async function load() {
  if (props.image.state !== 'saved' || url.value || !chat.value) return
  failed.value = false
  try {
    const found = await chat.value.loadImage(props.image.chatId, props.memberId, props.messageRef)
    if (!found) throw new Error('Missing')
    url.value = URL.createObjectURL(new Blob([found.bytes as BlobPart], { type: found.mime }))
  } catch {
    failed.value = true
  }
}

watch(() => props.image.state, load, { immediate: true })
onBeforeUnmount(release)

async function show() {
  busy.value = true
  try {
    await run((client) => client.fetchImage(props.image.chatId, props.memberId, props.messageRef))
  } catch {
    toast.error(navigator.onLine ? "Couldn't get the image. Please try again." : "You're offline.")
  } finally {
    busy.value = false
  }
}

async function decline() {
  busy.value = true
  try {
    await run((client) => client.declineImage(props.image.chatId, props.memberId, props.messageRef))
  } catch {
    toast.error("Couldn't save that. Please try again.")
  } finally {
    busy.value = false
  }
}

async function save() {
  const found = await chat.value?.loadImage(props.image.chatId, props.memberId, props.messageRef)
  if (!found) {
    toast.error("Couldn't open the image. Please try again.")
    return
  }
  try {
    const result = await saveImage(found.bytes, found.mime, props.sentAt)
    if (result === 'photos') toast.success('Saved to Photos.')
    else if (result === 'denied')
      toast.error("Allow Chatter to add photos in your iPhone's Settings.")
  } catch {
    toast.error("Couldn't save the image. Please try again.")
  }
}

const notice = computed(
  () =>
    ({
      blocked: 'Image blocked',
      declined: 'Image declined',
      lost: 'This image is no longer available',
    })[props.image.state as string] ?? null
)
</script>

<template>
  <p
    v-if="notice"
    class="inline-flex items-center gap-1.5 rounded-[16px] border border-dashed border-line-2 px-3 py-2 text-px-13 text-muted"
    data-testid="image-notice"
  >
    <ImageOff :size="14" /> {{ notice }}
  </p>
  <div
    v-else
    class="relative w-[min(280px,70vw)] max-w-full overflow-hidden rounded-[16px] border border-line bg-card"
    :style="{ aspectRatio: `${image.width} / ${image.height}`, maxHeight: '360px' }"
    data-testid="image"
  >
    <button
      v-if="shown"
      type="button"
      class="block size-full cursor-zoom-in"
      aria-label="Open image"
      @click="viewing = true"
    >
      <img
        :src="shown"
        alt="Image"
        :class="['size-full object-cover', image.state === 'sending' && 'opacity-60']"
      />
    </button>
    <div
      v-else-if="image.state === 'ask'"
      class="flex size-full min-h-[120px] flex-col items-center justify-center gap-2 p-3 text-center"
      data-testid="image-ask"
    >
      <p class="text-px-13 text-muted">Image ({{ size }})</p>
      <div class="flex flex-wrap justify-center gap-1.5">
        <button
          type="button"
          :class="button({ size: 'sm' })"
          :disabled="busy"
          data-testid="image-show"
          @click="show"
        >
          Show image
        </button>
        <button
          type="button"
          :class="button({ variant: 'ghost', size: 'sm' })"
          :disabled="busy"
          data-testid="image-decline"
          @click="decline"
        >
          Decline
        </button>
      </div>
    </div>
    <div
      v-else-if="failed"
      class="flex size-full min-h-[120px] flex-col items-center justify-center gap-2 text-px-13 text-muted"
    >
      Couldn't open the image.
      <button type="button" :class="button({ variant: 'secondary', size: 'sm' })" @click="load">
        Try again
      </button>
    </div>
    <div
      v-else
      class="grid size-full min-h-[120px] place-items-center text-subtle"
      aria-label="Loading image"
      role="img"
    >
      <LoaderCircle :size="20" class="animate-spin" />
    </div>
  </div>

  <Teleport to="body">
    <div
      v-if="viewing && shown"
      ref="viewer"
      class="fixed inset-0 z-50 flex flex-col bg-black/90 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
      role="dialog"
      aria-modal="true"
      aria-label="Image"
      data-testid="image-viewer"
      tabindex="-1"
      @keydown.esc="viewing = false"
    >
      <div class="flex justify-end gap-2 p-3">
        <button
          v-if="image.state === 'saved'"
          type="button"
          :class="[iconButton, 'border-white/20 bg-black/40 text-white hover:text-white']"
          aria-label="Save image"
          title="Save image"
          data-testid="image-save"
          @click="save"
        >
          <Download :size="17" />
        </button>
        <button
          type="button"
          :class="[iconButton, 'border-white/20 bg-black/40 text-white hover:text-white']"
          aria-label="Close"
          @click="viewing = false"
        >
          <X :size="17" />
        </button>
      </div>
      <button
        type="button"
        class="flex min-h-0 flex-1 items-center justify-center p-3"
        aria-label="Close image"
        @click.self="viewing = false"
      >
        <img :src="shown" alt="Image" class="max-h-full max-w-full object-contain" />
      </button>
    </div>
  </Teleport>
</template>

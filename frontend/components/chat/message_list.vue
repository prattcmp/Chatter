<script lang="ts">
import type { LinkPreview } from '@shared/chat/links'
import type { Retention } from '@shared/chat/protocol'
import type { BubbleImage } from '~/components/chat/image_bubble.vue'
import type { BubbleVideo } from '~/components/chat/video_bubble.vue'

/** One message in the chat. */
export type Bubble = {
  id: string
  memberId: string
  mine: boolean
  sentAt: string
  body: string
  label?: string
  /** sending: in flight. pending: goes out by itself once it can. */
  status?: 'sending' | 'pending'
  /** When it disappears (ms), if it does. */
  expiresAt?: number | null
  /** How long its sender made it last, in seconds. Never changes. */
  ttl?: Retention
  /** An image, with `body` as its caption. */
  image?: BubbleImage
  /** A video, with `body` as its caption. */
  video?: BubbleVideo
  /** A text's link preview, from its sender. */
  preview?: LinkPreview
  /** Someone else's message that we may delete for everyone (a group's owner or admin). */
  moderate?: boolean
  /** The sender's profile picture, as an image URL. */
  avatar?: string | null
}
</script>

<script setup lang="ts">
/** Messages of the open chat, oldest at the top. */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Ellipsis, Lock, Timer } from '@lucide/vue'
import { toast } from 'vue-sonner'
import ImageBubble from '~/components/chat/image_bubble.vue'
import VideoBubble from '~/components/chat/video_bubble.vue'
import LinkCard from '~/components/chat/link_card.vue'
import MessageText from '~/components/chat/message_text.vue'
import { button } from '~/styles'
import { appearance, formatDateTime, formatTime } from '~/lib/appearance'
import { messageRetention, retentionLabel } from '~/lib/chat'

const props = defineProps<{
  messages: Bubble[]
  canLoadMore: boolean
  /** Someone here hasn't written to us yet, so they may not have joined. */
  awaitingJoin?: boolean
}>()
const emit = defineEmits<{
  loadMore: []
  delete: [message: Bubble, forEveryone: boolean]
}>()

/** The message whose delete button is showing. */
const acting = ref<string | null>(null)

/**
 * Copies a message's text. The clipboard API needs a secure page; plain
 * http (a dev server on the LAN) falls back to the older copy command.
 */
async function copy(message: Bubble) {
  acting.value = null
  try {
    if (navigator.clipboard) await navigator.clipboard.writeText(message.body)
    else copyWithCommand(message.body)
    toast.success('Copied')
  } catch {
    toast.error("Couldn't copy the message.")
  }
}

function copyWithCommand(text: string) {
  const field = document.createElement('textarea')
  field.value = text
  field.setAttribute('readonly', '')
  field.style.cssText = 'position:fixed;opacity:0;pointer-events:none'
  document.body.append(field)
  field.select()
  const copied = document.execCommand('copy')
  field.remove()
  if (!copied) throw new Error('Copy failed')
}

/**
 * With the options button hidden (Settings → Appearance), tapping a message
 * on a touch screen opens its options. Not a tap on a link, image, video or
 * button inside it, and not when text was being selected.
 */
function tapMessage(message: Bubble, event: MouseEvent) {
  if (appearance.options !== 'hide' || message.status === 'sending') return
  if (!matchMedia('(pointer: coarse)').matches) return
  const target = event.target as Element | null
  if (target?.closest('a, button, video, input, [role="dialog"]')) return
  if (getSelection()?.toString()) return
  acting.value = acting.value === message.id ? null : message.id
}

function remove(message: Bubble, forEveryone = message.mine) {
  acting.value = null
  emit('delete', message, forEveryone)
}

/** For the clock's tooltip and screen readers: "Lasts 6 hours. Disappears Dec 30, 2026, 4:05 PM". */
const expiryLabel = (ttl: number, expiresAt: number) =>
  `Lasts ${retentionLabel(ttl)}. Disappears ${formatDateTime(new Date(expiresAt))}`

const scroller = ref<HTMLElement | null>(null)

/** Our latest message: "Delivered" or "Pending" goes under it. */
const lastMineId = computed(() => props.messages.findLast((m) => m.mine)?.id ?? null)

/**
 * "Delivered" once every message of ours went out and everyone here has
 * written to us (before that they may not have accepted the invite, which
 * we can't know without leaking whether they have an account).
 */
const deliveryLabel = computed(() => {
  const waiting = props.messages.some((m) => m.status)
  return waiting || props.awaitingJoin ? 'Pending' : 'Delivered'
})

/**
 * What the label shows, lagging `deliveryLabel` so quick sends don't
 * flicker: hidden for 500ms after a send (a fast send then goes straight to
 * "Delivered"), and once "Pending" is up it stays at least 1s.
 */
const SHOW_AFTER_SEND_MS = 500
const MIN_PENDING_MS = 1000
const shownLabel = ref<'Pending' | 'Delivered' | null>(deliveryLabel.value)
let hiddenUntil = 0
let pendingSince = 0
let labelTimer: ReturnType<typeof setTimeout> | undefined

function syncLabel() {
  clearTimeout(labelTimer)
  const now = Date.now()
  if (now < hiddenUntil) {
    shownLabel.value = null
    labelTimer = setTimeout(syncLabel, hiddenUntil - now)
    return
  }
  const target = deliveryLabel.value
  if (target === 'Delivered' && shownLabel.value === 'Pending') {
    const wait = pendingSince + MIN_PENDING_MS - now
    if (wait > 0) {
      labelTimer = setTimeout(syncLabel, wait)
      return
    }
  }
  if (target === 'Pending' && shownLabel.value !== 'Pending') pendingSince = now
  shownLabel.value = target
}

watch(deliveryLabel, syncLabel)
watch(lastMineId, (id) => {
  if (props.messages.find((m) => m.id === id)?.status) hiddenUntil = Date.now() + SHOW_AFTER_SEND_MS
  syncLabel()
})
onBeforeUnmount(() => clearTimeout(labelTimer))

function time(iso: string | null) {
  return iso ? formatTime(new Date(iso)) : ''
}

/** Group consecutive messages from the same person. */
function startsGroup(index: number) {
  const [before, current] = [props.messages[index - 1], props.messages[index]]
  return !before || before.memberId !== current.memberId
}

/**
 * Stick to the bottom when messages arrive and we were already there (the
 * watcher runs before the DOM updates, so this measures the old layout).
 * Loading older messages at the top doesn't move the view.
 */
watch(
  () => props.messages.at(-1)?.id,
  async () => {
    const el = scroller.value
    const atBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 80
    await nextTick()
    if (scroller.value && atBottom) scroller.value.scrollTop = scroller.value.scrollHeight
  },
  { immediate: true }
)

function onScroll() {
  if (props.canLoadMore && scroller.value && scroller.value.scrollTop < 40) emit('loadMore')
}
</script>

<template>
  <div
    ref="scroller"
    class="min-h-0 flex-1 overflow-y-auto px-6 py-5 max-[720px]:px-4"
    @scroll.passive="onScroll"
  >
    <div class="mx-auto flex max-w-[760px] flex-col">
      <p
        class="mx-auto mb-6 inline-flex items-center gap-1.5 rounded-full bg-card px-3 py-1 text-px-12 text-muted"
      >
        <Lock :size="11" /> Messages are end-to-end encrypted with post-quantum keys.
      </p>
      <template v-for="(message, index) in messages" :key="message.id">
        <div
          :class="[
            'group flex flex-col',
            message.mine ? 'items-end' : 'items-start',
            startsGroup(index) ? 'mt-3 compact:mt-1.5' : 'mt-0.5 compact:mt-px',
          ]"
          data-testid="message"
        >
          <span
            v-if="startsGroup(index) && !message.mine"
            class="mb-1 flex items-center gap-1.5 px-1 text-px-12 text-muted"
          >
            <img
              v-if="message.avatar"
              :src="message.avatar"
              alt=""
              class="size-5 rounded-full object-cover"
              data-testid="message-avatar"
            />
            {{ message.label }}
          </span>
          <div
            :class="['flex w-full items-center gap-1.5', message.mine && 'flex-row-reverse']"
            @keydown.esc="acting = null"
          >
            <div
              v-if="message.image || message.video"
              :class="[
                'flex max-w-[78%] min-w-0 flex-col gap-0.5',
                message.mine ? 'items-end' : 'items-start',
              ]"
              :title="time(message.sentAt)"
              :aria-busy="message.status === 'sending' || undefined"
              @click="tapMessage(message, $event)"
            >
              <ImageBubble
                v-if="message.image"
                :image="message.image"
                :member-id="message.memberId"
                :message-ref="message.id"
                :sent-at="message.sentAt"
                :mine="message.mine"
              />
              <VideoBubble
                v-else-if="message.video"
                :video="message.video"
                :member-id="message.memberId"
                :message-ref="message.id"
                :sent-at="message.sentAt"
                :mine="message.mine"
              />
              <div
                v-if="message.body"
                :class="[
                  'rounded-[16px] px-3.5 py-2 text-px-14.5 compact:py-1 leading-snug break-words whitespace-pre-wrap',
                  message.mine ? 'bg-btn text-btn-fg' : 'border border-line bg-card text-ink',
                  message.status && 'opacity-60',
                ]"
              >
                <MessageText :body="message.body" />
              </div>
            </div>
            <div
              v-else
              :class="[
                'flex max-w-[78%] min-w-0 flex-col gap-1',
                message.mine ? 'items-end' : 'items-start',
                message.status && 'opacity-60',
              ]"
              :title="time(message.sentAt)"
              :aria-busy="message.status === 'sending' || undefined"
              @click="tapMessage(message, $event)"
            >
              <div
                :class="[
                  'max-w-full rounded-[16px] px-3.5 py-2 text-px-14.5 compact:py-1 leading-snug break-words whitespace-pre-wrap',
                  message.mine ? 'bg-btn text-btn-fg' : 'border border-line bg-card text-ink',
                ]"
              >
                <MessageText :body="message.body" />
              </div>
              <LinkCard v-if="message.preview" :preview="message.preview" />
            </div>
            <span
              v-if="message.ttl && message.expiresAt"
              role="img"
              class="inline-flex shrink-0 items-center gap-0.5 text-px-11 leading-none whitespace-nowrap text-muted"
              :title="expiryLabel(message.ttl, message.expiresAt)"
              :aria-label="expiryLabel(message.ttl, message.expiresAt)"
              data-testid="message-timer"
            >
              <Timer :size="12" /> {{ messageRetention(message.ttl) }}
            </span>
            <button
              v-if="message.status !== 'sending'"
              type="button"
              :class="[
                'relative grid size-6 shrink-0 cursor-pointer place-items-center rounded-full text-subtle transition-opacity duration-150 after:absolute after:-inset-x-1 after:-inset-y-2 hover:text-ink focus-visible:opacity-100 focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:outline-none',
                acting === message.id
                  ? ''
                  : 'pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 hide-options:opacity-0 hide-options:group-hover:opacity-100 hide-options:pointer-coarse:sr-only',
              ]"
              aria-label="Message options"
              :aria-expanded="acting === message.id"
              data-testid="message-options"
              @click="acting = acting === message.id ? null : message.id"
            >
              <Ellipsis :size="15" />
            </button>
          </div>
          <div v-if="acting === message.id" class="my-1.5 flex gap-1.5">
            <button
              v-if="message.body"
              type="button"
              :class="button({ variant: 'secondary', size: 'sm' })"
              data-testid="message-copy"
              @click="copy(message)"
            >
              Copy
            </button>
            <button
              type="button"
              :class="[button({ variant: 'secondary', size: 'sm' }), 'text-danger!']"
              data-testid="message-delete"
              @click="remove(message)"
            >
              {{ message.mine ? 'Delete for everyone' : 'Delete for me' }}
            </button>
            <button
              v-if="message.moderate"
              type="button"
              :class="[button({ variant: 'secondary', size: 'sm' }), 'text-danger!']"
              data-testid="message-delete-everyone"
              @click="remove(message, true)"
            >
              Delete for everyone
            </button>
            <button
              type="button"
              :class="button({ variant: 'ghost', size: 'sm' })"
              @click="acting = null"
            >
              Cancel
            </button>
          </div>
          <!-- Keeps its line while hidden so the list doesn't jump. -->
          <span
            v-if="message.id === lastMineId"
            :class="[
              'mt-0.5 px-1 text-px-11 text-subtle opacity-70 dark:text-white dark:opacity-100',
              !shownLabel && 'invisible',
            ]"
            :data-testid="shownLabel ? 'message-status' : undefined"
            >{{ shownLabel ?? '\u00a0' }}</span
          >
        </div>
      </template>
    </div>
  </div>
</template>

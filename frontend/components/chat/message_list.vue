<script lang="ts">
/** One line in the chat: a message, or a notice that someone changed their name. */
export type Bubble = {
  id: string
  memberId: string
  mine: boolean
  sentAt: string
  body: string
  label?: string
  notice?: string
  /** sending: in flight. pending: goes out by itself once it can. */
  status?: 'sending' | 'pending'
}
</script>

<script setup lang="ts">
/** Messages of the open chat, oldest at the top. */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Lock } from '@lucide/vue'

const props = defineProps<{
  messages: Bubble[]
  canLoadMore: boolean
  /** Someone here hasn't written to us yet, so they may not have joined. */
  awaitingJoin?: boolean
}>()
const emit = defineEmits<{ loadMore: [] }>()

const scroller = ref<HTMLElement | null>(null)

/** Our latest message: "Delivered" or "Pending" goes under it. */
const lastMineId = computed(() => props.messages.findLast((m) => m.mine && !m.notice)?.id ?? null)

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
  return iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''
}

/** Group consecutive messages from the same person. */
function startsGroup(index: number) {
  const [before, current] = [props.messages[index - 1], props.messages[index]]
  return !before || Boolean(before.notice) || before.memberId !== current.memberId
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
        class="mx-auto mb-6 inline-flex items-center gap-1.5 rounded-full bg-card px-3 py-1 text-[12px] text-muted"
      >
        <Lock :size="11" /> Messages are end-to-end encrypted with post-quantum keys.
      </p>
      <template v-for="(message, index) in messages" :key="message.id">
        <p
          v-if="message.notice"
          class="my-3 text-center text-[12px] text-pretty text-muted"
          data-testid="name-notice"
        >
          {{ message.notice }}
        </p>
        <div
          v-else
          :class="[
            'flex flex-col',
            message.mine ? 'items-end' : 'items-start',
            startsGroup(index) ? 'mt-3' : 'mt-0.5',
          ]"
          data-testid="message"
        >
          <span v-if="startsGroup(index) && !message.mine" class="mb-1 px-1 text-[12px] text-muted">
            {{ message.label }}
          </span>
          <div
            :class="[
              'max-w-[78%] rounded-[16px] px-3.5 py-2 text-[14.5px] leading-snug break-words whitespace-pre-wrap',
              message.mine ? 'bg-btn text-btn-fg' : 'border border-line bg-card text-ink',
              message.status && 'opacity-60',
            ]"
            :title="time(message.sentAt)"
            :aria-busy="message.status === 'sending' || undefined"
          >
            {{ message.body }}
          </div>
          <!-- Keeps its line while hidden so the list doesn't jump. -->
          <span
            v-if="message.id === lastMineId"
            :class="[
              'mt-0.5 px-1 text-[11px] text-subtle opacity-70 dark:text-white dark:opacity-100',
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

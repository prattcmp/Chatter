<script setup lang="ts">
/**
 * The open folder's messages. Click shows one (in the pane or its own
 * window, per Settings); double-click always opens its own window. The
 * dot turns into a tick box on hover (always shown once something is
 * ticked) for changing several at once.
 */
import { computed, reactive, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Archive, Check } from '@lucide/vue'
import { mail } from '~/mail/lib/mail'
import { SWIPE_DISTANCE, swipeActions, type SwipeAction } from '~/mail/lib/swipe'
import { announceChange } from '~/mail/lib/windows'
import { useRoute } from 'vue-router'
import {
  BellOff,
  CalendarClock,
  Clock,
  Flag,
  Paperclip,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from '@lucide/vue'
import { displayName } from '@shared/mail/addresses'
import type { MessageSummary } from '~/mail/lib/mail'
import type { SystemFolder } from '@shared/mail/folders'
import { FLAG_HEX } from '@shared/mail/flags'
import { labelById } from '~/mail/lib/labels_store'
import { listDate, names } from '~/mail/lib/format'
import { whenLabel } from '~/mail/lib/when'
import {
  bulkChange,
  checkMail,
  loadCounts,
  loadMore,
  patchListed,
  store,
  toggleSelected,
} from '~/mail/lib/mailbox_store'
import { usePullDown } from '~/composables/use_pull_down'
import { useOpen } from '~/mail/composables/use_open'
import { canOpenWindows, device } from '~/mail/lib/platform'
import { button } from '~/styles'

const route = useRoute()
const { openMessage } = useOpen()

const selectedId = computed(() => Number(route.params.id ?? route.params.draftId ?? 0))

/** Sent mail and drafts are listed by who they're to; the rest by sender. */
function who(message: MessageSummary) {
  if (message.folder === 'sent' || message.folder === 'drafts' || message.folder === 'scheduled') {
    return message.to.length ? `To: ${names(message.to)}` : '(No recipients)'
  }
  return displayName(message.from) || '(Unknown sender)'
}

const emptyText = computed(() => {
  if (store.query) return `Nothing in this folder matches “${store.query}”.`
  if (store.filter) {
    return {
      unread: 'Nothing unread here.',
      starred: 'Nothing starred here.',
      attachments: 'No messages with files here.',
    }[store.filter]
  }
  if (String(store.folder).startsWith('account-')) return 'This mailbox’s Inbox is empty.'
  if (String(store.folder).startsWith('label-')) return 'No messages have this label.'
  if (String(store.folder).startsWith('folder-')) {
    return 'This folder is empty. Move messages here from their toolbar, or drag them onto it.'
  }
  return {
    inbox: 'Your Inbox is empty.',
    snoozed: 'Nothing snoozed. Snooze a message to have it come back later.',
    drafts: 'No drafts.',
    scheduled: 'Nothing scheduled. Use Send later in a new message to send it at a set time.',
    sent: 'Nothing sent yet.',
    archive: 'Nothing archived.',
    junk: 'No junk mail.',
    trash: 'Trash is empty.',
  }[store.folder as SystemFolder]
})

/** Dragging a message (or every ticked one, if it's ticked) onto a folder moves it there. */
function onDragStart(event: DragEvent, message: MessageSummary) {
  if (!event.dataTransfer) return
  const ids = store.selected.includes(message.id) ? store.selected : [message.id]
  event.dataTransfer.setData('application/x-chatter-mail-ids', ids.join(','))
  event.dataTransfer.setData('text/plain', message.subject || '(No subject)')
  event.dataTransfer.effectAllowed = 'move'
}

/** What the list shows where the date goes. */
function when(message: MessageSummary) {
  if (message.folder === 'scheduled' && message.sendAt) return whenLabel(message.sendAt)
  if (message.folder === 'snoozed' && message.snoozedUntil) return whenLabel(message.snoozedUntil)
  return listDate(message.date)
}

/* --------------------------- Pulling the list down --------------------------- */

const list = ref<HTMLElement | null>(null)
/** Asks for new mail, like the button above the list. */
const { offset, progress, pulling, running } = usePullDown({
  target: list,
  run: () => checkMail(),
})

/* ---------------------------------- Swipes ---------------------------------- */

/** The row a finger is swiping, and how far. */
const swipe = reactive({ id: 0, x: 0, y: 0, dx: 0, active: false, pointer: -1 })
/** Set right after a swipe, so the tap it ends with doesn't open the message. */
let swiped = 0

function onPointerDown(event: PointerEvent, message: MessageSummary) {
  if (event.pointerType !== 'touch' || store.selected.length) return
  Object.assign(swipe, {
    id: message.id,
    x: event.clientX,
    y: event.clientY,
    dx: 0,
    active: false,
    pointer: event.pointerId,
  })
}

function onPointerMove(event: PointerEvent) {
  if (event.pointerId !== swipe.pointer || !swipe.id) return
  // The finger is pulling the whole list down, not swiping this row.
  if (pulling.value) return cancelSwipe()
  const dx = event.clientX - swipe.x
  const dy = event.clientY - swipe.y
  if (!swipe.active) {
    // Sideways, clearly: a swipe. Up or down: scrolling, left to the page.
    if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) return cancelSwipe()
    if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.5) return
    const action = dx < 0 ? swipeActions.value.left : swipeActions.value.right
    if (action === 'none') return cancelSwipe()
    swipe.active = true
    ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
  }
  swipe.dx = Math.max(-160, Math.min(160, dx))
}

function cancelSwipe() {
  Object.assign(swipe, { id: 0, dx: 0, active: false, pointer: -1 })
}

function onPointerUp(event: PointerEvent, message: MessageSummary) {
  if (event.pointerId !== swipe.pointer) return
  const { active, dx } = swipe
  cancelSwipe()
  if (!active) return
  swiped = Date.now()
  if (Math.abs(dx) < SWIPE_DISTANCE) return
  void runSwipe(dx < 0 ? swipeActions.value.left : swipeActions.value.right, message)
}

function swipeAction(message: MessageSummary): SwipeAction | null {
  if (swipe.id !== message.id || !swipe.active) return null
  return swipe.dx < 0 ? swipeActions.value.left : swipeActions.value.right
}

const SWIPE_LOOK: Record<Exclude<SwipeAction, 'none'>, { label: string; tone: string }> = {
  archive: { label: 'Archive', tone: 'bg-[#30a46c]' },
  trash: { label: 'Delete', tone: 'bg-danger' },
  read: { label: 'Read / unread', tone: 'bg-brand' },
  flag: { label: 'Flag', tone: 'bg-[#f76b15]' },
}

function look(message: MessageSummary) {
  const action = swipeAction(message)
  return action && action !== 'none' ? SWIPE_LOOK[action] : null
}

async function runSwipe(action: SwipeAction, message: MessageSummary) {
  try {
    if (action === 'archive') {
      if (message.folder === 'archive') return
      await bulkChange('move', 'archive', [message.id])
    } else if (action === 'trash') {
      await bulkChange('delete', undefined, [message.id])
    } else if (action === 'read') {
      patchListed(await mail.update(message.id, { isRead: !message.isRead }))
      void loadCounts()
      announceChange()
    } else if (action === 'flag') {
      patchListed(await mail.update(message.id, { isStarred: !message.isStarred }))
      announceChange()
    }
  } catch (error) {
    toast.error((error as Error).message)
  }
}

function onRowClick(message: MessageSummary) {
  if (Date.now() - swiped < 400) return
  if (store.selected.length) toggleSelected(message.id)
  else void openMessage(message)
}

function onDoubleClick(message: MessageSummary) {
  if (canOpenWindows()) void openMessage(message, 'window')
}
</script>

<template>
  <div
    ref="list"
    class="min-h-0 flex-1 overflow-y-auto overscroll-y-contain"
    data-testid="message-list"
  >
    <div
      :class="['relative', !pulling && 'transition-transform duration-200 ease-out']"
      :style="offset ? { transform: `translateY(${offset}px)` } : undefined"
    >
      <!-- Above the top of the list, so it only shows once the list is pulled down. -->
      <div
        class="absolute inset-x-0 bottom-full grid h-12 place-items-center"
        aria-hidden="true"
        data-testid="pull-to-check"
      >
        <RefreshCw
          :size="18"
          :class="[
            running ? 'animate-spin' : '',
            running || progress === 1 ? 'text-brand' : 'text-subtle',
          ]"
          :style="
            running ? undefined : { opacity: progress, transform: `rotate(${progress * 270}deg)` }
          "
        />
      </div>
      <p
        v-if="store.query && store.searchedOn === 'device'"
        class="border-b border-line px-4 py-1.5 text-px-12 text-subtle"
        data-testid="searched-on-device"
      >
        Searched on this {{ device }}
      </p>
      <p
        v-if="!store.messages.length && !store.loading && !store.failed"
        class="px-6 py-10 text-center text-px-13.5 text-pretty text-muted"
      >
        {{ emptyText }}
      </p>
      <p
        v-else-if="!store.messages.length && store.failed"
        class="px-6 py-10 text-center text-px-13.5 text-muted"
      >
        Couldn't load this folder.
      </p>
      <ul v-else role="list">
        <li v-for="message in store.messages" :key="message.id" class="relative overflow-hidden">
          <div
            v-if="swipeAction(message)"
            :class="[
              'absolute inset-0 flex items-center px-5 text-px-13 font-semibold text-white',
              look(message)?.tone,
              swipe.dx < 0 ? 'justify-end' : 'justify-start',
              Math.abs(swipe.dx) < SWIPE_DISTANCE && 'opacity-60',
            ]"
            aria-hidden="true"
            data-testid="swipe-action"
          >
            <span class="flex items-center gap-1.5">
              <Archive v-if="swipeAction(message) === 'archive'" :size="16" />
              <Trash2 v-else-if="swipeAction(message) === 'trash'" :size="16" />
              <Check v-else-if="swipeAction(message) === 'read'" :size="16" />
              <Flag v-else :size="16" />
              {{ look(message)?.label }}
            </span>
          </div>
          <a
            :href="`/mail/${/^(label|folder|account)-/.test(String(store.folder)) ? store.folder : message.folder}/${message.folder === 'drafts' ? `compose/${message.id}` : message.id}`"
            :aria-current="message.id === selectedId ? 'true' : undefined"
            :title="canOpenWindows() ? 'Double-click to open in a new window' : undefined"
            :style="
              swipe.id === message.id && swipe.active
                ? { transform: `translateX(${swipe.dx}px)` }
                : undefined
            "
            class="group relative flex touch-pan-y gap-3 border-b border-line bg-card px-4 py-3 transition-colors duration-100 select-none hover:bg-[color-mix(in_oklab,var(--ink)_3%,var(--card))] aria-[current=true]:bg-[color-mix(in_oklab,var(--brand)_12%,var(--card))] data-selected:bg-[color-mix(in_oklab,var(--brand)_8%,var(--card))]"
            data-testid="message-row"
            :data-selected="store.selected.includes(message.id) || undefined"
            :draggable="message.folder !== 'drafts' && message.folder !== 'scheduled'"
            @dragstart="onDragStart($event, message)"
            @click.prevent="onRowClick(message)"
            @pointerdown="onPointerDown($event, message)"
            @pointermove="onPointerMove"
            @pointerup="onPointerUp($event, message)"
            @pointercancel="cancelSwipe"
            @dblclick.prevent="onDoubleClick(message)"
          >
            <span class="relative mt-[3px] grid size-4 shrink-0 place-items-center">
              <span
                :class="[
                  'size-2 rounded-full',
                  message.isRead ? '' : 'bg-brand',
                  store.selected.length ? 'hidden' : 'group-hover:hidden',
                ]"
              >
                <span v-if="!message.isRead" class="sr-only">Unread</span>
              </span>
              <input
                type="checkbox"
                :checked="store.selected.includes(message.id)"
                :class="[
                  'absolute inset-0 size-4 cursor-pointer accent-[var(--btn)]',
                  store.selected.length
                    ? ''
                    : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:hidden',
                ]"
                :aria-label="`Select ${message.subject || 'message'}`"
                data-testid="message-select"
                @click.stop="toggleSelected(message.id)"
              />
            </span>
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="flex items-baseline justify-between gap-2">
                <span
                  :class="[
                    'truncate text-px-14',
                    message.isRead ? 'text-ink-2' : 'font-bold text-ink',
                  ]"
                >
                  {{ who(message) }}
                </span>
                <span
                  class="flex shrink-0 items-center gap-1 text-px-12 text-subtle"
                  :title="
                    message.folder === 'scheduled'
                      ? 'Sends then'
                      : message.folder === 'snoozed'
                        ? 'Comes back then'
                        : undefined
                  "
                >
                  <CalendarClock v-if="message.folder === 'scheduled'" :size="11" />
                  <Clock v-else-if="message.folder === 'snoozed'" :size="11" />
                  {{ when(message) }}
                </span>
              </span>
              <span class="flex items-center gap-1.5">
                <span
                  :class="[
                    'truncate text-px-13.5',
                    message.isRead ? 'text-ink-2' : 'font-semibold text-ink',
                  ]"
                >
                  {{ message.subject || '(No subject)' }}
                </span>
                <Paperclip
                  v-if="message.hasAttachments"
                  :size="12"
                  class="shrink-0 text-muted"
                  aria-label="Has files"
                />
                <BellOff
                  v-if="message.isMuted"
                  :size="12"
                  class="shrink-0 text-muted"
                  aria-label="Muted"
                />
                <TriangleAlert
                  v-if="message.sendError"
                  :size="12"
                  class="shrink-0 text-danger"
                  aria-label="Not sent"
                />
                <Flag
                  v-if="message.isStarred"
                  :size="12"
                  class="shrink-0"
                  :style="{
                    color: FLAG_HEX[message.flagColor ?? 'red'],
                    fill: FLAG_HEX[message.flagColor ?? 'red'],
                  }"
                  :aria-label="`Flagged ${message.flagColor ?? 'red'}`"
                  data-testid="row-flag"
                />
              </span>
              <span class="flex min-w-0 items-center gap-1.5">
                <template v-for="labelId in message.labelIds" :key="labelId">
                  <span
                    v-if="labelById(labelId)"
                    class="inline-flex max-w-[120px] shrink-0 items-center gap-1 rounded-full border border-line px-1.5 text-px-11 leading-[18px] text-ink-2"
                    data-testid="row-label"
                  >
                    <span
                      class="size-1.5 shrink-0 rounded-full"
                      :style="{ background: FLAG_HEX[labelById(labelId)!.color] }"
                    />
                    <span class="truncate">{{ labelById(labelId)!.name }}</span>
                  </span>
                </template>
                <span class="truncate text-px-13 text-muted">{{ message.snippet || ' ' }}</span>
              </span>
            </span>
          </a>
        </li>
      </ul>
      <div v-if="store.hasMore" class="p-4 text-center">
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          :disabled="store.loading"
          @click="loadMore"
        >
          Show more
        </button>
      </div>
    </div>
  </div>
</template>

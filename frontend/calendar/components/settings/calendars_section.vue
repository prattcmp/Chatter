<script setup lang="ts">
import { computed, ref } from 'vue'
import { toast } from 'vue-sonner'
import {
  AlertTriangle,
  Bell,
  Download,
  Link,
  LogOut,
  Rss,
  Star,
  Trash2,
  Upload,
  Users,
} from '@lucide/vue'
import Section from '~/components/section.vue'
import ShareDialog from '~/calendar/components/share_dialog.vue'
import FeedDialog from '~/calendar/components/feed_dialog.vue'
import AlarmDialog from '~/calendar/components/alarm_dialog.vue'
import SubscriptionDialog from '~/calendar/components/subscription_dialog.vue'
import {
  calendars,
  createCalendar,
  deleteCalendar,
  liveEvents,
  ownCalendars,
  subscribeCalendar,
  updateCalendar,
  writableCalendars,
  defaultCalendar,
} from '~/calendar/lib/store'
import { PALETTE } from '~/calendar/lib/colors'
import { confirm } from '~/calendar/lib/dialogs'
import { exportCalendar, importFile } from '~/calendar/lib/ical'
import type { Calendar } from '~/calendar/lib/types'
import { button, field, iconButton } from '~/styles'

const shared = computed(() => calendars.value.filter((c) => c.role !== 'owner'))
const sharing = ref<Calendar | null>(null)
const feedFor = ref<Calendar | null>(null)
const alarmsFor = ref<Calendar | null>(null)
const subscriptionFor = ref<Calendar | null>(null)

/** Keep one calendar of your own to add events to. */
const ownWritable = computed(() => ownCalendars.value.filter((c) => !c.subscribed))
const canDelete = (c: Calendar) => c.subscribed || ownWritable.value.length > 1

/* -------------------------------- Subscribe ------------------------------- */

const subName = ref('')
const subLink = ref('')
const subColor = ref(PALETTE[6]?.value ?? PALETTE[0].value)
const subscribing = ref(false)
async function subscribe() {
  const link = subLink.value.trim()
  if (!link) return
  subscribing.value = true
  try {
    const calendar = await subscribeCalendar(
      subName.value.trim() || 'Subscribed',
      subColor.value,
      link
    )
    if (calendar.fetchError) {
      toast.error(`Subscribed, but the link couldn't be read: ${calendar.fetchError}`)
    } else {
      const count = liveEvents.value.filter((e) => e.calendarId === calendar.id).length
      toast.success(`Subscribed to ${calendar.name}`, {
        description: `${count} event${count === 1 ? '' : 's'}. Alarms ring 5 minutes before each one; change that under Alarms.`,
      })
    }
    subName.value = ''
    subLink.value = ''
  } catch (e) {
    toast.error((e as Error).message)
  } finally {
    subscribing.value = false
  }
}

const newName = ref('')
const newColor = ref(PALETTE[3].value)
function add() {
  const name = newName.value.trim()
  if (!name) return
  createCalendar(name, newColor.value)
  newName.value = ''
  toast.success(`${name} added`)
}

function rename(id: string, value: string) {
  const name = value.trim()
  if (name) updateCalendar(id, { name })
}

function move(index: number, by: -1 | 1) {
  const list = [...ownCalendars.value]
  const target = index + by
  if (target < 0 || target >= list.length) return
  ;[list[index], list[target]] = [list[target], list[index]]
  list.forEach((c, position) => {
    if (c.position !== position) updateCalendar(c.id, { position })
  })
}

async function remove(calendar: Calendar) {
  const count = liveEvents.value.filter((e) => e.calendarId === calendar.id).length
  const ok = await confirm({
    title: `Delete ${calendar.name}?`,
    message: count
      ? `Its ${count} event${count === 1 ? '' : 's'} will be deleted too, on every device and for everyone it's shared with.`
      : "It has no events. Anyone it's shared with loses it too.",
    confirmLabel: 'Delete calendar',
    danger: true,
  })
  if (ok && deleteCalendar(calendar.id)) toast.success(`${calendar.name} deleted`)
}

async function leave(calendar: Calendar) {
  const ok = await confirm({
    title: `Remove ${calendar.name}?`,
    message: `It goes from your calendars. ${calendar.owner?.name || calendar.owner?.email || 'The owner'} can share it with you again.`,
    confirmLabel: 'Remove',
    danger: true,
  })
  if (ok && deleteCalendar(calendar.id)) toast.success(`${calendar.name} removed`)
}

async function exportOne(calendar: Calendar) {
  const how = await exportCalendar(calendar.id)
  if (how === 'downloaded') toast.success(`${calendar.name}.ics downloaded`)
}

/* --------------------------------- Import --------------------------------- */

const importTo = ref(defaultCalendar.value?.id ?? '')
const fileInput = ref<HTMLInputElement | null>(null)
const importing = ref(false)
async function onFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !importTo.value) return
  importing.value = true
  try {
    const { added, skipped } = await importFile(file, importTo.value)
    const name = writableCalendars.value.find((c) => c.id === importTo.value)?.name
    toast.success(
      added ? `Added ${added} event${added === 1 ? '' : 's'} to ${name}` : 'No events in that file',
      {
        description: skipped
          ? `${skipped} cancelled or unreadable event${skipped === 1 ? ' was' : 's were'} left out.`
          : undefined,
      }
    )
  } catch (e) {
    toast.error((e as Error).message)
  } finally {
    importing.value = false
  }
}
</script>

<template>
  <div>
    <Section
      title="Your calendars"
      description="Rename, recolor, reorder, share, or pick the one new events go to."
    >
      <ul class="flex flex-col divide-y divide-line rounded-card border border-line">
        <li
          v-for="(c, i) in ownCalendars"
          :key="c.id"
          class="flex flex-wrap items-center gap-2.5 px-3.5 py-3"
        >
          <div class="flex flex-col text-px-10" aria-label="Order">
            <button
              type="button"
              class="cursor-pointer text-subtle hover:text-ink disabled:opacity-30"
              :disabled="i === 0"
              :aria-label="`Move ${c.name} up`"
              @click="move(i, -1)"
            >
              ▲
            </button>
            <button
              type="button"
              class="cursor-pointer text-subtle hover:text-ink disabled:opacity-30"
              :disabled="i === ownCalendars.length - 1"
              :aria-label="`Move ${c.name} down`"
              @click="move(i, 1)"
            >
              ▼
            </button>
          </div>
          <label
            class="relative size-7 shrink-0 cursor-pointer rounded-full"
            :style="{ backgroundColor: c.color }"
            title="Change color"
          >
            <span class="sr-only">Color of {{ c.name }}</span>
            <select
              class="absolute inset-0 cursor-pointer opacity-0"
              :value="c.color"
              @change="updateCalendar(c.id, { color: ($event.target as HTMLSelectElement).value })"
            >
              <option v-for="p in PALETTE" :key="p.value" :value="p.value">{{ p.name }}</option>
            </select>
          </label>
          <input
            :value="c.name"
            :class="[field.input, 'min-w-[140px] flex-1']"
            :aria-label="`Name of ${c.name}`"
            maxlength="80"
            @change="rename(c.id, ($event.target as HTMLInputElement).value)"
          />
          <span
            v-if="c.subscribed"
            class="w-full pl-[38px] text-px-12.5 max-[520px]:pl-0"
            :class="c.fetchError ? 'text-danger' : 'text-muted'"
          >
            {{
              c.fetchError
                ? `Couldn't read its link: ${c.fetchError}`
                : 'Subscribed: its events come from a link and are read-only'
            }}
          </span>
          <div class="flex gap-1.5">
            <button
              v-if="c.subscribed"
              type="button"
              :class="[iconButton, c.fetchError && 'text-danger']"
              :aria-label="`Link for ${c.name}`"
              :title="c.fetchError ?? 'Subscribed calendar: refresh or change its link'"
              :data-testid="`subscription-${c.name}`"
              @click="subscriptionFor = c"
            >
              <AlertTriangle v-if="c.fetchError" :size="15" />
              <Rss v-else :size="15" />
            </button>
            <button
              v-else
              type="button"
              :class="[iconButton, c.isDefault && 'text-brand']"
              :aria-pressed="c.isDefault"
              :aria-label="
                c.isDefault ? `${c.name} is the default calendar` : `Make ${c.name} the default`
              "
              :title="c.isDefault ? 'Default calendar' : 'Make default'"
              @click="!c.isDefault && updateCalendar(c.id, { isDefault: true })"
            >
              <Star :size="15" :fill="c.isDefault ? 'currentColor' : 'none'" />
            </button>
            <button
              type="button"
              :class="iconButton"
              :aria-label="`Alarms for ${c.name}`"
              title="Alarms"
              :data-testid="`alarms-${c.name}`"
              @click="alarmsFor = c"
            >
              <Bell :size="15" />
            </button>
            <button
              type="button"
              :class="iconButton"
              :aria-label="`Share ${c.name}`"
              title="Share"
              :data-testid="`share-${c.name}`"
              @click="sharing = c"
            >
              <Users :size="15" />
            </button>
            <button
              type="button"
              :class="iconButton"
              :aria-label="`Private address for ${c.name}`"
              title="Subscribe from other apps"
              :data-testid="`feed-${c.name}`"
              @click="feedFor = c"
            >
              <Link :size="15" />
            </button>
            <button
              type="button"
              :class="iconButton"
              :aria-label="`Export ${c.name}`"
              title="Export as .ics"
              @click="exportOne(c)"
            >
              <Download :size="15" />
            </button>
            <button
              type="button"
              :class="iconButton"
              :aria-label="`Delete ${c.name}`"
              :disabled="!canDelete(c)"
              :title="canDelete(c) ? 'Delete' : 'Keep at least one calendar of your own'"
              @click="remove(c)"
            >
              <Trash2 :size="15" />
            </button>
          </div>
        </li>
      </ul>
    </Section>

    <Section
      v-if="shared.length"
      title="Shared with you"
      description="The color and whether it shows are yours to set."
    >
      <ul class="flex flex-col divide-y divide-line rounded-card border border-line">
        <li
          v-for="c in shared"
          :key="c.id"
          class="flex flex-wrap items-center gap-2.5 px-3.5 py-3"
          :data-testid="`shared-${c.name}`"
        >
          <label
            class="relative size-7 shrink-0 cursor-pointer rounded-full"
            :style="{ backgroundColor: c.color }"
            title="Change color"
          >
            <span class="sr-only">Color of {{ c.name }}</span>
            <select
              class="absolute inset-0 cursor-pointer opacity-0"
              :value="c.color"
              @change="updateCalendar(c.id, { color: ($event.target as HTMLSelectElement).value })"
            >
              <option v-for="p in PALETTE" :key="p.value" :value="p.value">{{ p.name }}</option>
            </select>
          </label>
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="truncate text-sm font-medium">{{ c.name }}</span>
            <span class="truncate text-px-12.5 text-muted">
              {{ c.owner?.name || c.owner?.email }} ·
              {{ c.subscribed ? 'subscribed' : c.role === 'edit' ? 'you can edit' : 'view only' }}
            </span>
          </span>
          <button
            type="button"
            :class="iconButton"
            :aria-label="`Alarms for ${c.name}`"
            title="Alarms"
            @click="alarmsFor = c"
          >
            <Bell :size="15" />
          </button>
          <button
            type="button"
            :class="iconButton"
            :aria-label="`Export ${c.name}`"
            title="Export as .ics"
            @click="exportOne(c)"
          >
            <Download :size="15" />
          </button>
          <button
            type="button"
            :class="iconButton"
            :aria-label="`Remove ${c.name}`"
            title="Remove from my calendars"
            @click="leave(c)"
          >
            <LogOut :size="15" />
          </button>
        </li>
      </ul>
    </Section>

    <Section
      title="Import"
      description="Add events from an .ics file, as Google Calendar, Apple Calendar and Outlook export them."
    >
      <div class="flex flex-wrap items-end gap-2.5">
        <label :class="[field.wrapper, 'min-w-[180px] flex-1']">
          <span :class="field.label">Into</span>
          <select v-model="importTo" :class="field.input" data-testid="import-calendar">
            <option v-for="c in writableCalendars" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
        </label>
        <input
          ref="fileInput"
          type="file"
          accept=".ics,text/calendar"
          class="sr-only"
          data-testid="import-file"
          @change="onFile"
        />
        <button
          type="button"
          :class="button({ variant: 'secondary' })"
          :disabled="importing || !importTo"
          @click="fileInput?.click()"
        >
          <Upload :size="15" /> {{ importing ? 'Importing…' : 'Choose a file' }}
        </button>
      </div>
    </Section>

    <Section
      title="Subscribe to a calendar"
      description="Follow a calendar from another app by its link: a team calendar, a class timetable, holidays. Its events show here read-only, kept up to date, and ring alarms like your own."
    >
      <form class="flex flex-col gap-3" @submit.prevent="subscribe">
        <label :class="field.wrapper">
          <span :class="field.label">Link</span>
          <input
            v-model="subLink"
            :class="field.input"
            type="text"
            inputmode="url"
            autocapitalize="off"
            autocomplete="off"
            spellcheck="false"
            placeholder="webcal:// or https://… .ics link"
            data-testid="subscribe-link"
          />
          <span :class="field.hint">
            Most calendar apps share one from the calendar's sharing or export settings (an iCal or
            .ics address, often starting with webcal://). If the link hides event details, events
            show as “Busy”.
          </span>
        </label>
        <label :class="field.wrapper">
          <span :class="field.label">Name</span>
          <input
            v-model="subName"
            :class="field.input"
            placeholder="Team, Holidays…"
            maxlength="80"
            data-testid="subscribe-name"
          />
        </label>
        <div class="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Color">
          <button
            v-for="p in PALETTE"
            :key="p.value"
            type="button"
            role="radio"
            :aria-checked="subColor === p.value"
            :aria-label="p.name"
            :title="p.name"
            class="size-7 cursor-pointer rounded-full ring-offset-2 ring-offset-card aria-checked:ring-2 aria-checked:ring-ink"
            :style="{ backgroundColor: p.value }"
            @click="subColor = p.value"
          />
        </div>
        <div>
          <button
            type="submit"
            :class="button()"
            :disabled="!subLink.trim() || subscribing"
            data-testid="subscribe-submit"
          >
            <Rss :size="15" /> {{ subscribing ? 'Reading the link…' : 'Subscribe' }}
          </button>
        </div>
      </form>
    </Section>

    <Section title="Add a calendar">
      <form class="flex flex-col gap-3" @submit.prevent="add">
        <label :class="field.wrapper">
          <span :class="field.label">Name</span>
          <input
            v-model="newName"
            :class="field.input"
            placeholder="Family, Gym, Side project…"
            maxlength="80"
            data-testid="new-calendar-name"
          />
        </label>
        <div class="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Color">
          <button
            v-for="p in PALETTE"
            :key="p.value"
            type="button"
            role="radio"
            :aria-checked="newColor === p.value"
            :aria-label="p.name"
            :title="p.name"
            class="size-7 cursor-pointer rounded-full ring-offset-2 ring-offset-card aria-checked:ring-2 aria-checked:ring-ink"
            :style="{ backgroundColor: p.value }"
            @click="newColor = p.value"
          />
        </div>
        <div>
          <button type="submit" :class="button()" :disabled="!newName.trim()">Add calendar</button>
        </div>
      </form>
    </Section>

    <ShareDialog v-if="sharing" :calendar="sharing" @close="sharing = null" />
    <FeedDialog v-if="feedFor" :calendar="feedFor" @close="feedFor = null" />
    <AlarmDialog v-if="alarmsFor" :calendar-id="alarmsFor.id" @close="alarmsFor = null" />
    <SubscriptionDialog
      v-if="subscriptionFor"
      :calendar="subscriptionFor"
      @close="subscriptionFor = null"
    />
  </div>
</template>

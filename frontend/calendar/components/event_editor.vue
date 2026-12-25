<script setup lang="ts">
/** Adding or changing an event: times, repeat, calendar, color, place, reminders and notes. */
import { computed, ref, watch } from 'vue'
import { DateTime } from 'luxon'
import { Bell, Link2, MapPin, Plus, Repeat, Text, Trash2, X } from '@lucide/vue'
import Modal from '~/calendar/components/modal.vue'
import {
  WEEKDAYS,
  nthWeekday,
  weekdayCode,
  type RepeatOptions,
  type Weekday,
} from '@shared/calendar/recurrence'
import {
  ALL_DAY_REMINDERS,
  TIMED_REMINDERS,
  closeEditor,
  draftProblems,
  ui,
} from '~/calendar/lib/editor'
import { removeOccurrence, saveEditor } from '~/calendar/lib/actions'
import { store, user, writableCalendars } from '~/calendar/lib/store'
import { PALETTE } from '~/calendar/lib/colors'
import { minutesToText, zone } from '~/calendar/lib/time'
import { button, field, iconButton } from '~/styles'

const editor = computed(() => ui.editor!)
const draft = computed(() => ui.editor!.draft)
const isNew = computed(() => !editor.value.eventId)
const tried = ref(false)
const problems = computed(() => draftProblems(draft.value))

/* ---------------------------------- Times --------------------------------- */

const D = 'yyyy-MM-dd'
const T = 'HH:mm'

function startOf(d = draft.value) {
  return DateTime.fromISO(`${d.startDate}T${d.allDay ? '00:00' : d.startTime}`)
}
function endOf(d = draft.value) {
  return DateTime.fromISO(`${d.endDate}T${d.allDay ? '00:00' : d.endTime}`)
}

/** Moving the start moves the end with it, keeping the length. */
let lastStart = startOf()
watch(
  () => [draft.value.startDate, draft.value.startTime],
  () => {
    const start = startOf()
    if (!start.isValid || !lastStart.isValid) return
    const end = endOf().plus(start.diff(lastStart))
    if (end.isValid) {
      draft.value.endDate = end.toFormat(D)
      if (!draft.value.allDay) draft.value.endTime = end.toFormat(T)
    }
    lastStart = start
  }
)

watch(
  () => draft.value.allDay,
  (allDay) => {
    const d = draft.value
    if (allDay) {
      if (endOf() <= startOf()) d.endDate = d.startDate
      d.reminders = []
    } else {
      if (d.startTime === d.endTime && d.startDate === d.endDate) {
        const end = DateTime.fromISO(`${d.startDate}T${d.startTime}`).plus({
          minutes: user.value?.defaultDuration ?? 60,
        })
        d.endDate = end.toFormat(D)
        d.endTime = end.toFormat(T)
      }
      const reminder = user.value?.defaultReminder
      d.reminders = reminder !== null && reminder !== undefined ? [reminder] : []
    }
    lastStart = startOf()
  }
)

const showZone = ref(draft.value.timeZone !== zone.value)
const zones = (() => {
  try {
    return (Intl as any).supportedValuesOf('timeZone') as string[]
  } catch {
    return [zone.value, 'UTC']
  }
})()

/* --------------------------------- Repeat --------------------------------- */

type Preset =
  'none' | 'daily' | 'weekly' | 'weekdays' | 'monthly-day' | 'monthly-weekday' | 'yearly' | 'custom'

const startDay = computed(() => DateTime.fromISO(draft.value.startDate))
const DAY_NAMES: Record<Weekday, string> = {
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
  SU: 'Sunday',
}
const ORDINAL: Record<number, string> = {
  1: 'first',
  2: 'second',
  3: 'third',
  4: 'fourth',
  [-1]: 'last',
}

const presets = computed(() => {
  const day = startDay.value.isValid ? startDay.value : DateTime.now()
  const weekday = DAY_NAMES[weekdayCode(day.weekday)]
  return [
    { value: 'none', label: 'Does not repeat' },
    { value: 'daily', label: 'Every day' },
    { value: 'weekly', label: `Every week on ${weekday}` },
    { value: 'weekdays', label: 'Every weekday (Monday to Friday)' },
    { value: 'monthly-day', label: `Every month on day ${day.day}` },
    {
      value: 'monthly-weekday',
      label: `Every month on the ${ORDINAL[nthWeekday(day)]} ${weekday}`,
    },
    { value: 'yearly', label: `Every year on ${day.toFormat('MMMM d')}` },
    { value: 'custom', label: 'Custom…' },
  ] as { value: Preset; label: string }[]
})

const base = (o: Partial<RepeatOptions>): RepeatOptions => ({
  freq: 'WEEKLY',
  interval: 1,
  byDay: [],
  monthlyBy: 'day',
  end: 'never',
  until: null,
  count: null,
  ...o,
})

function presetOf(r: RepeatOptions | null): Preset {
  if (!r) return 'none'
  if (r.interval !== 1 || r.end !== 'never') return 'custom'
  const code = weekdayCode(startDay.value.weekday || 1)
  if (r.freq === 'DAILY') return 'daily'
  if (r.freq === 'WEEKLY') {
    const days = [...r.byDay].sort().join()
    if (days === [code].join()) return 'weekly'
    if (days === ['FR', 'MO', 'TH', 'TU', 'WE'].join()) return 'weekdays'
    return 'custom'
  }
  if (r.freq === 'MONTHLY') return r.monthlyBy === 'weekday' ? 'monthly-weekday' : 'monthly-day'
  return 'yearly'
}

const customOpen = ref(presetOf(draft.value.repeat) === 'custom')
const preset = computed<Preset>({
  get: () => (customOpen.value ? 'custom' : presetOf(draft.value.repeat)),
  set: (value) => {
    const code = weekdayCode(startDay.value.weekday || 1)
    customOpen.value = value === 'custom'
    const d = draft.value
    switch (value) {
      case 'none':
        d.repeat = null
        break
      case 'daily':
        d.repeat = base({ freq: 'DAILY' })
        break
      case 'weekly':
        d.repeat = base({ freq: 'WEEKLY', byDay: [code] })
        break
      case 'weekdays':
        d.repeat = base({ freq: 'WEEKLY', byDay: ['MO', 'TU', 'WE', 'TH', 'FR'] })
        break
      case 'monthly-day':
        d.repeat = base({ freq: 'MONTHLY', monthlyBy: 'day' })
        break
      case 'monthly-weekday':
        d.repeat = base({ freq: 'MONTHLY', monthlyBy: 'weekday' })
        break
      case 'yearly':
        d.repeat = base({ freq: 'YEARLY' })
        break
      case 'custom':
        d.repeat ??= base({ freq: 'WEEKLY', byDay: [code] })
    }
  },
})

function toggleDay(day: Weekday) {
  const r = draft.value.repeat
  if (!r) return
  r.byDay = r.byDay.includes(day) ? r.byDay.filter((d) => d !== day) : [...r.byDay, day]
  if (!r.byDay.length) r.byDay = [weekdayCode(startDay.value.weekday || 1)]
}

watch(
  () => draft.value.repeat?.end,
  (end) => {
    const r = draft.value.repeat
    if (!r) return
    if (end === 'until' && !r.until) r.until = startDay.value.plus({ months: 3 }).toFormat(D)
    if (end === 'count' && !r.count) r.count = 10
  }
)

/* -------------------------------- Reminders ------------------------------- */

const reminderOptions = computed(() =>
  draft.value.allDay
    ? ALL_DAY_REMINDERS
    : TIMED_REMINDERS.map((m) => ({
        value: m,
        label: m === 0 ? 'At the start' : `${minutesToText(m)} before`,
      }))
)

function addReminder() {
  const used = new Set(draft.value.reminders)
  const next = reminderOptions.value.find((o) => !used.has(o.value))
  if (next) draft.value.reminders.push(next.value)
}

/* ---------------------------------- Save ---------------------------------- */

const saving = ref(false)
async function save() {
  tried.value = true
  if (Object.keys(problems.value).length) return
  saving.value = true
  try {
    await saveEditor()
  } finally {
    saving.value = false
  }
}

async function remove() {
  const id = editor.value.eventId
  const event = id ? store.events[id] : undefined
  if (!event) return
  if (
    await removeOccurrence({
      event,
      occurrenceStart: editor.value.occurrenceStart ?? event.startsAt,
    })
  )
    closeEditor()
}

const calendarColor = computed(() => store.calendars[draft.value.calendarId]?.color ?? '#6a8cff')
const row = 'flex items-start gap-3'
const rowIcon = 'mt-[11px] shrink-0 text-muted'
</script>

<template>
  <Modal :title="isNew ? 'New event' : 'Edit event'" width="560px" @close="closeEditor">
    <form id="event-form" class="flex flex-col gap-4 px-5 py-4" novalidate @submit.prevent="save">
      <label :class="field.wrapper">
        <span class="sr-only">Title</span>
        <input
          v-model="draft.title"
          name="title"
          placeholder="Add a title"
          maxlength="200"
          :class="[field.input, 'h-11 text-px-17 font-semibold pointer-coarse:text-px-17']"
          :aria-invalid="tried && !!problems.title"
          data-autofocus
          autocomplete="off"
        />
        <span v-if="tried && problems.title" :class="field.error">{{ problems.title }}</span>
      </label>

      <!-- When -->
      <div class="flex flex-col gap-2.5 rounded-card border border-line p-3.5">
        <label class="flex cursor-pointer items-center justify-between gap-3 text-sm font-medium">
          All day
          <span class="relative inline-flex">
            <input
              v-model="draft.allDay"
              type="checkbox"
              name="allDay"
              class="peer sr-only"
              role="switch"
            />
            <span
              class="h-[22px] w-[38px] rounded-full bg-line-2 transition-colors peer-checked:bg-btn peer-focus-visible:shadow-[0_0_0_3px_var(--ring)]"
            />
            <span
              class="absolute top-[3px] left-[3px] size-4 rounded-full bg-white shadow transition-transform peer-checked:translate-x-4"
            />
          </span>
        </label>
        <div class="grid grid-cols-[52px_minmax(0,1fr)_auto] items-center gap-2">
          <span :class="field.label">Starts</span>
          <input
            v-model="draft.startDate"
            type="date"
            name="startDate"
            :class="field.input"
            aria-label="Start date"
          />
          <input
            v-if="!draft.allDay"
            v-model="draft.startTime"
            type="time"
            step="300"
            name="startTime"
            :class="[field.input, 'w-[118px]']"
            aria-label="Start time"
          />
          <span v-else />
          <span :class="field.label">Ends</span>
          <input
            v-model="draft.endDate"
            type="date"
            name="endDate"
            :class="field.input"
            aria-label="End date"
            :aria-invalid="tried && !!problems.end"
          />
          <input
            v-if="!draft.allDay"
            v-model="draft.endTime"
            type="time"
            step="300"
            name="endTime"
            :class="[field.input, 'w-[118px]']"
            aria-label="End time"
            :aria-invalid="tried && !!problems.end"
          />
          <span v-else />
        </div>
        <span v-if="tried && problems.end" :class="field.error">{{ problems.end }}</span>
        <div v-if="!draft.allDay" class="text-px-12.5 text-muted">
          <button
            v-if="!showZone"
            type="button"
            class="cursor-pointer underline decoration-line-2 underline-offset-3 hover:text-ink"
            @click="showZone = true"
          >
            Time zone: {{ draft.timeZone.replaceAll('_', ' ') }}
          </button>
          <label v-else :class="field.wrapper">
            <span :class="field.label">Time zone</span>
            <select v-model="draft.timeZone" name="timeZone" :class="field.input">
              <option v-for="z in zones" :key="z" :value="z">{{ z.replaceAll('_', ' ') }}</option>
            </select>
          </label>
        </div>
      </div>

      <!-- Repeat -->
      <div :class="row">
        <Repeat :size="17" :class="rowIcon" aria-hidden="true" />
        <div class="flex min-w-0 flex-1 flex-col gap-2.5">
          <label :class="field.wrapper">
            <span class="sr-only">Repeat</span>
            <select v-model="preset" name="repeat" :class="field.input" data-testid="repeat-select">
              <option v-for="p in presets" :key="p.value" :value="p.value">{{ p.label }}</option>
            </select>
          </label>
          <div
            v-if="preset === 'custom' && draft.repeat"
            class="flex flex-col gap-3 rounded-card border border-line p-3.5"
            data-testid="repeat-custom"
          >
            <div class="flex flex-wrap items-center gap-2 text-sm">
              Every
              <input
                v-model.number="draft.repeat.interval"
                type="number"
                min="1"
                max="99"
                name="interval"
                :class="[field.input, 'w-[72px]']"
                aria-label="Interval"
              />
              <select
                v-model="draft.repeat.freq"
                name="freq"
                :class="[field.input, 'w-auto']"
                aria-label="Unit"
              >
                <option value="DAILY">{{ draft.repeat.interval > 1 ? 'days' : 'day' }}</option>
                <option value="WEEKLY">{{ draft.repeat.interval > 1 ? 'weeks' : 'week' }}</option>
                <option value="MONTHLY">
                  {{ draft.repeat.interval > 1 ? 'months' : 'month' }}
                </option>
                <option value="YEARLY">{{ draft.repeat.interval > 1 ? 'years' : 'year' }}</option>
              </select>
            </div>
            <div
              v-if="draft.repeat.freq === 'WEEKLY'"
              class="flex flex-wrap gap-1.5"
              role="group"
              aria-label="On these days"
            >
              <button
                v-for="day in WEEKDAYS"
                :key="day"
                type="button"
                :aria-pressed="draft.repeat.byDay.includes(day)"
                :aria-label="DAY_NAMES[day]"
                class="inline-grid size-9 cursor-pointer place-items-center rounded-full border border-line-2 text-px-12.5 font-medium text-muted transition-colors aria-pressed:border-transparent aria-pressed:bg-btn aria-pressed:text-btn-fg"
                @click="toggleDay(day)"
              >
                {{ DAY_NAMES[day].slice(0, 2) }}
              </button>
            </div>
            <div v-if="draft.repeat.freq === 'MONTHLY'" class="flex flex-col gap-1.5 text-sm">
              <label class="flex cursor-pointer items-center gap-2"
                ><input
                  v-model="draft.repeat.monthlyBy"
                  type="radio"
                  value="day"
                  class="accent-[var(--btn)]"
                />
                On day {{ startDay.day }}</label
              >
              <label class="flex cursor-pointer items-center gap-2"
                ><input
                  v-model="draft.repeat.monthlyBy"
                  type="radio"
                  value="weekday"
                  class="accent-[var(--btn)]"
                />
                On the {{ ORDINAL[nthWeekday(startDay)] }}
                {{ DAY_NAMES[weekdayCode(startDay.weekday || 1)] }}</label
              >
            </div>
            <fieldset class="flex flex-col gap-1.5 text-sm">
              <legend :class="[field.label, 'mb-1.5']">Ends</legend>
              <label class="flex h-9 cursor-pointer items-center gap-2"
                ><input
                  v-model="draft.repeat.end"
                  type="radio"
                  value="never"
                  class="accent-[var(--btn)]"
                />
                Never</label
              >
              <label class="flex h-9 cursor-pointer items-center gap-2">
                <input
                  v-model="draft.repeat.end"
                  type="radio"
                  value="until"
                  class="accent-[var(--btn)]"
                />
                On
                <input
                  v-if="draft.repeat.end === 'until'"
                  v-model="draft.repeat.until"
                  type="date"
                  name="until"
                  :class="[field.input, 'h-9 w-auto']"
                  aria-label="Last day"
                />
              </label>
              <label class="flex h-9 cursor-pointer items-center gap-2">
                <input
                  v-model="draft.repeat.end"
                  type="radio"
                  value="count"
                  class="accent-[var(--btn)]"
                />
                After
                <template v-if="draft.repeat.end === 'count'">
                  <input
                    v-model.number="draft.repeat.count"
                    type="number"
                    min="1"
                    max="999"
                    name="count"
                    :class="[field.input, 'h-9 w-[72px]']"
                    aria-label="Number of times"
                  />
                  times
                </template>
              </label>
            </fieldset>
          </div>
        </div>
      </div>

      <!-- Calendar and color -->
      <div :class="row">
        <span
          class="mt-[13px] ml-[2px] size-3.5 shrink-0 rounded-[4px]"
          :style="{ backgroundColor: draft.color ?? calendarColor }"
          aria-hidden="true"
        />
        <div class="flex min-w-0 flex-1 flex-col gap-2.5">
          <label :class="field.wrapper">
            <span class="sr-only">Calendar</span>
            <select v-model="draft.calendarId" name="calendar" :class="field.input">
              <option v-for="c in writableCalendars" :key="c.id" :value="c.id">
                {{ c.name }}{{ c.owner ? ` (${c.owner.name || c.owner.email || 'someone'})` : '' }}
              </option>
            </select>
          </label>
          <label class="flex items-center gap-2 text-sm text-ink-2">
            Show me as
            <select v-model="draft.busy" name="busy" :class="[field.input, 'h-9 w-auto']">
              <option :value="true">Busy</option>
              <option :value="false">Free</option>
            </select>
          </label>
          <div class="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Color">
            <button
              type="button"
              role="radio"
              :aria-checked="draft.color === null"
              class="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-line-2 px-2.5 text-px-12 text-muted aria-checked:border-ink aria-checked:text-ink"
              @click="draft.color = null"
            >
              <span class="size-3 rounded-full" :style="{ backgroundColor: calendarColor }" />
              Calendar color
            </button>
            <button
              v-for="c in PALETTE"
              :key="c.value"
              type="button"
              role="radio"
              :aria-checked="draft.color === c.value"
              :aria-label="c.name"
              :title="c.name"
              class="size-7 cursor-pointer rounded-full ring-offset-2 ring-offset-card aria-checked:ring-2 aria-checked:ring-ink"
              :style="{ backgroundColor: c.value }"
              @click="draft.color = c.value"
            />
          </div>
        </div>
      </div>

      <!-- Where -->
      <label :class="row">
        <MapPin :size="17" :class="rowIcon" aria-hidden="true" />
        <span class="sr-only">Location</span>
        <input
          v-model="draft.location"
          name="location"
          placeholder="Add a place"
          maxlength="300"
          :class="[field.input, 'flex-1']"
          autocomplete="off"
        />
      </label>

      <!-- Link -->
      <label :class="row">
        <Link2 :size="17" :class="rowIcon" aria-hidden="true" />
        <span class="flex min-w-0 flex-1 flex-col gap-1.5">
          <span class="sr-only">Link</span>
          <input
            v-model="draft.url"
            name="url"
            type="url"
            inputmode="url"
            placeholder="Add a video call or web link"
            maxlength="2000"
            :class="field.input"
            :aria-invalid="tried && !!problems.url"
            autocomplete="off"
          />
          <span v-if="tried && problems.url" :class="field.error">{{ problems.url }}</span>
        </span>
      </label>

      <!-- Reminders -->
      <div :class="row">
        <Bell :size="17" :class="rowIcon" aria-hidden="true" />
        <div class="flex min-w-0 flex-1 flex-col gap-2">
          <div v-for="(_, i) in draft.reminders" :key="i" class="flex items-center gap-2">
            <select
              v-model.number="draft.reminders[i]"
              :class="[field.input, 'flex-1']"
              :aria-label="`Reminder ${i + 1}`"
            >
              <option v-for="o in reminderOptions" :key="o.value" :value="o.value">
                {{ o.label }}
              </option>
            </select>
            <button
              type="button"
              :class="iconButton"
              :aria-label="`Remove reminder ${i + 1}`"
              @click="draft.reminders.splice(i, 1)"
            >
              <X :size="15" />
            </button>
          </div>
          <button
            v-if="draft.reminders.length < 5"
            type="button"
            class="inline-flex h-10 cursor-pointer items-center gap-1.5 self-start text-sm font-medium text-muted hover:text-ink"
            @click="addReminder"
          >
            <Plus :size="15" />
            {{ draft.reminders.length ? 'Add another reminder' : 'Add a reminder' }}
          </button>
        </div>
      </div>

      <!-- Notes -->
      <label :class="row">
        <Text :size="17" :class="rowIcon" aria-hidden="true" />
        <span class="sr-only">Notes</span>
        <textarea
          v-model="draft.description"
          name="notes"
          rows="3"
          placeholder="Add notes"
          maxlength="10000"
          :class="[field.input, 'h-auto min-h-[84px] flex-1 resize-y py-2.5 leading-normal']"
        />
      </label>
    </form>

    <template #footer>
      <button
        v-if="!isNew"
        type="button"
        :class="[button({ variant: 'quietDanger' }), 'mr-auto']"
        data-testid="editor-delete"
        @click="remove"
      >
        <Trash2 :size="15" /> Delete
      </button>
      <button type="button" :class="button({ variant: 'secondary' })" @click="closeEditor">
        Cancel
      </button>
      <button
        type="submit"
        form="event-form"
        :class="button()"
        :disabled="saving"
        data-testid="editor-save"
      >
        Save
      </button>
    </template>
  </Modal>
</template>

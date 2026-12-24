<script setup lang="ts">
// /compare: how Chatter's security and privacy compare with Signal's and
// WhatsApp's. Public, signed in or not, and shown without asking the server
// (a `local` route): everything is in ~/lib/comparison.
import { computed, nextTick, ref } from 'vue'
import MarketingLayout from '~/layouts/marketing.vue'
import RadarChart from '~/components/compare/radar_chart.vue'
import RatingMark from '~/components/compare/rating_mark.vue'
import { useTitle } from '~/composables/use_title'
import {
  APP_COLORS,
  APP_DASHES,
  APP_NAMES,
  APPS,
  CATEGORIES,
  CHATTER_GAPS,
  CHECKED_ON,
  EXPOSURE_LABELS,
  RATING_LABELS,
  ROWS,
  SERVER_VIEW,
  SOURCES,
  tally,
  type AppId,
  type CategoryId,
  type Exposure,
  type Rating,
  type SourceId,
} from '@shared/comparison'
import { button, link } from '~/styles'
import { tagText } from '~/styles/text'

defineOptions({ layout: MarketingLayout })
useTitle('How Chatter compares')

const category = ref<CategoryId | 'all'>('all')
const shown = ref<AppId[]>([...APPS])
const onlyDifferences = ref(false)
const expanded = ref(new Set<string>())

const categoryName = computed(() =>
  category.value === 'all'
    ? 'every category'
    : CATEGORIES.find((c) => c.id === category.value)!.name.toLowerCase()
)

function toggleApp(app: AppId) {
  const on = shown.value.includes(app)
  // Always keep one, or there's nothing to compare.
  if (on && shown.value.length === 1) return
  shown.value = on
    ? shown.value.filter((a) => a !== app)
    : APPS.filter((a) => a === app || shown.value.includes(a))
}

const inCategory = computed(() =>
  category.value === 'all' ? ROWS : ROWS.filter((row) => row.category === category.value)
)

/** Rows where the shown apps don't all have the same rating. */
const differs = (row: (typeof ROWS)[number]) =>
  new Set(shown.value.map((app) => row.cells[app].rating)).size > 1

const visibleRows = computed(() =>
  onlyDifferences.value ? inCategory.value.filter(differs) : inCategory.value
)

const groups = computed(() =>
  CATEGORIES.map((c) => ({
    ...c,
    rows: visibleRows.value.filter((row) => row.category === c.id),
  })).filter((group) => group.rows.length > 0)
)

const scores = computed(() => APPS.map((app) => ({ app, ...tally(inCategory.value, app) })))

const shares = computed(
  () =>
    Object.fromEntries(
      APPS.map((app) => [
        app,
        CATEGORIES.map((c) => {
          const { points, possible } = tally(
            ROWS.filter((row) => row.category === c.id),
            app
          )
          return possible ? points / possible : 0
        }),
      ])
    ) as Record<AppId, number[]>
)

function toggleRow(id: string) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

const allExpanded = computed(() => visibleRows.value.every((row) => expanded.value.has(row.id)))
function toggleAll() {
  expanded.value = allExpanded.value ? new Set() : new Set(visibleRows.value.map((row) => row.id))
}

/** From the "what the server sees" chart: open that row in the table and go to it. */
async function showRow(id: string) {
  category.value = 'all'
  onlyDifferences.value = false
  expanded.value = new Set([...expanded.value, id])
  await nextTick()
  const element = document.getElementById(`row-${id}`)
  element?.scrollIntoView({ block: 'center' })
  element?.querySelector('button')?.focus({ preventScroll: true })
}

/** Sources are numbered in the order they're listed at the bottom. */
const SOURCE_IDS = Object.keys(SOURCES) as SourceId[]
const sourceNumber = (id: SourceId) => SOURCE_IDS.indexOf(id) + 1

const RING = 2 * Math.PI * 26

const EXPOSURE_COLORS: Record<Exposure, string> = {
  hidden: 'text-ok',
  partly: 'text-warn',
  seen: 'text-danger',
}

const LEGEND: Rating[] = ['strong', 'partial', 'weak', 'none']

const BAR_COLORS: Record<Exclude<Rating, 'none'>, string> = {
  strong: 'bg-ok',
  partial: 'bg-warn',
  weak: 'bg-danger',
}

const card =
  'rounded-card border border-line-2 bg-card shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_30px_60px_-48px_rgba(10,10,11,0.45)] dark:shadow-[0_30px_70px_-50px_rgba(0,0,0,0.8)]'
const chip =
  'inline-flex h-8 cursor-pointer items-center gap-2 rounded-full border px-3 text-px-13 font-medium transition-[background-color,border-color,color] duration-150 focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:outline-none'
const chipOn = 'border-ink bg-ink text-card'
const chipOff = 'border-line-2 bg-card text-muted hover:border-ink hover:text-ink'
const heading = 'text-px-22 font-normal tracking-[0.2px] text-balance'
</script>

<template>
  <div
    class="mx-auto w-full max-w-[1100px] px-[30px] pt-[calc(104px+env(safe-area-inset-top))] pb-20 max-[640px]:px-5"
  >
    <!-- Intro -->
    <header class="max-w-[720px] motion-safe:animate-rise">
      <span :class="[tagText, 'text-brand']">Security and privacy</span>
      <h1
        class="mt-2 text-px-40 leading-[1.08] font-normal tracking-[0.2px] text-balance max-[640px]:text-px-32"
      >
        How Chatter compares with Signal and WhatsApp
      </h1>
      <p class="mt-4 text-px-15.5 leading-[1.6] text-pretty text-ink-2">
        All three encrypt your messages end to end. They differ in what the server can learn about
        you, how they hold up against future quantum computers, and how far you can check their
        claims. Chatter's side comes from its own code; Signal's and WhatsApp's from their published
        documents, checked {{ CHECKED_ON }}.
      </p>
      <p
        class="mt-5 rounded-ui border border-line-2 bg-card px-4 py-3 text-px-13.5 leading-[1.55] text-pretty text-ink-2"
      >
        <strong class="font-bold text-ink">Read this first:</strong> Chatter started as an
        educational project and hasn't been independently audited. Signal and WhatsApp are used by
        hundreds of millions of people and have had years of outside scrutiny. A design that looks
        strong on paper can still have flaws nobody has found yet.
      </p>
    </header>

    <!-- Controls -->
    <div class="mt-10 flex flex-col gap-3">
      <div role="group" aria-label="Category" class="flex flex-wrap gap-2">
        <button
          type="button"
          :class="[chip, category === 'all' ? chipOn : chipOff]"
          :aria-pressed="category === 'all'"
          @click="category = 'all'"
        >
          All categories
        </button>
        <button
          v-for="c in CATEGORIES"
          :key="c.id"
          type="button"
          :class="[chip, category === c.id ? chipOn : chipOff]"
          :aria-pressed="category === c.id"
          @click="category = c.id"
        >
          {{ c.name }}
        </button>
      </div>
      <div role="group" aria-label="Apps to compare" class="flex flex-wrap items-center gap-2">
        <span class="mr-1 text-px-13 text-muted">Compare</span>
        <button
          v-for="app in APPS"
          :key="app"
          type="button"
          :class="[
            chip,
            shown.includes(app) ? 'border-line-2 bg-card text-ink' : chipOff + ' opacity-60',
          ]"
          :aria-pressed="shown.includes(app)"
          @click="toggleApp(app)"
        >
          <svg
            viewBox="0 0 22 8"
            class="h-2 w-[22px]"
            :style="{ color: APP_COLORS[app] }"
            aria-hidden="true"
          >
            <line
              x1="1"
              y1="4"
              x2="21"
              y2="4"
              stroke="currentColor"
              stroke-width="2.5"
              stroke-linecap="round"
              :stroke-dasharray="APP_DASHES[app]"
            />
          </svg>
          {{ APP_NAMES[app] }}
        </button>
      </div>
    </div>

    <!-- Scores and radar -->
    <section class="mt-6 grid gap-5 min-[900px]:grid-cols-[1.05fr_1fr]" aria-labelledby="overview">
      <div :class="[card, 'p-6 max-[640px]:p-4']">
        <h2 id="overview" class="text-px-15 font-[560]">Strengths by category</h2>
        <p class="mt-0.5 text-px-13 text-muted">
          Each app's share of the possible points. Pick a category's name to focus on it.
        </p>
        <RadarChart
          class="mt-2"
          :shares="shares"
          :apps="shown"
          :selected="category"
          @select="(c) => (category = c)"
        />
      </div>

      <div class="flex flex-col gap-3">
        <div
          v-for="score in scores"
          :key="score.app"
          :class="[
            card,
            'flex items-center gap-5 p-5 transition-opacity duration-200',
            !shown.includes(score.app) && 'opacity-45',
          ]"
        >
          <svg viewBox="0 0 64 64" class="size-16 shrink-0 -rotate-90" aria-hidden="true">
            <circle cx="32" cy="32" r="26" fill="none" class="stroke-line" stroke-width="7" />
            <circle
              cx="32"
              cy="32"
              r="26"
              fill="none"
              stroke-width="7"
              stroke-linecap="round"
              :style="{ color: APP_COLORS[score.app] }"
              stroke="currentColor"
              :stroke-dasharray="`${(score.percent / 100) * RING} ${RING}`"
              class="transition-[stroke-dasharray] duration-500"
            />
          </svg>
          <div class="min-w-0 flex-1">
            <div class="flex items-baseline justify-between gap-3">
              <h3 class="text-px-16 font-bold">{{ APP_NAMES[score.app] }}</h3>
              <span class="text-px-26 leading-none tabular-nums">
                {{ score.percent }}<span class="text-px-15 text-muted">%</span>
              </span>
            </div>
            <div
              class="mt-2.5 flex h-2 overflow-hidden rounded-full bg-line"
              role="img"
              :aria-label="`${APP_NAMES[score.app]} in ${categoryName}: ${score.counts.strong} strong, ${score.counts.partial} partial, ${score.counts.weak} weak or missing`"
            >
              <template v-for="rating in ['strong', 'partial', 'weak'] as const" :key="rating">
                <div
                  v-if="score.counts[rating]"
                  :class="[
                    BAR_COLORS[rating],
                    'h-full transition-[flex-grow] duration-500 not-last:mr-0.5',
                  ]"
                  :style="{ flexGrow: score.counts[rating] }"
                />
              </template>
            </div>
            <p class="mt-2 text-px-12.5 text-muted">
              {{ score.counts.strong }} strong · {{ score.counts.partial }} partial ·
              {{ score.counts.weak }} weak or missing<template v-if="score.counts.none">
                · {{ score.counts.none }} not offered</template
              >
            </p>
          </div>
        </div>
        <p class="px-1 text-px-12.5 leading-[1.55] text-pretty text-muted">
          A rough tally of {{ categoryName }}, not a security rating: every row counts the same
          (strong 2, partial 1, weak 0), and one flaw in an unaudited design can outweigh all of
          them.
        </p>
      </div>
    </section>

    <!-- What the server can see -->
    <section :class="[card, 'mt-5 p-6 max-[640px]:p-4']" aria-labelledby="server-view">
      <h2 id="server-view" class="text-px-15 font-[560]">What the company running it can see</h2>
      <p class="mt-0.5 text-px-13 text-muted">
        At a glance. Pick a line to see the details and sources below.
      </p>
      <!-- relative: so the rating marks' sr-only labels (absolute) scroll with the table. -->
      <div class="relative mt-5 overflow-x-auto">
        <table class="w-full min-w-[520px] border-collapse text-left">
          <thead>
            <tr>
              <th scope="col" class="pb-2 text-px-12.5 font-normal text-muted">
                <span class="sr-only">Information</span>
              </th>
              <th
                v-for="app in shown"
                :key="app"
                scope="col"
                class="w-[22%] pb-2 text-center text-px-13 font-bold"
              >
                {{ APP_NAMES[app] }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="line in SERVER_VIEW"
              :key="line.item"
              class="cursor-pointer border-t border-line transition-colors hover:bg-paper"
              @click="showRow(line.row)"
            >
              <th scope="row" class="py-2.5 pr-3 text-px-13.5 font-normal">
                <button type="button" :class="link" @click.stop="showRow(line.row)">
                  {{ line.item }}
                </button>
              </th>
              <td v-for="app in shown" :key="app" class="py-2.5 text-center">
                <span
                  :class="[
                    'inline-flex items-center justify-center',
                    EXPOSURE_COLORS[line.exposure[app]],
                  ]"
                  :title="EXPOSURE_LABELS[line.exposure[app]]"
                >
                  <svg viewBox="0 0 24 24" class="size-5" aria-hidden="true">
                    <path
                      d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linejoin="round"
                    />
                    <circle
                      v-if="line.exposure[app] !== 'hidden'"
                      cx="12"
                      cy="12"
                      r="3.2"
                      :fill="line.exposure[app] === 'seen' ? 'currentColor' : 'none'"
                      stroke="currentColor"
                      stroke-width="1.8"
                    />
                    <path
                      v-if="line.exposure[app] === 'hidden'"
                      d="M4 20L20 4"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                    />
                  </svg>
                  <span class="sr-only">{{ EXPOSURE_LABELS[line.exposure[app]] }}</span>
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <ul class="mt-4 flex flex-wrap gap-x-5 gap-y-1.5 text-px-12.5 text-muted">
        <li
          v-for="(label, exposure) in EXPOSURE_LABELS"
          :key="exposure"
          class="inline-flex items-center gap-1.5"
        >
          <span :class="['size-2 rounded-full bg-current', EXPOSURE_COLORS[exposure]]" />
          {{ label }}
        </li>
      </ul>
    </section>

    <!-- The full comparison -->
    <section class="mt-12" aria-labelledby="details">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="details" :class="heading">Feature by feature</h2>
          <p class="mt-1 text-px-13.5 text-muted">
            Open a row for the details and where each fact comes from.
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-3">
          <label class="inline-flex cursor-pointer items-center gap-2 text-px-13 text-ink-2">
            <input v-model="onlyDifferences" type="checkbox" class="size-4 accent-[var(--btn)]" />
            Only where they differ
          </label>
          <button
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            @click="toggleAll"
          >
            {{ allExpanded ? 'Close all' : 'Open all' }}
          </button>
        </div>
      </div>

      <ul class="mt-4 flex flex-wrap gap-x-5 gap-y-1.5" aria-label="Ratings">
        <li v-for="rating in LEGEND" :key="rating">
          <RatingMark :rating="rating" label />
        </li>
      </ul>

      <p v-if="groups.length === 0" class="mt-6 text-px-14 text-muted">
        They rate the same on everything here. Turn off "Only where they differ" to see it all.
      </p>

      <div v-for="group in groups" :key="group.id" :class="[card, 'mt-5 overflow-hidden']">
        <h3 class="border-b border-line bg-paper/60 px-5 py-3 text-px-14 font-bold">
          {{ group.name }}
        </h3>
        <!-- relative: as above, or the sr-only labels widen the page on phones. -->
        <div class="relative overflow-x-auto">
          <table class="w-full min-w-[720px] border-collapse text-left">
            <thead class="sr-only">
              <tr>
                <th scope="col">Feature</th>
                <th v-for="app in shown" :key="app" scope="col">{{ APP_NAMES[app] }}</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="row in group.rows" :key="row.id">
                <tr :id="`row-${row.id}`" class="border-t border-line first:border-t-0">
                  <th scope="row" class="w-[30%] px-5 py-3.5 align-top font-normal">
                    <button
                      type="button"
                      class="group flex w-full cursor-pointer items-start gap-2 text-left focus-visible:outline-none"
                      :aria-expanded="expanded.has(row.id)"
                      :aria-controls="`row-${row.id}-details`"
                      @click="toggleRow(row.id)"
                    >
                      <svg
                        viewBox="0 0 16 16"
                        :class="[
                          'mt-[3px] size-3.5 shrink-0 text-muted transition-transform duration-200',
                          expanded.has(row.id) && 'rotate-90',
                        ]"
                        aria-hidden="true"
                      >
                        <path
                          d="M6 3.5L10.5 8 6 12.5"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="1.8"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                      <span>
                        <span
                          class="block text-px-14 font-bold text-ink group-hover:underline group-focus-visible:underline"
                          >{{ row.feature }}</span
                        >
                        <span class="mt-0.5 block text-px-12.5 leading-[1.45] text-muted">{{
                          row.question
                        }}</span>
                      </span>
                    </button>
                  </th>
                  <td v-for="app in shown" :key="app" class="px-4 py-3.5 align-top">
                    <div class="flex items-start gap-2">
                      <RatingMark :rating="row.cells[app].rating" class="mt-px" />
                      <span class="text-px-13.5 leading-[1.45] text-ink-2">{{
                        row.cells[app].summary
                      }}</span>
                    </div>
                  </td>
                </tr>
                <tr v-if="expanded.has(row.id)" :id="`row-${row.id}-details`" class="bg-paper/50">
                  <td class="px-5 pb-4">
                    <span class="sr-only">Details for {{ row.feature }}</span>
                  </td>
                  <td v-for="app in shown" :key="app" class="px-4 pb-4 align-top">
                    <p class="text-px-12.5 font-medium text-muted">
                      {{ APP_NAMES[app] }} · {{ RATING_LABELS[row.cells[app].rating] }}
                    </p>
                    <p
                      v-if="row.cells[app].detail"
                      class="mt-1 text-px-13 leading-[1.55] text-pretty text-ink-2"
                    >
                      {{ row.cells[app].detail }}
                    </p>
                    <p class="mt-1.5 text-px-12 text-muted">
                      Source<template v-if="row.cells[app].sources.length > 1">s</template>:
                      <template v-for="(source, i) in row.cells[app].sources" :key="source">
                        <template v-if="i">, </template>
                        <a :href="`#source-${source}`" :class="link" :title="SOURCES[source].title"
                          >[{{ sourceNumber(source) }}]</a
                        >
                      </template>
                    </p>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- Where Chatter is weaker -->
    <section :class="[card, 'mt-12 p-6 max-[640px]:p-4']" aria-labelledby="gaps">
      <h2 id="gaps" :class="heading">Where Chatter falls short today</h2>
      <p class="mt-1 text-px-13.5 text-muted">
        Signal does better on most of these, and WhatsApp on some. Chatter's README lists the rest
        of its known limits.
      </p>
      <ul class="mt-4 grid gap-x-8 gap-y-2.5 min-[760px]:grid-cols-2">
        <li
          v-for="gap in CHATTER_GAPS"
          :key="gap"
          class="flex items-start gap-2.5 text-px-13.5 leading-[1.5] text-ink-2"
        >
          <RatingMark rating="weak" class="mt-0.5" />
          <span>{{ gap }}</span>
        </li>
      </ul>
    </section>

    <!-- Sources -->
    <section class="mt-12" aria-labelledby="sources">
      <h2 id="sources" :class="heading">Sources</h2>
      <p class="mt-1 text-px-13.5 text-muted">Checked {{ CHECKED_ON }}. Each opens in a new tab.</p>
      <ol class="mt-4 grid gap-x-8 gap-y-2 min-[760px]:grid-cols-2">
        <li
          v-for="(id, i) in SOURCE_IDS"
          :id="`source-${id}`"
          :key="id"
          class="flex scroll-mt-24 gap-2.5 text-px-13 leading-[1.45] target:font-bold"
        >
          <span class="w-5 shrink-0 text-right text-muted tabular-nums">{{ i + 1 }}.</span>
          <span>
            <a :href="SOURCES[id].url" target="_blank" rel="noopener noreferrer" :class="link">{{
              SOURCES[id].title
            }}</a>
            <span class="block text-px-12 text-muted">{{ SOURCES[id].publisher }}</span>
          </span>
        </li>
      </ol>
      <p class="mt-8 max-w-[720px] text-px-12.5 leading-[1.55] text-pretty text-muted">
        Signal and WhatsApp change often, and we may have missed something. Chatter is open source
        under the MIT license and comes with no warranty. Security reports go to
        <a href="mailto:security@tochatter.app" :class="link">security@tochatter.app</a>.
      </p>
    </section>
  </div>
</template>

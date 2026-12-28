<script setup lang="ts">
// /: the public homepage, for anyone not signed in (the router sends the
// signed in, and the apps, on to the chats). A `local` route: the
// server never sees it, so it's never saved as the page to come back to
// after signing in. The comparison comes from the same data as /compare.
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import MarketingLayout from '~/layouts/marketing.vue'
import RatingMark from '~/components/compare/rating_mark.vue'
import { Link } from '~/components/navigation'
import { useAppState } from '~/lib/app_state'
import { apiUrl } from '~/lib/http'
import { useTitle } from '~/composables/use_title'
import { APP_COLORS, APP_NAMES, APPS, CHECKED_ON, ROWS, tally } from '@shared/comparison'
import { button, link } from '~/styles'
import { tagText } from '~/styles/text'
import chatDesktop from '~/img/home/chat-desktop.webp'
import chatDesktopDark from '~/img/home/chat-desktop-dark.webp'
import chatPhone from '~/img/home/chat-phone.webp'
import chatsDrawerPhone from '~/img/home/chats-drawer-phone.webp'
import settingsDesktop from '~/img/home/settings-messages-desktop.webp'
import settingsPhone from '~/img/home/settings-messages-phone.webp'
import signInPhone from '~/img/home/sign-in-phone.webp'

defineOptions({ layout: MarketingLayout })
useTitle(null)

// Only shown with sign-in on and nobody signed in (see the router).
const appState = useAppState()

type Shot = { src: string; alt: string; phone?: boolean }
const FEATURES: { tag: string; title: string; body: string; points: string[]; shot: Shot }[] = [
  {
    tag: 'Post-quantum encryption',
    title: 'Encrypted today, and against tomorrow’s computers',
    body: 'Every chat, groups included, is end-to-end encrypted from the first message. The keys are built to resist quantum computers, so messages recorded now can’t be opened later.',
    points: [
      'PQXDH first contact with ML-KEM-1024',
      'A Double Ratchet that mixes in fresh ML-KEM keys at every step',
      'Hybrid Ed25519 + ML-DSA-87 identity signatures',
    ],
    shot: {
      src: chatDesktop,
      alt: 'A Chatter conversation on the desktop, marked end-to-end encrypted with post-quantum keys',
    },
  },
  {
    tag: 'Metadata privacy',
    title: 'The server doesn’t know who you talk to',
    body: 'Each chat gets its own anonymous mailbox. Messages are dropped off with blind-signed passes that aren’t tied to your account, and your chat list and contacts live in an encrypted vault only your devices can open.',
    points: [
      'Anonymous per-chat mailboxes',
      'Blind-signed passes (RFC 9474)',
      'Chat list and contacts kept in an encrypted vault',
    ],
    shot: {
      src: chatsDrawerPhone,
      alt: 'The chat list on a phone, every chat end-to-end encrypted',
      phone: true,
    },
  },
  {
    tag: 'Your rules',
    title: 'You decide who can reach you',
    body: 'Choose whether strangers’ chats show up, wait for you to accept, or never arrive. Use a different name in each chat, and nobody can look up whether an address has an account.',
    points: [
      'Message requests: show, ask first, or turn away',
      'An encrypted allowlist the server never sees',
      'Per-chat names, disappearing messages, delete for everyone',
    ],
    shot: {
      src: settingsDesktop,
      alt: 'Message request settings: show requests, ask first, or turn all requests away',
    },
  },
  {
    tag: 'No phone number needed',
    title: 'Sign up your way, and never lose your history',
    body: 'Use an email, a phone number, or Google, Microsoft or Facebook. Encrypted backups are always on, unlocked with a passkey, your password or a recovery key.',
    points: [
      'Email, phone or social sign-in',
      'Passkey, password or recovery-key unlock',
      'Authenticator or SMS two-step verification',
    ],
    shot: { src: signInPhone, alt: 'The Chatter sign-in screen on a phone', phone: true },
  },
]

const MORE: { title: string; body: string }[] = [
  {
    title: 'Group chats',
    body: 'Encrypted to every device, with signed membership and new keys when someone leaves.',
  },
  { title: 'Safety numbers', body: 'Check a 60-digit number per chat to rule out a middleman.' },
  {
    title: 'Notifications without content',
    body: 'Pushes only say “New message”. Unread reminders are scheduled on your phone.',
  },
  { title: 'Works offline', body: 'Your chats and Settings open from your device, signal or not.' },
  {
    title: 'iPhone and desktop',
    body: 'An iPhone app with Face ID lock, and desktop apps for macOS, Windows and Linux.',
  },
  {
    title: 'Open source',
    body: 'The app and the server are MIT licensed. Read the code, or run your own.',
  },
]

/** The rows that matter most, good and bad for Chatter. All of them are on /compare. */
const KEY_ROWS = [
  'e2ee-default',
  'calls',
  'pq-handshake',
  'pq-ratchet',
  'who-talks',
  'contacts',
  'signup',
  'backups',
  'key-transparency',
  'open-source',
  'audits',
]
const rows = KEY_ROWS.map((id) => ROWS.find((row) => row.id === id)!).filter(Boolean)

// Scored on every row, not just the ones shown here.
const scores = APPS.map((app) => ({ app, ...tally(ROWS, app) }))

const legal = computed(() => appState.legal)

const card =
  'rounded-card border border-line-2 bg-card shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_30px_60px_-48px_rgba(10,10,11,0.45)] dark:shadow-[0_30px_70px_-50px_rgba(0,0,0,0.8)]'
const frame =
  'overflow-hidden border border-line-2 bg-card shadow-[0_40px_80px_-40px_rgba(58,26,134,0.45)] dark:shadow-[0_40px_90px_-40px_rgba(0,0,0,0.9)]'
const heading = 'text-px-30 leading-[1.15] font-normal tracking-[0.2px] text-balance'
const wrap = 'mx-auto w-full max-w-[1100px] px-[30px] max-[640px]:px-5'
</script>

<template>
  <div class="overflow-x-clip">
    <!-- Hero -->
    <section
      class="relative isolate pt-[calc(120px+env(safe-area-inset-top))] pb-20 max-[640px]:pt-[calc(96px+env(safe-area-inset-top))]"
      aria-labelledby="hero"
    >
      <div
        class="absolute inset-0 -z-10 bg-[radial-gradient(60%_55%_at_75%_30%,color-mix(in_oklab,var(--brand)_28%,transparent),transparent_70%),radial-gradient(45%_45%_at_10%_10%,color-mix(in_oklab,var(--brand-deep)_14%,transparent),transparent_70%)]"
        aria-hidden="true"
      />
      <div :class="[wrap, 'grid items-center gap-12 min-[960px]:grid-cols-[1fr_1.15fr]']">
        <div class="motion-safe:animate-rise">
          <span :class="[tagText, 'text-brand']">Post-quantum end-to-end encryption</span>
          <h1
            id="hero"
            class="mt-3 text-px-52 leading-[1.04] font-normal tracking-[0.1px] text-balance max-[640px]:text-px-38"
          >
            Private messaging, built for what comes next
          </h1>
          <p class="mt-5 max-w-[520px] text-px-17 leading-[1.6] text-pretty text-ink-2">
            Chatter encrypts every chat with keys made to withstand quantum computers, hides who you
            talk to from its own server, and never asks for your phone number.
          </p>
          <div class="mt-8 flex flex-wrap items-center gap-3">
            <Link route="auth_entry.create" :class="button()" data-testid="home-start">
              Get started, it’s free
            </Link>
            <RouterLink to="/compare" :class="button({ variant: 'secondary' })">
              See how it compares
            </RouterLink>
          </div>
          <p class="mt-5 text-px-13 text-muted">
            Open source · Web, iPhone, macOS, Windows and Linux
          </p>
        </div>

        <div
          class="relative motion-safe:animate-rise max-[960px]:mx-auto max-[960px]:max-w-[640px]"
        >
          <div :class="[frame, 'rounded-card']">
            <img
              :src="chatDesktop"
              width="1600"
              height="1000"
              alt="A Chatter conversation on the desktop"
              class="block h-auto w-full dark:hidden"
              fetchpriority="high"
            />
            <img
              :src="chatDesktopDark"
              width="1600"
              height="1000"
              alt="A Chatter conversation on the desktop, in dark mode"
              class="hidden h-auto w-full dark:block"
              fetchpriority="high"
            />
          </div>
          <div
            :class="[
              frame,
              'absolute -bottom-10 -left-8 w-[30%] rounded-[22px] border-4 border-card max-[640px]:-left-2',
            ]"
          >
            <img
              :src="chatPhone"
              width="520"
              height="1125"
              alt="The same conversation in the iPhone app"
              class="block h-auto w-full"
            />
          </div>
        </div>
      </div>
    </section>

    <!-- Features -->
    <section class="pt-16 pb-8" aria-labelledby="features">
      <div :class="wrap">
        <div class="max-w-[640px]">
          <span :class="[tagText, 'text-brand']">Why Chatter</span>
          <h2 id="features" :class="[heading, 'mt-2']">
            Everything you expect from a messenger, minus what it learns about you
          </h2>
        </div>

        <div class="mt-14 flex flex-col gap-24 max-[640px]:gap-16">
          <article
            v-for="(feature, i) in FEATURES"
            :key="feature.tag"
            class="grid items-center gap-10 min-[900px]:grid-cols-2"
          >
            <div :class="i % 2 === 1 && 'min-[900px]:order-2'">
              <span :class="[tagText, 'text-brand']">{{ feature.tag }}</span>
              <h3 class="mt-2 text-px-24 leading-[1.2] font-normal text-balance">
                {{ feature.title }}
              </h3>
              <p class="mt-3 text-px-15.5 leading-[1.65] text-pretty text-ink-2">
                {{ feature.body }}
              </p>
              <ul class="mt-5 flex flex-col gap-2.5">
                <li
                  v-for="point in feature.points"
                  :key="point"
                  class="flex items-start gap-2.5 text-px-14 leading-[1.5] text-ink-2"
                >
                  <svg
                    viewBox="0 0 16 16"
                    class="mt-0.5 size-4 shrink-0 text-brand"
                    aria-hidden="true"
                  >
                    <circle cx="8" cy="8" r="7" fill="currentColor" />
                    <path
                      d="M4.8 8.3l2.1 2.1 4.3-4.6"
                      fill="none"
                      class="stroke-card"
                      stroke-width="1.8"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                  <span>{{ point }}</span>
                </li>
              </ul>
            </div>

            <div
              :class="[
                'flex justify-center rounded-card bg-[linear-gradient(140deg,color-mix(in_oklab,var(--brand)_22%,var(--paper)),color-mix(in_oklab,var(--brand-deep)_12%,var(--paper)))] p-8 max-[640px]:p-5',
                i % 2 === 1 && 'min-[900px]:order-1',
              ]"
            >
              <div
                v-if="feature.shot.phone"
                :class="[frame, 'w-[46%] max-w-[260px] rounded-[22px] border-4 border-card']"
              >
                <img
                  :src="feature.shot.src"
                  width="520"
                  height="1125"
                  :alt="feature.shot.alt"
                  loading="lazy"
                  class="block h-auto w-full"
                />
              </div>
              <div v-else :class="[frame, 'w-full rounded-ui']">
                <img
                  v-if="feature.shot.src === settingsDesktop"
                  :src="settingsPhone"
                  width="520"
                  height="1125"
                  :alt="feature.shot.alt"
                  loading="lazy"
                  class="block h-auto w-full min-[640px]:hidden"
                />
                <img
                  :src="feature.shot.src"
                  width="1600"
                  height="1000"
                  :alt="feature.shot.alt"
                  loading="lazy"
                  :class="[
                    'block h-auto w-full',
                    feature.shot.src === settingsDesktop && 'max-[640px]:hidden',
                  ]"
                />
              </div>
            </div>
          </article>
        </div>

        <ul class="mt-24 grid gap-4 min-[640px]:grid-cols-2 min-[900px]:grid-cols-3">
          <li v-for="item in MORE" :key="item.title" :class="[card, 'p-5']">
            <h3 class="text-px-15 font-bold">{{ item.title }}</h3>
            <p class="mt-1.5 text-px-13.5 leading-[1.55] text-pretty text-ink-2">
              {{ item.body }}
            </p>
          </li>
        </ul>
      </div>
    </section>

    <!-- Comparison -->
    <section class="py-20" aria-labelledby="compare">
      <div :class="wrap">
        <div class="flex flex-wrap items-end justify-between gap-4">
          <div class="max-w-[640px]">
            <span :class="[tagText, 'text-brand']">Security and privacy</span>
            <h2 id="compare" :class="[heading, 'mt-2']">How Chatter compares</h2>
            <p class="mt-3 text-px-15 leading-[1.6] text-pretty text-ink-2">
              Signal and WhatsApp encrypt your messages too. The difference is in what the server
              learns about you and how ready each is for quantum computers.
            </p>
          </div>
          <RouterLink to="/compare" :class="[link, 'text-px-14']">
            See every row and source →
          </RouterLink>
        </div>

        <div class="mt-8 grid gap-3 min-[720px]:grid-cols-3">
          <div v-for="score in scores" :key="score.app" :class="[card, 'p-5']">
            <div class="flex items-baseline justify-between gap-3">
              <h3 class="text-px-16 font-bold">{{ APP_NAMES[score.app] }}</h3>
              <span class="text-px-26 leading-none tabular-nums">
                {{ score.percent }}<span class="text-px-15 text-muted">%</span>
              </span>
            </div>
            <div
              class="mt-3 h-2 overflow-hidden rounded-full bg-line"
              role="img"
              :aria-label="`${APP_NAMES[score.app]}: ${score.percent}% of the possible points`"
            >
              <div
                class="h-full rounded-full"
                :style="{ width: `${score.percent}%`, background: APP_COLORS[score.app] }"
              />
            </div>
            <p class="mt-2 text-px-12.5 text-muted">
              {{ score.counts.strong }} strong · {{ score.counts.partial }} partial ·
              {{ score.counts.weak }} weak or missing
            </p>
          </div>
        </div>

        <p
          class="mt-4 rounded-ui border border-line-2 bg-card px-4 py-3 text-px-13.5 leading-[1.55] text-pretty text-ink-2"
        >
          <strong class="font-bold text-ink">Read this first:</strong> Chatter hasn’t been
          independently audited, and it has no calls yet. Signal and WhatsApp have had years of
          outside scrutiny. The scores are a rough tally, not a security rating.
        </p>

        <div :class="[card, 'relative mt-5 overflow-x-auto']">
          <table class="w-full min-w-[720px] border-collapse text-left">
            <thead>
              <tr class="border-b border-line bg-paper/60">
                <th scope="col" class="w-[28%] px-5 py-3 text-px-12.5 font-normal text-muted">
                  Feature
                </th>
                <th
                  v-for="app in APPS"
                  :key="app"
                  scope="col"
                  class="px-4 py-3 text-px-13.5 font-bold"
                >
                  {{ APP_NAMES[app] }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in rows" :key="row.id" class="border-t border-line first:border-t-0">
                <th scope="row" class="px-5 py-3.5 align-top font-normal">
                  <span class="block text-px-14 font-bold text-ink">{{ row.feature }}</span>
                  <span class="mt-0.5 block text-px-12.5 leading-[1.45] text-muted">
                    {{ row.question }}
                  </span>
                </th>
                <td v-for="app in APPS" :key="app" class="px-4 py-3.5 align-top">
                  <div class="flex items-start gap-2">
                    <RatingMark :rating="row.cells[app].rating" class="mt-px" />
                    <span class="text-px-13.5 leading-[1.45] text-ink-2">
                      {{ row.cells[app].summary }}
                    </span>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="mt-3 text-px-12.5 text-muted">
          Signal’s and WhatsApp’s ratings come from their published documents, checked
          {{ CHECKED_ON }}.
          <RouterLink to="/compare" :class="link">Full comparison with sources</RouterLink>
        </p>
      </div>
    </section>

    <!-- Closing call to action -->
    <section class="pb-20">
      <div :class="wrap">
        <div
          class="rounded-card bg-[linear-gradient(135deg,#4a63e8,#3a1a86)] px-8 py-14 text-center text-white max-[640px]:px-5"
        >
          <h2 class="text-px-30 leading-[1.15] font-normal text-balance">
            Start a private conversation
          </h2>
          <p class="mx-auto mt-3 max-w-[480px] text-px-15.5 leading-[1.6] text-white/80">
            Free, open source, and no phone number required.
          </p>
          <Link
            route="auth_entry.create"
            class="mt-7 inline-flex h-11 items-center rounded-ui bg-white px-5 text-px-15 font-bold text-[#3a1a86] transition-opacity hover:opacity-90 focus-visible:shadow-[0_0_0_3px_rgba(255,255,255,0.5)] focus-visible:outline-none"
          >
            Get started
          </Link>
        </div>
      </div>
    </section>

    <footer class="border-t border-line py-8">
      <div
        :class="[wrap, 'flex flex-wrap items-center justify-between gap-4 text-px-13 text-muted']"
      >
        <span>Chatter · MIT licensed</span>
        <nav class="flex flex-wrap items-center gap-5" aria-label="Footer">
          <RouterLink to="/compare" class="hover:text-ink-2">Compare</RouterLink>
          <a href="https://github.com/prattcmp/Chatter" class="hover:text-ink-2">Source code</a>
          <a v-if="legal.terms" :href="apiUrl('/terms')" class="hover:text-ink-2">Terms</a>
          <a v-if="legal.privacy" :href="apiUrl('/privacy')" class="hover:text-ink-2">Privacy</a>
        </nav>
      </div>
    </footer>
  </div>
</template>

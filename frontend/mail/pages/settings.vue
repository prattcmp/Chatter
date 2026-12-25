<script setup lang="ts">
/**
 * Settings → Email: how mail works on this device (General), mail accounts
 * kept in sync over IMAP and SMTP, rules for new mail, and local AI models
 * for rules.
 */
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import AskDialog from '~/mail/components/ask_dialog.vue'
import AccountsSection from '~/mail/components/settings/accounts_section.vue'
import RulesSection from '~/mail/components/settings/rules_section.vue'
import AiSection from '~/mail/components/settings/ai_section.vue'
import SearchSection from '~/mail/components/settings/search_section.vue'
import TemplatesSection from '~/mail/components/settings/templates_section.vue'
import LabelsSection from '~/mail/components/settings/labels_section.vue'
import FoldersSection from '~/mail/components/settings/folders_section.vue'
import VacationSection from '~/mail/components/settings/vacation_section.vue'
import SwipeSection from '~/mail/components/settings/swipe_section.vue'
import PicturesSection from '~/mail/components/settings/pictures_section.vue'
import DesktopBridgeSection from '~/mail/components/settings/desktop_bridge_section.vue'
import { desktop } from '~/lib/desktop'
import { UNDO_CHOICES, setUndoSeconds, undoSeconds } from '~/mail/lib/undo_send'
import { swipeOnThisDevice } from '~/mail/lib/swipe'
import { SHORTCUTS } from '~/mail/composables/use_shortcuts'
import { notificationsOn, setNotifications, notificationsSupported } from '~/mail/lib/notifications'
import { localSearchOffered } from '~/mail/lib/local_search'
import { canOpenWindows, device, platform } from '~/mail/lib/platform'
import { openIn, setOpenIn, type OpenIn } from '~/mail/lib/windows'

defineOptions({ layout: [AppLayout, SettingsLayout] })

const router = useRouter()
const route = useRoute()

const windowsOffered = computed(() => canOpenWindows())
/** The desktop app runs a Proton bridge for this computer's mail apps (older builds don't). */
const desktopBridge = Boolean(desktop?.proton)
const OPEN_CHOICES: { value: OpenIn; label: string; hint: string }[] = [
  {
    value: 'main',
    label: 'The main window',
    hint: 'Beside the list. Double-click a message for its own window.',
  },
  {
    value: 'window',
    label: 'A separate window',
    hint: 'Each message and each new message in a window of its own.',
  },
]

const TABS = [
  { key: 'general', label: 'General', to: '/settings/email' },
  { key: 'accounts', label: 'Accounts', to: '/settings/email/accounts' },
  { key: 'rules', label: 'Rules', to: '/settings/email/rules' },
  { key: 'labels', label: 'Folders and labels', to: '/settings/email/labels' },
  { key: 'templates', label: 'Templates', to: '/settings/email/templates' },
  { key: 'ai', label: 'Local AI', to: '/settings/email/ai' },
] as const
const tab = computed(() => (route.params.tab as string) || 'general')

const section = 'rounded-card border border-line bg-card p-6'
const check = 'size-4 accent-[var(--btn)]'
</script>

<template>
  <div class="flex flex-col gap-5">
    <h2 class="text-px-17 font-semibold tracking-[-0.01em]">Email</h2>

    <nav
      class="-mb-1 flex gap-1 overflow-x-auto [scrollbar-width:none]"
      aria-label="Settings sections"
    >
      <RouterLink
        v-for="t in TABS"
        :key="t.key"
        :to="t.to"
        replace
        :class="[
          'rounded-ui px-3 py-1.5 text-px-13.5 font-medium whitespace-nowrap',
          tab === t.key
            ? 'bg-card text-ink shadow-[0_0_0_1px_var(--line)]'
            : 'text-muted hover:text-ink',
        ]"
        :data-testid="`settings-tab-${t.key}`"
        >{{ t.label }}</RouterLink
      >
    </nav>

    <template v-if="tab === 'accounts'">
      <AccountsSection />
      <DesktopBridgeSection v-if="desktopBridge" />
    </template>
    <RulesSection v-else-if="tab === 'rules'" @open-ai="router.replace('/settings/email/ai')" />
    <AiSection v-else-if="tab === 'ai'" />
    <TemplatesSection v-else-if="tab === 'templates'" />
    <template v-else-if="tab === 'labels'">
      <FoldersSection />
      <LabelsSection />
    </template>
    <template v-else>
      <SearchSection v-if="localSearchOffered" />

      <section v-if="windowsOffered" :class="section" data-testid="open-in-setting">
        <h2 class="font-semibold">Open messages in</h2>
        <p class="mt-1 text-px-13.5 text-muted">
          For reading, writing and editing, on this {{ device }}. Each message can also move to the
          other place from its toolbar.
        </p>
        <div class="mt-4 flex flex-col gap-3" role="radiogroup" aria-label="Open messages in">
          <label
            v-for="choice in OPEN_CHOICES"
            :key="choice.value"
            class="flex cursor-pointer items-start gap-3"
          >
            <input
              type="radio"
              name="openIn"
              :value="choice.value"
              :checked="openIn === choice.value"
              :class="[check, 'mt-1']"
              :data-testid="`setting-open-${choice.value}`"
              @change="setOpenIn(choice.value)"
            />
            <span>
              <span class="block text-sm font-medium">{{ choice.label }}</span>
              <span class="block text-px-12.5 text-muted">{{ choice.hint }}</span>
            </span>
          </label>
        </div>
      </section>

      <VacationSection />

      <SwipeSection v-if="platform === 'phone' || swipeOnThisDevice" />

      <section :class="section" data-testid="undo-send-setting">
        <h2 class="font-semibold">Undo send</h2>
        <p class="mt-1 text-px-13.5 text-muted">
          How long a message waits after you press Send, so you can call it back, on this
          {{ device }}.
        </p>
        <label class="mt-4 flex items-center gap-2 text-px-13.5">
          Wait
          <select
            :value="undoSeconds"
            class="h-8 cursor-pointer rounded-ui border border-line-2 bg-field px-2 text-px-13.5 text-ink focus:border-brand focus:outline-none"
            data-testid="setting-undo-seconds"
            @change="setUndoSeconds(Number(($event.target as HTMLSelectElement).value))"
          >
            <option v-for="seconds in UNDO_CHOICES" :key="seconds" :value="seconds">
              {{ seconds ? `${seconds} seconds` : 'No wait (send at once)' }}
            </option>
          </select>
        </label>
      </section>

      <PicturesSection />

      <section v-if="notificationsSupported()" :class="section">
        <h2 class="font-semibold">New mail alerts</h2>
        <p class="mt-1 text-px-13.5 text-muted">
          Show a notification on this device when mail arrives in your Inbox while Chatter is open.
        </p>
        <label class="mt-4 flex items-center gap-2 text-px-13.5">
          <input
            type="checkbox"
            :checked="notificationsOn"
            :class="check"
            data-testid="setting-notifications"
            @change="setNotifications(($event.target as HTMLInputElement).checked)"
          />
          Notify me about new mail
        </label>
      </section>

      <section :class="section">
        <h2 class="font-semibold">Keyboard shortcuts</h2>
        <dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-px-13.5">
          <template v-for="[keys, what] in SHORTCUTS" :key="keys">
            <dt>
              <kbd class="rounded border border-line-2 bg-paper px-1.5 font-mono text-px-12">{{
                keys
              }}</kbd>
            </dt>
            <dd class="text-muted">{{ what }}</dd>
          </template>
        </dl>
      </section>
    </template>
    <AskDialog />
  </div>
</template>

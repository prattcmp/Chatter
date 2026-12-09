<script setup lang="ts">
// Settings → Messages: how long your messages last unless a chat says
// otherwise. Kept in the encrypted vault, so the server never learns it and
// the keys have to be unlocked here.
import { computed, onMounted, ref, watch } from 'vue'
import { usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { toast } from 'vue-sonner'
import type { Retention } from '@shared/chat/protocol'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import RetentionSelect from '~/components/chat/retention_select.vue'
import Section from '~/components/section.vue'
import { useChat } from '~/composables/use_chat'
import { useE2ee } from '~/composables/use_e2ee'
import { button, field, link } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })

const page = usePage()
const { client, status, error, open } = useE2ee()
const { chat, version, failed, start, run } = useChat()

const load = () => open(page.props.user!).catch((e) => console.warn(e))
onMounted(load)

function startChats() {
  if (status.value !== 'ready' || !client.value) return
  start(client.value, page.props.user!.fullName ?? '').catch((e) => console.warn(e))
}
watch(status, startChats, { immediate: true })

async function retry() {
  await load()
  startChats()
}

const needsUnlock = computed(() => ['new', 'locked', 'pin'].includes(status.value))

const saving = ref(false)
/** Shown while it's being saved. */
const chosen = ref<Retention>(null)
const retention = computed(() =>
  saving.value ? chosen.value : (void version.value, chat.value?.defaultRetention() ?? null)
)

async function save(value: Retention = null) {
  chosen.value = value
  saving.value = true
  try {
    await run((c) => c.setDefaultRetention(value))
    toast.success('Saved.')
  } catch {
    toast.error("Couldn't save that. Please try again.")
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Section
    title="Disappearing messages"
    description="Messages you send are deleted for everyone this long after you send them, even if they haven't been read."
  >
    <p v-if="needsUnlock" class="text-sm text-muted">
      This setting is encrypted.
      <Link route="chats" :class="link">Unlock your chats</Link> to change it.
    </p>
    <div v-else-if="!chat && (error || failed)" class="text-sm text-muted">
      Couldn't load this setting.
      <button type="button" :class="['mt-3 block', button({ size: 'sm' })]" @click="retry">
        Try again
      </button>
    </div>
    <p v-else-if="!chat" class="text-sm text-muted">Loading…</p>
    <div v-else :class="field.wrapper">
      <label :class="field.label" for="defaultRetention">Delete my messages after</label>
      <RetentionSelect
        id="defaultRetention"
        name="defaultRetention"
        :class="[field.input, 'max-w-[320px]']"
        :model-value="retention"
        :disabled="saving"
        @update:model-value="save"
      />
      <span :class="field.hint">
        For new messages. You can choose something else for one chat or one message. Other people
        choose how long their own messages last.
      </span>
    </div>
  </Section>
</template>

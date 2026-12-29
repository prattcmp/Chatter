<script setup lang="ts">
// Settings → Security → Delete account. The server never knew which chats
// are whose, so this browser does the chat part first: each group you own
// goes to whoever was added to it first and is still in, you leave every
// chat, and your encrypted vaults (settings, Private mail) are deleted. Only then does the server
// delete the account itself (after a recent "confirm it's you").
import { computed, onMounted, ref, watch } from 'vue'
import { useAppState, forgetSavedAppState } from '~/lib/app_state'
import { Link, goTo } from '~/components/navigation'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import { forgetAreaData } from '~/lib/area_data'
import { useChat } from '~/composables/use_chat'
import { forgetThisDevice, useE2ee } from '~/composables/use_e2ee'
import { forgetUnlock } from '~/lib/password'
import { ApiError, OfflineError, api, request } from '~/lib/http'
import { button, link } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })

const appState = useAppState()
const { client, status, open } = useE2ee()
const { chat, start, stop, run } = useChat()

onMounted(() => open(appState.user!).catch((e) => console.warn(e)))
watch(
  status,
  () => {
    if (status.value !== 'ready' || !client.value) return
    start(client.value, appState.user!.fullName ?? '').catch((e) => console.warn(e))
  },
  { immediate: true }
)

/** Encryption was never turned on: there are no chats to leave. */
const noChats = computed(() => status.value === 'new')
const needsUnlock = computed(() => ['locked', 'pin'].includes(status.value))

const understood = ref(false)
const step = ref<'idle' | 'checking' | 'leaving' | 'deleting'>('idle')
const progress = ref({ done: 0, total: 1 })
const failure = ref<string | null>(null)
/** The last step got no answer, and whether the account went can't be told yet. */
const unsure = ref(false)
const percent = computed(() => Math.round((progress.value.done / progress.value.total) * 100))

/**
 * Deleting takes the server a while for an account with a lot of mail: up
 * to about what Cloudflare allows a request (100 s), not the usual 30 s.
 */
const DELETE_TIMEOUT_MS = 95_000

/** Asks the server to go ahead, or `check` whether it would; false if it sent us to confirm. */
async function askServer(check: boolean) {
  try {
    if (check) await api('DELETE', '/settings/account', { check: true })
    else await request('DELETE', '/settings/account', undefined, { timeoutMs: DELETE_TIMEOUT_MS })
    return true
  } catch (error) {
    if (error instanceof ApiError && error.status === 403 && error.body?.confirmUrl) {
      void goTo(String(error.body.confirmUrl))
      return false
    }
    // No answer (or a gateway's error page) isn't "nothing happened": the
    // server may have finished after we stopped waiting. It signs out only
    // once the account is gone, so a session with no user means it went.
    if (!check && (error instanceof OfflineError || (error as ApiError).status >= 500)) {
      if (await accountGone()) return true
      unsure.value = true
    }
    throw error
  }
}

/** Whether this session's account no longer exists (false when that can't be told). */
async function accountGone() {
  try {
    const { body } = await request<{ user: unknown }>('GET', '/app-state')
    return !body.user
  } catch {
    return false
  }
}

/**
 * Everything, in an order that never leaves a group without an owner: the
 * chats first, the account last. Safe to try again after a failure.
 * `withoutChats`: the chats can't be unlocked, so they're left as they are.
 */
async function deleteAccount(withoutChats = false) {
  if (step.value !== 'idle' || !understood.value) return
  failure.value = null
  unsure.value = false
  try {
    step.value = 'checking'
    if (!(await askServer(true))) return
    if (!withoutChats && !noChats.value) {
      if (!chat.value) throw new Error('Your chats are still loading. Try again in a moment.')
      step.value = 'leaving'
      await run((c) => c.leaveEverything((p) => (progress.value = p)))
    }
    step.value = 'deleting'
    // The server couldn't tell which sealed mail is theirs either.
    const { removePrivateMail } = await import('~/mail/lib/private_mail')
    await removePrivateMail()
    stop()
    if (!(await askServer(false))) return
    // Nothing of the account stays on this device.
    forgetUnlock()
    forgetSavedAppState()
    await Promise.all([forgetThisDevice(appState.user ?? undefined), forgetAreaData()]).catch(
      () => undefined
    )
    window.location.href = '/'
  } catch (error) {
    failure.value = (error as Error).message || "That didn't work. Try again."
  } finally {
    step.value = 'idle'
  }
}
</script>

<template>
  <Section
    title="Delete account"
    description="This can't be undone. Your messages, chats and settings are deleted, and people can no longer reach you here."
  >
    <div class="flex max-w-md flex-col gap-4 text-sm text-pretty">
      <ul class="list-disc space-y-1.5 pl-5 text-muted">
        <li>
          Each group you own goes to whoever was added to it first and is still in it, or is deleted
          if nobody is. Then you leave every chat.
        </li>
        <li>Your encrypted messages, mail and settings are deleted from the server.</li>
        <li>Your sign-in methods, devices and phone number are removed.</li>
      </ul>

      <p v-if="needsUnlock" class="text-muted" data-testid="delete-needs-unlock">
        <Link route="chats" :class="link">Unlock your chats</Link> first, so the groups you own can
        be handed over. Without that, they're left without an owner.
      </p>

      <label class="flex items-start gap-2.5">
        <input
          v-model="understood"
          type="checkbox"
          class="mt-0.5"
          data-testid="delete-understood"
        />
        <span>I understand that my account and messages can't be brought back.</span>
      </label>

      <div v-if="step === 'leaving'" class="flex flex-col gap-2" data-testid="delete-progress">
        <p>Leaving your chats… {{ percent }}%</p>
        <div
          class="h-1.5 overflow-hidden rounded-full bg-paper"
          role="progressbar"
          :aria-valuenow="percent"
          aria-valuemin="0"
          aria-valuemax="100"
        >
          <div class="h-full bg-btn transition-[width]" :style="{ width: `${percent}%` }" />
        </div>
      </div>
      <p v-else-if="step === 'checking'">One moment…</p>
      <p v-else-if="step === 'deleting'">Deleting your account…</p>

      <p v-if="failure" class="text-danger" role="alert" data-testid="delete-failure">
        <template v-if="unsure">
          {{ failure }} Your account may already be deleted: reload this page, and if you're signed
          out, it is. If not, try again.
        </template>
        <template v-else>
          {{ failure }} Your account is still there, so you can try again.
        </template>
      </p>

      <div class="flex flex-wrap gap-3">
        <button
          v-if="!needsUnlock"
          type="button"
          :class="button()"
          :disabled="!understood || step !== 'idle' || (!noChats && !chat)"
          data-testid="delete-account"
          @click="deleteAccount()"
        >
          {{ failure ? 'Try again' : 'Delete my account' }}
        </button>
        <button
          v-else
          type="button"
          :class="button({ variant: 'secondary' })"
          :disabled="!understood || step !== 'idle'"
          data-testid="delete-without-chats"
          @click="deleteAccount(true)"
        >
          Delete without handing groups over
        </button>
        <Link route="security.show" :class="button({ variant: 'ghost' })">Cancel</Link>
      </div>
    </div>
  </Section>
</template>

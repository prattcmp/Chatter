<script setup lang="ts">
/**
 * Above the Inbox, what this device could show and doesn't: Private mail, for
 * someone whose keys are locked here; and on the website, new mail of a
 * Private mailbox, once its owner signs in at the provider again (about every
 * hour).
 */
import { computed, ref } from 'vue'
import { toast } from 'vue-sonner'
import { X } from '@lucide/vue'
import { Link } from '~/components/navigation'
import { appState, refreshAppState } from '~/mail/lib/app_state'
import { type OAuthProvider, canSignInHere, fetchesMail } from '~/mail/lib/device_mail'
import { accounts } from '~/mail/lib/mail'
import { checkMail } from '~/mail/lib/mailbox_store'
import { device } from '~/mail/lib/platform'
import { privateLocked } from '~/mail/lib/private_mail'
import { button, link } from '~/styles'

/** Not now: until the page is loaded again. */
const later = ref<number[]>([])
const busy = ref(false)

const account = computed(() =>
  fetchesMail
    ? undefined
    : appState.mail?.accounts.find(
        ({ id, private: isPrivate, provider, canFetch }) =>
          isPrivate &&
          !canFetch &&
          (provider === 'google' || provider === 'microsoft') &&
          canSignInHere(provider) &&
          !later.value.includes(id)
      )
)

async function signIn() {
  if (!account.value) return
  busy.value = true
  try {
    const { emailAddress } = account.value
    const provider = account.value.provider as OAuthProvider
    const how = { provider, address: emailAddress ?? undefined }
    if (!(await accounts.signInHere(account.value, how))) return
    await refreshAppState()
    await checkMail()
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <p
    v-if="privateLocked"
    class="border-b border-line px-4 py-2 text-px-12.5 text-muted"
    data-testid="private-locked"
  >
    If you have Private mailboxes,
    <Link route="chats" :class="link">unlock your messages</Link> on this {{ device }} to see them
    here.
  </p>
  <div
    v-if="account"
    class="flex items-center gap-2 border-b border-line bg-paper px-4 py-2 text-px-12.5"
    data-testid="sign-in-here-notice"
  >
    <p class="min-w-0 flex-1 text-muted">
      Sign in to {{ account.emailAddress }} to look for new mail from this browser.
    </p>
    <button
      type="button"
      :class="button({ variant: 'secondary', size: 'sm' })"
      :disabled="busy"
      @click="signIn"
    >
      {{ busy ? 'Signing in…' : 'Sign in' }}
    </button>
    <button
      type="button"
      class="cursor-pointer text-muted hover:text-ink"
      aria-label="Not now"
      @click="later.push(account.id)"
    >
      <X :size="15" />
    </button>
  </div>
</template>

<script setup lang="ts">
/**
 * On the website, above the Inbox: a Private mailbox at Google or Microsoft
 * that this page could fetch, once its owner signs in there again (about
 * every hour). Another provider's password is typed in Settings, once.
 */
import { computed, ref } from 'vue'
import { toast } from 'vue-sonner'
import { X } from '@lucide/vue'
import { appState, refreshAppState } from '~/mail/lib/app_state'
import { deviceMailboxes } from '~/mail/lib/encryption_state'
import { canSignInHere, fetchesMail } from '~/mail/lib/device_mail'
import { accounts } from '~/mail/lib/mail'
import { checkMail } from '~/mail/lib/mailbox_store'
import { button } from '~/styles'

/** Not now: until the page is loaded again. */
const later = ref<number[]>([])
const busy = ref(false)

const account = computed(() =>
  fetchesMail
    ? undefined
    : appState.mail?.accounts.find(
        ({ id, provider, canFetch }) =>
          deviceMailboxes.value.has(id) &&
          !canFetch &&
          provider !== 'imap' &&
          canSignInHere(provider) &&
          !later.value.includes(id)
      )
)

async function signIn() {
  if (!account.value) return
  busy.value = true
  try {
    if (!(await accounts.signInHere(account.value))) return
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

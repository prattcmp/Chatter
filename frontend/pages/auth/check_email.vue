<script setup lang="ts">
// Shown after a magic link is sent. Resending re-submits the same email; the
// server sends at most one link per email per minute, and `resendIn` says how
// long until the next one can go out.
import { ref } from 'vue'
import AuthLayout from '~/layouts/auth.vue'
import { Form, Link } from '~/components/navigation'

import { desktop, giveUpOnBrowser } from '~/lib/desktop'
import { API_ORIGIN } from '~/lib/http'
import { router } from '~/router'
import { auth, button, field, link } from '~/styles'
import { useCountdown } from '~/composables/use_countdown'
import { useEmailLinkChallenge } from '~/composables/use_email_link_challenge'

defineOptions({ layout: AuthLayout })
const props = defineProps<{ email: string; resendIn: number }>()
const wait = useCountdown(() => props.resendIn)

/**
 * The desktop app: the link opens in the browser, which signs in there and
 * then opens this app signed in too (see emailLinkChallenge). Pasting the
 * link is for when that can't happen, like a link opened on a phone.
 */
const { appChallenge, appHandback } = useEmailLinkChallenge()
giveUpOnBrowser()
const showPaste = ref(false)
const pasted = ref('')
const pasteError = ref('')
function openPasted() {
  pasteError.value = ''
  try {
    const url = new URL(pasted.value.trim())
    const path = /^\/auth\/magic\/[\w.-]+$/.exec(url.pathname)?.[0]
    if (url.origin === API_ORIGIN && path) {
      void router.push(`${path}${url.search}`)
      return
    }
  } catch {
    // Not an address.
  }
  pasteError.value = "That isn't the link from our email. Copy the whole link and paste it here."
}
</script>

<template>
  <h1 :class="auth.title">Check your inbox</h1>
  <p :class="auth.subtitle">
    We sent a link to <strong>{{ email }}</strong>. Click it to continue. It expires after a few
    minutes and only works once.
  </p>
  <p v-if="desktop" :class="[auth.subtitle, '-mt-2']" data-testid="desktop-link-hint">
    It opens in your browser, which signs in and then brings you back here, signed in.
  </p>

  <p v-if="desktop && !showPaste" :class="[auth.footer, 'mt-0 mb-5']">
    Opening it on another device?
    <button type="button" :class="link" @click="showPaste = true">Paste the link here</button>
  </p>
  <form v-if="desktop && showPaste" :class="[auth.form, 'mb-5']" @submit.prevent="openPasted">
    <div :class="field.wrapper">
      <label :class="field.label" for="pasted-link">Paste the link to sign in here</label>
      <input
        id="pasted-link"
        v-model="pasted"
        type="url"
        required
        :class="field.input"
        autocomplete="off"
        :aria-invalid="pasteError ? 'true' : 'false'"
      />
      <span v-if="pasteError" :class="field.error">{{ pasteError }}</span>
      <span v-else :class="field.hint">
        Copy it from the email without opening it: each link works only once.
      </span>
    </div>
    <button type="submit" :class="button({ block: true })" :disabled="!pasted.trim()">
      Continue
    </button>
  </form>

  <Form v-slot="{ processing }" route="auth_entry.store">
    <div :class="auth.form">
      <input type="hidden" name="email" :value="email" />
      <input v-if="appChallenge" type="hidden" name="app_challenge" :value="appChallenge" />
      <input v-if="appHandback" type="hidden" name="app_handback" :value="appHandback" />
      <button
        type="submit"
        :class="button({ variant: 'secondary', block: true })"
        :disabled="processing || wait > 0"
      >
        {{ processing ? 'Sending…' : wait > 0 ? `Resend in ${wait}s` : 'Resend link' }}
      </button>
    </div>
  </Form>

  <!-- Offered for every email, so this page never reveals whether an account exists. -->
  <p :class="auth.footer">
    Have a password already?
    <Link route="session.create" :class="link">Use your password instead</Link>
  </p>

  <p :class="auth.footer">
    Wrong email address?
    <Link route="auth_entry.create" :class="link">Use a different email</Link>
  </p>
</template>

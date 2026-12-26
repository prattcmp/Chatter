<script setup lang="ts">
// /login: sign-in when auth is enabled. A phone number (first on phones), an
// email, or a configured social provider. The server picks which form shows
// first, so the page doesn't flash the other one.
import { computed, ref } from 'vue'
import { useAppState } from '~/lib/app_state'
import { desktop } from '~/lib/desktop'
import { apiUrl } from '~/lib/http'
import AuthLayout from '~/layouts/auth.vue'
import { Form } from '~/components/navigation'
import ProviderLogo from '~/components/provider_logo.vue'
import { isNativeApp, signInWithProvider, usesSignInSheet } from '~/lib/native'
import { useEmailLinkChallenge } from '~/composables/use_email_link_challenge'

import { auth, button, field, link } from '~/styles'

defineOptions({ layout: AuthLayout })
const props = defineProps<{
  providers: { name: string; label: string }[]
  email?: string
  method: 'phone' | 'email'
  /** Whether texts can go out at all (no phone form otherwise). */
  canText: boolean
}>()

const method = ref(props.method)

/**
 * "Keep me signed in": stays signed in past the 2-hour session, until
 * logging out (or 90 days unused). On by default in the iOS app, whose
 * Face ID lock needs it, and the desktop app; off in browsers, which may be shared.
 */
const remember = ref(isNativeApp() || !!desktop)
const rememberValue = computed(() => (remember.value ? '1' : '0'))
// The desktop app: the emailed link, opened in the browser, signs the app in too.
const { appChallenge, appHandback } = useEmailLinkChallenge()

// The operator's own Terms and Privacy Policy, when they've added them.
const legal = computed(() => useAppState().legal)

function providerUrl(provider: string) {
  return apiUrl(`/auth/${provider}/redirect?remember=${rememberValue.value}`)
}

function onProviderClick(event: MouseEvent, provider: string) {
  if (!usesSignInSheet()) return
  event.preventDefault()
  signInWithProvider(provider, remember.value)
}
</script>

<template>
  <h1 :class="auth.title">Sign in or create an account</h1>
  <p :class="auth.subtitle">
    Enter your {{ method === 'phone' ? 'phone number' : 'email' }} and we'll take it from there.
  </p>

  <!-- Starts over unless there's an error to show: a failed text switches to email. -->
  <Form
    v-if="method === 'phone'"
    v-slot="{ processing, errors }"
    route="auth_entry.store_phone"
    :options="{ preserveState: 'errors' }"
  >
    <div :class="auth.form">
      <div :class="field.wrapper">
        <label :class="field.label" for="phone">Phone number</label>
        <input
          id="phone"
          name="phone"
          type="tel"
          inputmode="tel"
          :class="field.input"
          autocomplete="tel"
          placeholder="555 123 4567"
          autofocus
          :aria-invalid="errors.phone ? 'true' : 'false'"
        />
        <span v-if="errors.phone" :class="field.error">{{ errors.phone }}</span>
      </div>

      <input type="hidden" name="remember" :value="rememberValue" />
      <button type="submit" :class="['mt-1', button({ block: true })]" :disabled="processing">
        {{ processing ? 'Sending a code…' : 'Text me a code' }}
      </button>
      <p class="text-px-12.5 text-muted">US and Canadian numbers only.</p>
    </div>
  </Form>

  <Form v-else v-slot="{ processing, errors }" route="auth_entry.store">
    <div :class="auth.form">
      <div :class="field.wrapper">
        <label :class="field.label" for="email">Email</label>
        <input
          id="email"
          name="email"
          type="email"
          :class="field.input"
          autocomplete="email"
          placeholder="you@example.com"
          :value="email"
          autofocus
          :aria-invalid="errors.email ? 'true' : 'false'"
        />
        <span v-if="errors.email" :class="field.error">{{ errors.email }}</span>
      </div>

      <input v-if="appChallenge" type="hidden" name="app_challenge" :value="appChallenge" />
      <input v-if="appHandback" type="hidden" name="app_handback" :value="appHandback" />
      <input type="hidden" name="remember" :value="rememberValue" />
      <button type="submit" :class="['mt-1', button({ block: true })]" :disabled="processing">
        {{ processing ? 'One moment…' : 'Continue' }}
      </button>
    </div>
  </Form>

  <!-- Outside the forms: it applies to the phone, email and social sign-in alike. -->
  <label class="mt-4 flex items-center gap-2.5 text-sm text-ink-2">
    <input
      v-model="remember"
      type="checkbox"
      class="size-4 accent-[var(--brand)]"
      data-testid="remember-me"
    />
    Keep me signed in
  </label>

  <p v-if="legal.terms || legal.privacy" :class="auth.footer">
    By continuing you agree to the
    <a v-if="legal.terms" :href="apiUrl('/terms')" :class="link">Terms and Conditions</a>
    <template v-if="legal.terms && legal.privacy"> and </template>
    <a v-if="legal.privacy" :href="apiUrl('/privacy')" :class="link">Privacy Policy</a>.
  </p>

  <p v-if="canText" :class="auth.footer">
    <button type="button" :class="link" @click="method = method === 'phone' ? 'email' : 'phone'">
      {{ method === 'phone' ? 'Use your email instead' : 'Use your phone number instead' }}
    </button>
  </p>

  <template v-if="providers.length">
    <div
      class="mt-[22px] flex items-center gap-3 text-px-12.5 text-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line"
    >
      <span>or</span>
    </div>

    <div class="mt-3.5 flex flex-col gap-2.5">
      <!--
        Plain links on purpose: OAuth needs a full-page redirect to the
        provider, not an Inertia visit. In the iOS app it runs in the
        system's sign-in sheet instead (providers refuse WebViews).
      -->
      <a
        v-for="provider in providers"
        :key="provider.name"
        :href="providerUrl(provider.name)"
        :class="button({ variant: 'secondary', block: true })"
        @click="onProviderClick($event, provider.name)"
      >
        <ProviderLogo :provider="provider.name" />
        Continue with {{ provider.label }}
      </a>
    </div>
  </template>
</template>

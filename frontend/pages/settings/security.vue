<script setup lang="ts">
// Settings → Security: set or change the password, turn 2FA on or off.
// The password never leaves the browser: the current one signs a one-time
// challenge and the new one is sent only as a public key (with proof).
import { ref } from 'vue'
import { useAppState } from '~/lib/app_state'
import { Form, Link } from '~/components/navigation'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import IphoneSecurity from '~/components/iphone_security.vue'
import { urlFor } from '~/client'
import { usePasswordForm } from '~/composables/use_password_form'
import { useSavedPassword } from '~/composables/use_saved_password'
import { hasSecureStore } from '~/lib/secure_store'
import {
  type Challenge,
  passwordProblem,
  newKeyFor,
  rememberUnlock,
  rewrapForNewPassword,
  signFor,
} from '~/lib/password'
import { button, field, link } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })
const props = defineProps<{
  email: string | null
  passwordId: string
  phone: string | null
  hasPassword: boolean
  hasTwoFactor: boolean
  hasAuthenticator: boolean
  smsTwoFactorPhone: string | null
  /** Whether this server texts codes at all (SMS_ENABLED). */
  canText: boolean
  textSent: boolean
  /** Missing on the copy shown offline (see remember in router.ts). */
  challenges?: { change: Challenge | null; set: Challenge }
}>()

const appState = useAppState()
const saved = useSavedPassword(() => props.passwordId)
const currentPassword = ref('')
/**
 * The current password is forgotten: set a new one without it. The route
 * already asks to confirm it's you (a texted code, an emailed link or a 2FA
 * code) first. Its copy of the encryption key can't be carried over, so the
 * keys then open on new browsers with a passkey or the recovery key.
 */
const forgot = ref(false)
const password = ref('')
const passwordConfirmation = ref('')
const { processing, errors, submit } = usePasswordForm()

function savePassword() {
  let derived: Awaited<ReturnType<typeof newKeyFor>> | null = null
  submit(
    urlFor('security.update_password'),
    async () => {
      const challenges = props.challenges
      if (!challenges) throw new Error('Connect to the internet to change your password.')
      derived = await newKeyFor(password.value, props.passwordId, challenges.set)
      const data: Record<string, unknown> = { newKey: derived.newKey, proof: derived.proof }
      if (props.hasPassword && forgot.value) {
        data.forgot = true
      } else if (props.hasPassword && challenges.change) {
        const current = await signFor(
          currentPassword.value,
          props.passwordId,
          challenges.change,
          'change'
        )
        data.currentSignature = current.signature
        // Carry the password-wrapped encryption key over to the new password.
        const method = appState.user
          ? await rewrapForNewPassword(appState.user.id, current.keys.unlock, derived.keys.unlock)
          : null
        if (method) data.unlockMethod = method
      }
      return data
    },
    {
      check: () => {
        const problem = passwordProblem(password.value, props.passwordId)
        if (problem) return { password: problem }
        if (password.value !== passwordConfirmation.value)
          return { passwordConfirmation: "The passwords don't match." }
        return null
      },
      onSuccess: () => {
        if (derived) rememberUnlock(props.passwordId, derived.keys)
        // Keep the copy on this iPhone right.
        if (saved.saved.value) saved.save(password.value)
        currentPassword.value = ''
        forgot.value = false
        password.value = ''
        passwordConfirmation.value = ''
      },
    }
  )
}
</script>

<template>
  <Section
    title="Account"
    :description="
      email && phone
        ? 'You can sign in with your email or your phone number. People can start a chat with you by either one.'
        : email
          ? 'The email address you sign in with. Add a phone number to sign in with it too.'
          : 'You sign in with your phone number. Add an email to sign in with it too.'
    "
  >
    <div :class="[field.wrapper, 'max-w-sm']">
      <span id="account-email-label" :class="field.label">Email</span>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p
          :class="['text-px-14.5 break-all', email ? 'text-ink' : 'text-subtle']"
          aria-labelledby="account-email-label"
          data-testid="account-email"
        >
          {{ email ?? 'None' }}
        </p>
        <Link route="sign_in_email.show" :class="link" data-testid="edit-email">
          {{ email ? 'Change' : 'Add an email' }}
        </Link>
      </div>
    </div>
    <div :class="[field.wrapper, 'mt-4 max-w-sm']">
      <span id="account-phone-label" :class="field.label">Phone number</span>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p
          :class="['text-px-14.5', phone ? 'text-ink' : 'text-subtle']"
          aria-labelledby="account-phone-label"
          data-testid="account-phone"
        >
          {{ phone ?? 'None' }}
        </p>
        <Link v-if="canText" route="phone.show" :class="link" data-testid="edit-phone">
          {{ phone ? 'Change' : 'Add a phone number' }}
        </Link>
        <Form v-if="phone && email" v-slot="{ processing: removing }" route="phone.destroy">
          <button type="submit" :class="link" :disabled="removing">Remove</button>
        </Form>
      </div>
    </div>
  </Section>

  <Section
    title="Password"
    :description="
      hasPassword
        ? 'Change the password you sign in with.'
        : email
          ? 'You sign in with emailed links. Add a password to sign in without opening your inbox.'
          : 'You sign in with texted codes. Add a password to sign in without waiting for a text.'
    "
  >
    <form
      :action="urlFor('security.update_password')"
      method="post"
      class="flex max-w-sm flex-col gap-4"
      @submit.prevent="savePassword"
    >
      <p
        v-if="hasPassword && forgot"
        class="text-sm text-pretty text-muted"
        data-testid="forgot-note"
      >
        You'll confirm it's you first. Your messages stay encrypted, but your new password won't
        unlock them on a new browser. Use your passkey or recovery key there.
      </p>
      <div v-else-if="hasPassword" :class="field.wrapper">
        <label :class="field.label" for="currentPassword">Current password</label>
        <input
          id="currentPassword"
          v-model="currentPassword"
          name="currentPassword"
          type="password"
          :class="field.input"
          autocomplete="current-password"
          :aria-invalid="errors.currentPassword ? 'true' : 'false'"
        />
        <span v-if="errors.currentPassword" :class="field.error">{{ errors.currentPassword }}</span>
        <button
          type="button"
          :class="['self-start', link]"
          data-testid="forgot-password"
          @click="forgot = true"
        >
          Forgot your current password?
        </button>
      </div>

      <div :class="field.wrapper">
        <label :class="field.label" for="password">New password</label>
        <input
          id="password"
          v-model="password"
          name="password"
          type="password"
          :class="field.input"
          autocomplete="new-password"
          :aria-invalid="errors.password ? 'true' : 'false'"
        />
        <span v-if="errors.password" :class="field.error">{{ errors.password }}</span>
      </div>

      <div :class="field.wrapper">
        <label :class="field.label" for="passwordConfirmation">Confirm new password</label>
        <input
          id="passwordConfirmation"
          v-model="passwordConfirmation"
          name="passwordConfirmation"
          type="password"
          :class="field.input"
          autocomplete="new-password"
          :aria-invalid="errors.passwordConfirmation ? 'true' : 'false'"
        />
        <span v-if="errors.passwordConfirmation" :class="field.error">
          {{ errors.passwordConfirmation }}
        </span>
      </div>

      <div>
        <button type="submit" :class="button()" :disabled="processing">
          {{ processing ? 'One moment…' : hasPassword ? 'Change password' : 'Set password' }}
        </button>
      </div>
    </form>
  </Section>

  <IphoneSecurity
    v-if="hasSecureStore() && appState.user"
    :user="appState.user"
    :has-password="hasPassword"
    :saved="saved"
  />

  <Section
    title="Two-factor authentication"
    :description="
      hasTwoFactor
        ? 'On. Signing in also asks for a code.'
        : 'Ask for a code on every sign-in, from an authenticator app or by text message.'
    "
  >
    <div class="flex flex-col gap-6">
      <div class="flex flex-col gap-3">
        <h3 class="text-px-14.5 font-medium text-ink">Authenticator app</h3>
        <div v-if="!hasAuthenticator">
          <Link route="security.setup_two_factor" :class="button({ variant: 'secondary' })">
            Set up an authenticator app
          </Link>
        </div>
        <Form
          v-else
          v-slot="{ processing: busy, errors: formErrors }"
          route="security.disable_two_factor"
          class="flex max-w-sm flex-col gap-4"
        >
          <p class="text-sm text-muted">On.</p>
          <div :class="field.wrapper">
            <label :class="field.label" for="code">Code to turn it off</label>
            <input
              id="code"
              name="code"
              type="text"
              :class="field.input"
              autocomplete="one-time-code"
              placeholder="123456"
              :aria-invalid="formErrors.code ? 'true' : 'false'"
            />
            <span v-if="formErrors.code" :class="field.error">{{ formErrors.code }}</span>
          </div>
          <div>
            <button type="submit" :class="button({ variant: 'secondary' })" :disabled="busy">
              Turn off the authenticator app
            </button>
          </div>
        </Form>
      </div>

      <div v-if="canText || smsTwoFactorPhone" class="flex flex-col gap-3">
        <h3 class="text-px-14.5 font-medium text-ink">Text message</h3>
        <div v-if="!smsTwoFactorPhone">
          <Link route="two_factor_sms.show" :class="button({ variant: 'secondary' })">
            Set up text message codes
          </Link>
        </div>
        <template v-else>
          <p class="text-sm text-muted" data-testid="sms-two-factor-phone">
            On. Codes go to {{ smsTwoFactorPhone }}.
          </p>
          <Form
            v-if="canText"
            v-slot="{ processing: sending }"
            route="two_factor_sms.send_disable_code"
          >
            <button type="submit" :class="link" :disabled="sending">
              {{ textSent ? 'Text me another code' : 'Text me a code to turn it off' }}
            </button>
          </Form>
          <Form
            v-slot="{ processing: busy, errors: formErrors }"
            route="two_factor_sms.disable"
            class="flex max-w-sm flex-col gap-4"
          >
            <div :class="field.wrapper">
              <label :class="field.label" for="smsCode">{{
                canText
                  ? 'Code to turn it off'
                  : 'Code from your authenticator app, or a recovery code'
              }}</label>
              <input
                id="smsCode"
                name="smsCode"
                type="text"
                :class="field.input"
                autocomplete="one-time-code"
                placeholder="123456"
                :aria-invalid="formErrors.smsCode ? 'true' : 'false'"
              />
              <span v-if="formErrors.smsCode" :class="field.error">{{ formErrors.smsCode }}</span>
            </div>
            <div>
              <button type="submit" :class="button({ variant: 'secondary' })" :disabled="busy">
                Turn off text message codes
              </button>
            </div>
          </Form>
        </template>
      </div>
    </div>
  </Section>

  <Section
    title="Encryption recovery key"
    description="Unlocks your messages if you lose your passkey and password. Make a new one if you lost it or someone else saw it; the old key then stops working."
  >
    <div>
      <Link route="security.recovery_key" :class="button({ variant: 'secondary' })">
        Create a new recovery key
      </Link>
    </div>
  </Section>

  <Section
    v-if="hasTwoFactor"
    title="Recovery codes"
    description="Lost your codes or used most of them? Get a new set. The old codes stop working."
  >
    <Form
      v-slot="{ processing: busy, errors: formErrors }"
      route="security.regenerate_recovery_codes"
      class="flex max-w-sm flex-col gap-4"
    >
      <div :class="field.wrapper">
        <label :class="field.label" for="recoveryCode">
          {{ hasAuthenticator ? 'Code from your app' : 'Code from a text' }}
        </label>
        <input
          id="recoveryCode"
          name="code"
          type="text"
          :class="field.input"
          autocomplete="one-time-code"
          placeholder="123456"
          :aria-invalid="formErrors.code ? 'true' : 'false'"
        />
        <span v-if="formErrors.code" :class="field.error">{{ formErrors.code }}</span>
      </div>
      <div>
        <button type="submit" :class="button({ variant: 'secondary' })" :disabled="busy">
          Get new recovery codes
        </button>
      </div>
    </Form>
  </Section>

  <Section
    title="Delete account"
    description="Deletes your account, messages and settings for good. Groups you own go to whoever was added first."
  >
    <div>
      <Link href="/settings/account/delete" :class="button({ variant: 'secondary' })">
        Delete account…
      </Link>
    </div>
  </Section>
</template>

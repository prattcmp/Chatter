<script setup lang="ts">
/**
 * Settings → Security, in the iOS app: the Face ID lock, the saved password
 * and the PIN lock. All stay on this iPhone; the server never hears about them.
 */
import { computed, onMounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Link } from '~/components/navigation'
import Section from '~/components/section.vue'
import { useE2ee } from '~/composables/use_e2ee'
import type { useSavedPassword } from '~/composables/use_saved_password'
import { WrongPinError } from '~/lib/e2ee/keystore'
import { isPin } from '~/lib/secure_store'
import { type AppLockStatus, appLock, biometryName } from '~/lib/app_lock'
import { useAppState } from '~/lib/app_state'
import { button, field, link } from '~/styles'

const props = defineProps<{
  user: { id: number; email: string | null; passwordId: string; fullName: string | null }
  hasPassword: boolean
  saved: ReturnType<typeof useSavedPassword>
}>()

const { client, status, open } = useE2ee()
const appState = useAppState()
const busy = ref(false)
const failure = ref<{ form: 'lock' | 'password' | 'pin'; message: string } | null>(null)

const hasPin = ref(false)
const lock = ref<AppLockStatus | null>(null)
onMounted(async () => {
  lock.value = await appLock.status()
  await open(props.user).catch(() => undefined)
  hasPin.value = client.value?.hasPin ?? false
})

async function attempt(form: 'lock' | 'password' | 'pin', work: () => Promise<unknown>) {
  if (busy.value) return
  busy.value = true
  failure.value = null
  try {
    await work()
  } catch (error) {
    // Out of tries: the local data is gone, so unlock again from the start.
    if (error instanceof WrongPinError && !error.triesLeft) window.location.href = '/chats'
    failure.value = { form, message: (error as Error).message }
  } finally {
    busy.value = false
  }
}

/* --------------------------------- Face ID -------------------------------- */

const lockName = computed(() => biometryName(lock.value?.biometry ?? 'none'))

const turnOnLock = () =>
  attempt('lock', async () => {
    // Asks for Face ID once, so it's known to work before it's needed.
    if (!(await appLock.turnOn())) return
    lock.value = await appLock.status()
    toast.success(`${lockName.value} lock is on`)
  })

const turnOffLock = () =>
  attempt('lock', async () => {
    await appLock.turnOff()
    lock.value = await appLock.status()
    toast.success(`${lockName.value} lock is off`)
  })

/* ------------------------------ Saved password ----------------------------- */

const password = ref('')
const isSaved = computed(() => props.saved.saved.value)

const savePassword = () =>
  attempt('password', async () => {
    await open(props.user)
    // Throws unless it's the account's password.
    await client.value!.passwordUnlockFor(password.value)
    await props.saved.save(password.value)
    password.value = ''
  })

const removePassword = () => attempt('password', () => props.saved.remove())

/* ----------------------------------- PIN ----------------------------------- */

const currentPin = ref('')
const pin = ref('')
const pinAgain = ref('')

function clearPins() {
  currentPin.value = pin.value = pinAgain.value = ''
}

const savePin = () =>
  attempt('pin', async () => {
    if (!isPin(pin.value)) throw new Error('Use 4 to 6 digits.')
    if (pin.value !== pinAgain.value) throw new Error("The PINs don't match.")
    if (hasPin.value) await client.value!.changePin(currentPin.value, pin.value)
    else await client.value!.setPin(pin.value)
    toast.success(hasPin.value ? 'PIN changed' : 'PIN lock is on')
    hasPin.value = true
    clearPins()
  })

const removePin = () =>
  attempt('pin', async () => {
    if (!isPin(currentPin.value)) throw new Error('Enter your current PIN.')
    await client.value!.removePin(currentPin.value)
    toast.success('PIN lock is off')
    hasPin.value = false
    clearPins()
  })

const pinInput = {
  type: 'password',
  inputmode: 'numeric',
  maxlength: 6,
  autocomplete: 'off',
} as const
</script>

<template>
  <Section
    v-if="lock?.available"
    :title="`${lockName} lock`"
    :description="
      appState.remembered
        ? `Ask for ${lockName} when the app opens and after 5 minutes away, before showing your chats. It doesn't sign you in: logging out turns it off.`
        : `${lockName} can lock the app only while you stay signed in. Log out, then sign in again with Keep me signed in ticked.`
    "
  >
    <div v-if="appState.remembered" class="flex flex-wrap gap-2.5">
      <button
        v-if="lock?.on"
        type="button"
        :class="button({ variant: 'secondary' })"
        :disabled="busy"
        data-testid="app-lock-off"
        @click="turnOffLock"
      >
        Turn off
      </button>
      <button
        v-else
        type="button"
        :class="button({ variant: 'secondary' })"
        :disabled="busy"
        data-testid="app-lock-on"
        @click="turnOnLock"
      >
        Turn on {{ lockName }} lock
      </button>
    </div>
    <span v-if="failure?.form === 'lock'" :class="field.error" role="alert">
      {{ failure.message }}
    </span>
  </Section>

  <Section
    v-if="hasPassword && (saved.offered.value || isSaved)"
    title="Saved password"
    :description="
      isSaved
        ? 'Saved on this iPhone. Face ID, Touch ID, or your passcode fills it in. Logging out removes it.'
        : 'Save your password on this iPhone, and use Face ID, Touch ID, or your passcode instead of typing it.'
    "
  >
    <div v-if="isSaved">
      <button
        type="button"
        :class="button({ variant: 'secondary' })"
        :disabled="busy"
        data-testid="saved-password-remove"
        @click="removePassword"
      >
        Remove saved password
      </button>
    </div>
    <form v-else class="flex max-w-sm flex-col gap-4" @submit.prevent="savePassword">
      <div :class="field.wrapper">
        <label :class="field.label" for="passwordToSave">Password</label>
        <input
          id="passwordToSave"
          v-model="password"
          name="passwordToSave"
          type="password"
          autocomplete="current-password"
          :class="field.input"
        />
      </div>
      <div>
        <button
          type="submit"
          :class="button({ variant: 'secondary' })"
          :disabled="busy || !password"
        >
          Save on this iPhone
        </button>
      </div>
    </form>
    <span v-if="failure?.form === 'password'" :class="field.error" role="alert">
      {{ failure.message }}
    </span>
  </Section>

  <Section
    title="PIN lock"
    description="Ask for a PIN to read your messages on this iPhone, when the app opens and after 5 minutes away. It doesn't sign you in. After 10 wrong tries, you need your password, passkey, or recovery key."
  >
    <p v-if="status !== 'ready'" class="text-sm text-muted">
      <Link route="chats" :class="link">Unlock your messages</Link> first.
    </p>
    <form v-else class="flex max-w-sm flex-col gap-4" @submit.prevent="savePin">
      <div v-if="hasPin" :class="field.wrapper">
        <label :class="field.label" for="currentPin">Current PIN</label>
        <input
          id="currentPin"
          v-model="currentPin"
          name="currentPin"
          v-bind="pinInput"
          :class="field.input"
        />
      </div>
      <div :class="field.wrapper">
        <label :class="field.label" for="newPin">{{ hasPin ? 'New PIN' : 'PIN' }}</label>
        <input id="newPin" v-model="pin" name="newPin" v-bind="pinInput" :class="field.input" />
        <span :class="field.hint">4 to 6 digits</span>
      </div>
      <div :class="field.wrapper">
        <label :class="field.label" for="newPinAgain">{{ hasPin ? 'New PIN' : 'PIN' }} again</label>
        <input
          id="newPinAgain"
          v-model="pinAgain"
          name="newPinAgain"
          v-bind="pinInput"
          :class="field.input"
        />
      </div>
      <span v-if="failure?.form === 'pin'" :class="field.error" role="alert">
        {{ failure.message }}
      </span>
      <div class="flex flex-wrap gap-2.5">
        <button
          type="submit"
          :class="button({ variant: 'secondary' })"
          :disabled="busy"
          data-testid="pin-save"
        >
          {{ hasPin ? 'Change PIN' : 'Turn on PIN lock' }}
        </button>
        <button
          v-if="hasPin"
          type="button"
          :class="button({ variant: 'ghost' })"
          :disabled="busy"
          data-testid="pin-remove"
          @click="removePin"
        >
          Turn off
        </button>
      </div>
      <p v-if="hasPin && isSaved" class="text-px-13 text-pretty text-muted">
        Your password is saved on this iPhone too, so someone who knows its passcode can get past
        the PIN.
      </p>
    </form>
  </Section>
</template>

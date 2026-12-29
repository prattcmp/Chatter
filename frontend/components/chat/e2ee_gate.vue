<script setup lang="ts">
/**
 * Shown instead of the chat until this browser holds unlocked keys:
 *
 * - new account: protect the keys with a passkey or a password, then save
 *   the recovery key. A passwordless account creates its password here; it
 *   then also signs in. An account that already has one types it, or, if
 *   it was forgotten, makes a new one that replaces it (a setup or reset
 *   replaces every key the old one unlocked, so nothing is lost).
 * - existing account on a new browser: unlock with a passkey, the password
 *   or the recovery key. Right after a password sign-in this happens by
 *   itself, with the value derived at sign-in.
 * - PIN lock (iOS app): enter the PIN to open this iPhone's local data.
 */
import { computed, ref, watch } from 'vue'
import { KeyRound, LockKeyhole, ShieldCheck, Fingerprint } from '@lucide/vue'
import { toast } from 'vue-sonner'
import SavePassword from '~/components/save_password.vue'
import { safeNext } from '~/components/navigation'
import { useE2ee } from '~/composables/use_e2ee'
import { useSavedPassword } from '~/composables/use_saved_password'
import { ApiError } from '~/lib/http'
import { WrongSecretError } from '~/lib/e2ee/client'
import { PrfUnsupportedError, passkeysAvailable } from '~/lib/e2ee/passkey'
import { api } from '~/lib/http'
import { isPin } from '~/lib/secure_store'
import { router } from '~/router'
import { forgetUnlock, passwordProblem, pendingUnlock } from '~/lib/password'
import { type Bytes, fromB64 } from '@shared/e2ee/bytes'
import type { HybridSig } from '@shared/e2ee/hybrid_sig'
import {
  type LoginPublicKey,
  type PasswordKeys,
  derivePasswordKeys,
  displayPasswordId,
  signChallenge,
} from '@shared/e2ee/password'
import { button, field, link } from '~/styles'

defineEmits<{ retry: [] }>()

const { client, status, error: loadError, sync, offerPasskey } = useE2ee()

const busy = ref(false)
const failure = ref<string | null>(null)
/** The last failure was what was typed, not the connection, the server or this device. */
let wrongSecret = false

async function attempt(work: () => Promise<unknown>) {
  busy.value = true
  failure.value = null
  wrongSecret = false
  try {
    await work()
    sync()
  } catch (error) {
    if (error instanceof ApiError && error.body?.error === 'confirm') {
      // Resetting keys is a security change: confirm it's you first.
      window.location.href = safeNext(String(error.body.confirmUrl))
      return
    }
    wrongSecret = error instanceof WrongSecretError
    failure.value =
      error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'The passkey prompt was closed. Try again.'
        : (error as Error).message
    // Failing can change the status too (out of PIN tries).
    sync()
  } finally {
    busy.value = false
  }
}

/* ---------------------------------- Setup ---------------------------------- */

/**
 * Order: intro → how to protect the keys (passkey or password) → recovery
 * key → commit. The protection is chosen first because creating a password
 * may need a "confirm it's you" detour, which must happen before the user
 * saves a recovery key that would then be thrown away.
 */
const setup = ref<ReturnType<NonNullable<typeof client.value>['prepareSetup']> | null>(null)
const step = ref<'protect' | 'recovery'>('protect')
const savedRecovery = ref(false)
const resetting = ref(false)
/** Accounts with a password reuse it; others create one here. */
const hasAccountPassword = computed(() => client.value?.hasAccountPassword() ?? false)
/** The account has a password the user doesn't remember: make a new one instead. */
const forgotPassword = ref(false)
/** Whether this step creates a password (a first one, or one replacing a forgotten one). */
const createsPassword = computed(() => !hasAccountPassword.value || forgotPassword.value)
const usePassword = ref(!passkeysAvailable())
const newPassword = ref('')
const newPasswordAgain = ref('')
const currentPassword = ref('')

type Choice = {
  passkey: boolean
  passwordUnlock?: Bytes
  create?: PasswordKeys
  /** `create` replaces the account's forgotten password. */
  replace?: boolean
}
let choice: Choice = { passkey: true }

const passwordId = () => client.value!.user.passwordId
/** Derived at a password sign-in moments ago, so there's nothing to retype. */
const signedInWithPassword = () => hasAccountPassword.value && !!pendingUnlock(passwordId())

/*
 * "Confirm it's you" is a full page load, which loses everything on this
 * screen. So it's asked before a step starts, never in the middle of one,
 * and the confirm page comes back here with a marker saying which step to
 * reopen (`?e2ee=`). Nothing secret goes in the marker: the new password
 * is typed again, and a recovery key is only shown once confirmed.
 */
const RESUME_PARAM = 'e2ee'
type Resume = 'reset' | 'forgot' | 'password'

/** This page, marked to reopen `resume` after confirming. */
function returnTo(resume: Resume) {
  const url = new URL(router.currentRoute.value.fullPath, window.location.origin)
  url.searchParams.set(RESUME_PARAM, resume)
  return url.pathname + url.search
}

/**
 * Resolves once confirmed recently; otherwise the server's "confirm" answer
 * makes attempt() go to the confirm page. `explicit` for replacing a
 * forgotten password, which a recent sign-in doesn't cover.
 */
function confirmFirst(resume: Resume, explicit = false) {
  return api('POST', '/e2ee/confirm-check', {
    returnTo: returnTo(resume),
    ...(explicit ? { explicit } : {}),
  })
}

/**
 * Whether a reset replaces the account password too. Reaching a reset means
 * every way to unlock is lost, so a password that unlocked the keys is
 * forgotten: no point asking for it. One that only signs in (it never
 * unlocked them) may well be remembered, so that one is asked for as usual.
 */
const resetReplacesPassword = () => hasAccountPassword.value && !passwordOnlySignsIn.value

/** Straight to protecting the new keys: the "Lost all of them?" text was the intro. */
function beginReset() {
  resetting.value = true
  startSetup()
  forgotPassword.value = resetReplacesPassword()
}

function startReset() {
  return attempt(async () => {
    const replace = resetReplacesPassword()
    await confirmFirst(replace ? 'forgot' : 'reset', replace)
    beginReset()
  })
}

function cancelReset() {
  resetting.value = false
  setup.value = null
  forgotPassword.value = false
}

function forgetAccountPassword() {
  return attempt(async () => {
    await confirmFirst('forgot', true)
    forgotPassword.value = true
    currentPassword.value = ''
  })
}

function startSetup() {
  setup.value = client.value!.prepareSetup()
  step.value = 'protect'
  savedRecovery.value = false
}

function copyRecovery() {
  navigator.clipboard
    ?.writeText(setup.value!.recoveryKey)
    .then(() => toast.success('Recovery key copied'))
}

const newPasswordProblem = computed(() => {
  const problem = passwordProblem(newPassword.value, passwordId())
  if (problem) return problem
  if (newPassword.value !== newPasswordAgain.value) return "The passwords don't match."
  return null
})

/** Next: the recovery key, unless it was already saved (a retry). */
async function afterChoice() {
  if (savedRecovery.value) return finishSetup()
  // Saving a reset needs a recent confirmation. Ask now, while there's
  // nothing to lose: after the recovery key is shown, the detour would
  // throw away the key the user just saved.
  if (resetting.value) await confirmFirst(choice.replace ? 'forgot' : 'reset', !!choice.replace)
  step.value = 'recovery'
}

function choosePasskey() {
  return attempt(async () => {
    // The account password unlocks too when we already have it.
    const known = createsPassword.value ? null : pendingUnlock(passwordId())
    choice = { passkey: true, passwordUnlock: known ?? undefined }
    await afterChoice()
  })
}

function choosePassword() {
  return attempt(async () => {
    if (!createsPassword.value) {
      const unlock =
        pendingUnlock(passwordId()) ??
        (await client.value!.passwordUnlockFor(currentPassword.value))
      choice = { passkey: false, passwordUnlock: unlock }
    } else {
      if (newPasswordProblem.value) throw new Error(newPasswordProblem.value)
      const replace = hasAccountPassword.value
      // Creating a password is a security change: may redirect to confirm first.
      await api('POST', '/e2ee/password-challenge', {
        ...(replace ? { replace } : {}),
        returnTo: returnTo(replace ? 'forgot' : 'password'),
      })
      const keys = await derivePasswordKeys(newPassword.value, passwordId())
      choice = { passkey: false, passwordUnlock: keys.unlock, create: keys, replace }
    }
    await afterChoice()
  })
}

function recoverySaved() {
  savedRecovery.value = true
  return finishSetup()
}

function finishSetup() {
  return attempt(async () => {
    try {
      let login: { newKey: LoginPublicKey; proof: HybridSig; replace?: boolean } | undefined
      if (choice.create) {
        // A fresh nonce: the user may have spent a while saving the recovery key.
        const { nonce } = await api<{ nonce: string }>('POST', '/e2ee/password-challenge', {
          ...(choice.replace ? { replace: true } : {}),
          returnTo: returnTo(choice.replace ? 'forgot' : 'password'),
        })
        login = {
          newKey: choice.create.publicKey,
          proof: signChallenge(choice.create.signer, 'set', passwordId(), fromB64(nonce)),
          ...(choice.replace ? { replace: true } : {}),
        }
      }
      await setup.value!.commit({
        passkey: choice.passkey,
        passwordUnlock: choice.passwordUnlock,
        login,
      })
      forgetUnlock()
    } catch (error) {
      // Back to the choice (the recovery key stays the same and saved).
      step.value = 'protect'
      if (error instanceof PrfUnsupportedError) usePassword.value = true
      throw error
    }
    setup.value = null
    resetting.value = false
    forgotPassword.value = false
    toast.success(
      choice.replace
        ? 'Encryption is on, and your new password replaces the old one.'
        : choice.create
          ? 'Encryption is on. You can also sign in with your new password.'
          : 'Encryption is set up on this browser'
    )
  })
}

/* ----------------------------------- PIN ----------------------------------- */

const pinInput = ref('')

function unlockPin() {
  const pin = pinInput.value
  pinInput.value = ''
  return attempt(() => client.value!.unlockWithPin(pin))
}

function forgetPin() {
  return attempt(() => client.value!.forgetPin())
}

/* --------------------------------- Unlock --------------------------------- */

const methods = computed(() => client.value?.unlockMethods() ?? [])
const hasPasskey = computed(() => methods.value.some((m) => m.kind === 'passkey'))
const hasPasswordMethod = computed(() => methods.value.some((m) => m.kind === 'password'))
/** Any password-type method (including ones made before passwords were unified). */
const hasAnyPassword = computed(() =>
  methods.value.some((m) => m.kind === 'password' || m.kind === 'passphrase')
)
/** The password only signs in: it was set without the old one, so it never got the keys. */
const passwordOnlySignsIn = computed(() => hasAccountPassword.value && !hasAnyPassword.value)
const unlockMode = ref<'choose' | 'recovery' | 'password'>('choose')
const recoveryInput = ref('')
const passwordInput = ref('')

/** Just signed in with the password: unlock with it, no second prompt. */
watch(
  [status, hasPasswordMethod],
  ([current, hasMethod]) => {
    if (current !== 'locked' || !hasMethod || busy.value) return
    const unlock = pendingUnlock(passwordId())
    if (!unlock) return
    attempt(async () => {
      try {
        await client.value!.unlockWithPasswordUnlock(unlock)
        client.value!.forgetUnlockSecret()
      } catch (error) {
        // It only signs in (see passwordOnlySignsIn): fall back to the usual choices.
        if (!(error instanceof WrongSecretError)) throw error
      } finally {
        forgetUnlock()
      }
    })
  },
  { immediate: true }
)

function unlockPassword() {
  return attempt(async () => {
    await client.value!.unlockWithPassword(passwordInput.value)
    await saveIfWanted(passwordInput.value)
    offerPasskey.value = passkeysAvailable() && !hasPasskey.value
  })
}

const { offered, saved, wanted, check, read, saveIfWanted } = useSavedPassword(
  () => client.value?.user.passwordId
)
watch(() => client.value?.user.passwordId, check)

async function unlockSavedPassword() {
  const password = await read()
  if (!password) return
  passwordInput.value = password
  await unlockPassword()
  if (!failure.value) return
  passwordInput.value = ''
  // Any other failure says what to do, and the saved password may be fine.
  if (!wrongSecret) return
  saved.value = false
  unlockMode.value = 'password'
  failure.value = "Your saved password didn't work. Type it instead."
}

function unlockPasskey() {
  return attempt(() => client.value!.unlockWithPasskey())
}

function unlockRecovery() {
  return attempt(async () => {
    await client.value!.unlockWithRecoveryKey(recoveryInput.value)
    offerPasskey.value = passkeysAvailable()
  })
}

function addPasskey() {
  return attempt(async () => {
    await client.value!.addPasskey()
    offerPasskey.value = false
    toast.success('Passkey added. Use it to unlock on your other browsers.')
  })
}

function skipPasskey() {
  client.value!.forgetUnlockSecret()
  offerPasskey.value = false
}

/* ------------------------- Back from confirming ------------------------- */

function readResume(): Resume | null {
  const value = router.currentRoute.value.query[RESUME_PARAM]
  return value === 'reset' || value === 'forgot' || value === 'password' ? value : null
}
let resume = readResume()

/** Reopen the step that sent us to "confirm it's you". Last: it uses everything above. */
watch(
  status,
  (current) => {
    if (!resume || current === 'loading') return
    const reopen = resume
    resume = null
    const query = { ...router.currentRoute.value.query }
    delete query[RESUME_PARAM]
    void router.replace({ query })
    if (current === 'locked') beginReset()
    else if (current === 'new') startSetup()
    else return
    if (reopen === 'reset') return
    usePassword.value = true
    if (reopen === 'forgot') forgotPassword.value = true
  },
  { immediate: true }
)
</script>

<template>
  <div class="grid min-h-full place-items-center overflow-y-auto p-6">
    <div class="w-full max-w-[460px] rounded-card border border-line-2 bg-card p-7 max-[720px]:p-5">
      <div v-if="status === 'loading'" class="py-10 text-center text-sm text-muted">
        <div v-if="loadError" data-testid="e2ee-load-error">
          <p class="text-pretty">{{ loadError }}</p>
          <button
            type="button"
            :class="['mt-4', button({ size: 'sm' })]"
            data-testid="e2ee-retry"
            @click="$emit('retry')"
          >
            Try again
          </button>
        </div>
        <template v-else>Loading your encryption keys…</template>
      </div>

      <!-- New account (or a reset): create keys. -->
      <template v-else-if="status === 'new' || resetting">
        <div class="mb-4 grid size-10 place-items-center rounded-full bg-paper text-brand">
          <ShieldCheck :size="20" />
        </div>
        <h2 class="text-lg font-semibold">
          {{ resetting ? 'Start over with new keys' : 'Turn on end-to-end encryption' }}
        </h2>

        <template v-if="!setup">
          <p class="mt-2 text-sm text-pretty text-muted">
            Your messages will be encrypted on this device before they're sent. Only the people in
            the chat can read them.
          </p>
          <p class="mt-2 text-sm text-pretty text-muted">
            Neither Chatter nor anyone else with access to our servers can read them. This service
            uses post-quantum cryptography (ML-KEM) alongside classic X25519 to secure your
            messages.
          </p>
          <button
            type="button"
            data-testid="e2ee-start"
            :class="['mt-6', button({ block: true })]"
            @click="startSetup"
          >
            Get started
          </button>
        </template>

        <!-- How to protect the keys. -->
        <template v-else-if="step === 'protect'">
          <p class="mt-2 text-sm text-pretty text-muted">
            <template v-if="!usePassword">
              Protect your keys with a passkey. You'll unlock new browsers with Face ID, Touch ID,
              or your device PIN, with nothing extra to remember.
            </template>
            <template v-else-if="forgotPassword">
              Create a new password for your Chatter account. It replaces the one you forgot: you'll
              sign in with it, and it unlocks your keys on new browsers. It never leaves this
              device.
            </template>
            <template v-else-if="hasAccountPassword">
              Enter the password for your Chatter account, the one you sign in with. You made it the
              first time you turned on encryption. It unlocks your keys on new browsers and never
              leaves this device.
            </template>
            <template v-else>
              Create a password for your Chatter account. You'll sign in with it, and it unlocks
              your keys on new browsers. It never leaves this device.
            </template>
          </p>

          <template v-if="!usePassword">
            <button
              type="button"
              :class="['mt-6', button({ block: true })]"
              :disabled="busy"
              data-testid="e2ee-create-passkey"
              @click="choosePasskey"
            >
              <Fingerprint :size="16" />
              {{ busy ? 'Waiting for your passkey…' : 'Create a passkey' }}
            </button>
            <button
              type="button"
              :class="['mt-2', button({ variant: 'ghost', block: true })]"
              data-testid="e2ee-use-password"
              @click="usePassword = true"
            >
              Use a password instead
            </button>
          </template>

          <form v-else class="mt-5 flex flex-col gap-4" @submit.prevent="choosePassword">
            <!-- Lets password managers save it for this account. -->
            <input
              :type="client!.user.email ? 'email' : 'tel'"
              name="username"
              :value="displayPasswordId(client!.user.passwordId)"
              autocomplete="username"
              hidden
            />
            <template v-if="createsPassword">
              <div :class="field.wrapper">
                <label :class="field.label" for="e2ee-new-password">{{
                  forgotPassword ? 'New password' : 'Password'
                }}</label>
                <input
                  id="e2ee-new-password"
                  v-model="newPassword"
                  name="e2eeNewPassword"
                  type="password"
                  autocomplete="new-password"
                  :class="field.input"
                />
              </div>
              <div :class="field.wrapper">
                <label :class="field.label" for="e2ee-new-password-again">Password again</label>
                <input
                  id="e2ee-new-password-again"
                  v-model="newPasswordAgain"
                  name="e2eeNewPasswordAgain"
                  type="password"
                  autocomplete="new-password"
                  :class="field.input"
                />
                <span v-if="newPassword && newPasswordProblem" :class="field.hint">{{
                  newPasswordProblem
                }}</span>
              </div>
            </template>
            <div v-else-if="!signedInWithPassword()" :class="field.wrapper">
              <label :class="field.label" for="e2ee-current-password">Account password</label>
              <input
                id="e2ee-current-password"
                v-model="currentPassword"
                name="e2eeCurrentPassword"
                type="password"
                autocomplete="current-password"
                :class="field.input"
              />
              <button
                type="button"
                :class="['self-start', link]"
                :disabled="busy"
                data-testid="e2ee-forgot-password"
                @click="forgetAccountPassword"
              >
                Forgot your password?
              </button>
            </div>
            <button
              type="submit"
              :class="button({ block: true })"
              :disabled="busy || (createsPassword && !!newPasswordProblem)"
              data-testid="e2ee-choose-password-setup"
            >
              {{ busy ? 'One moment…' : 'Continue' }}
            </button>
            <button
              v-if="passkeysAvailable()"
              type="button"
              :class="button({ variant: 'ghost', size: 'sm' })"
              @click="usePassword = false"
            >
              Use a passkey instead
            </button>
          </form>
        </template>

        <!-- The recovery key, then commit. -->
        <template v-else>
          <p class="mt-2 text-sm text-pretty text-muted">
            This is your recovery key. If you lose your passkey or password, it's the only way back
            into your messages. Nobody, including us, can recover them without it. Store it in a
            password manager or print it.
          </p>
          <div
            class="mt-5 rounded-ui border border-line-2 bg-paper p-4 text-center font-mono text-px-14 leading-7 tracking-wide break-words select-all"
            data-testid="recovery-key"
          >
            {{ setup.recoveryKey }}
          </div>
          <div class="mt-3 flex gap-2.5">
            <button
              type="button"
              :class="button({ variant: 'secondary', size: 'sm' })"
              @click="copyRecovery"
            >
              Copy
            </button>
          </div>
          <button
            type="button"
            :class="['mt-6', button({ block: true })]"
            :disabled="busy"
            data-testid="e2ee-recovery-saved"
            @click="recoverySaved"
          >
            {{ busy ? 'Setting up…' : "I've saved my recovery key" }}
          </button>
        </template>

        <p v-if="failure" class="mt-4 text-px-13 text-danger" role="alert">{{ failure }}</p>
        <button
          v-if="resetting"
          type="button"
          :class="['mt-3', button({ variant: 'ghost', size: 'sm', block: true })]"
          @click="cancelReset"
        >
          Cancel
        </button>
      </template>

      <!-- This iPhone's local data is locked with a PIN. -->
      <template v-else-if="status === 'pin'">
        <div class="mb-4 grid size-10 place-items-center rounded-full bg-paper text-brand">
          <LockKeyhole :size="20" />
        </div>
        <h2 class="text-lg font-semibold">Enter your PIN</h2>
        <form class="mt-6 flex flex-col gap-4" @submit.prevent="unlockPin">
          <input
            v-model="pinInput"
            name="e2eePin"
            type="password"
            inputmode="numeric"
            maxlength="6"
            autocomplete="off"
            aria-label="PIN"
            :class="[field.input, 'text-center text-lg tracking-[0.4em]']"
          />
          <button
            type="submit"
            :class="button({ block: true })"
            :disabled="busy || !isPin(pinInput)"
          >
            {{ busy ? 'Unlocking…' : 'Unlock' }}
          </button>
        </form>
        <p v-if="failure" class="mt-4 text-px-13 text-danger" role="alert">{{ failure }}</p>
        <details class="mt-6 text-px-13 text-muted">
          <summary class="cursor-pointer">Forgot your PIN?</summary>
          <p class="mt-2 text-pretty">
            Turn off the PIN and unlock with your password, passkey, or recovery key instead. Your
            chats load again afterward.
          </p>
          <button
            type="button"
            :class="['mt-3', button({ variant: 'secondary', size: 'sm' })]"
            :disabled="busy"
            data-testid="e2ee-forget-pin"
            @click="forgetPin"
          >
            Unlock another way
          </button>
        </details>
      </template>

      <!-- Existing keys, new browser: unlock. -->
      <template v-else-if="status === 'locked'">
        <div class="mb-4 grid size-10 place-items-center rounded-full bg-paper text-brand">
          <LockKeyhole :size="20" />
        </div>
        <h2 class="text-lg font-semibold">Unlock your messages</h2>
        <p class="mt-2 text-sm text-pretty text-muted">
          Your messages are end-to-end encrypted. Unlock your keys to use this browser.
        </p>
        <p
          v-if="passwordOnlySignsIn && !failure"
          class="mt-2 text-sm text-pretty text-muted"
          data-testid="e2ee-password-only-signs-in"
        >
          Your password signs you in, but it can't unlock them: it wasn't linked to your encryption
          keys when it was set. Use your
          {{ hasPasskey ? 'passkey or recovery key' : 'recovery key' }} instead.
        </p>

        <div v-if="unlockMode === 'choose'" class="mt-6 flex flex-col gap-2">
          <button
            v-if="hasPasskey"
            type="button"
            :class="button({ block: true })"
            :disabled="busy"
            data-testid="e2ee-unlock-passkey"
            @click="unlockPasskey"
          >
            <Fingerprint :size="16" />
            {{ busy ? 'Waiting for your passkey…' : 'Unlock with passkey' }}
          </button>
          <button
            v-if="hasAnyPassword && saved"
            type="button"
            :class="button({ variant: hasPasskey ? 'secondary' : 'primary', block: true })"
            :disabled="busy"
            data-testid="use-saved-password"
            @click="unlockSavedPassword"
          >
            Use saved password
          </button>
          <button
            v-if="hasAnyPassword"
            type="button"
            :class="button({ variant: hasPasskey || saved ? 'secondary' : 'primary', block: true })"
            data-testid="e2ee-choose-password"
            @click="unlockMode = 'password'"
          >
            Use your password
          </button>
          <button
            type="button"
            :class="button({ variant: 'secondary', block: true })"
            data-testid="e2ee-choose-recovery"
            @click="unlockMode = 'recovery'"
          >
            <KeyRound :size="16" /> Use your recovery key
          </button>
        </div>

        <form
          v-else-if="unlockMode === 'recovery'"
          class="mt-6 flex flex-col gap-4"
          @submit.prevent="unlockRecovery"
        >
          <div :class="field.wrapper">
            <label :class="field.label" for="e2ee-recovery">Recovery key</label>
            <textarea
              id="e2ee-recovery"
              v-model="recoveryInput"
              name="e2eeRecoveryKey"
              rows="3"
              autocomplete="off"
              spellcheck="false"
              :class="[field.input, 'h-auto py-2 font-mono']"
            />
          </div>
          <button type="submit" :class="button({ block: true })" :disabled="busy || !recoveryInput">
            {{ busy ? 'Unlocking…' : 'Unlock' }}
          </button>
          <button
            type="button"
            :class="button({ variant: 'ghost', size: 'sm' })"
            @click="unlockMode = 'choose'"
          >
            Back
          </button>
        </form>

        <form v-else class="mt-6 flex flex-col gap-4" @submit.prevent="unlockPassword">
          <div :class="field.wrapper">
            <label :class="field.label" for="e2ee-unlock-password">Password</label>
            <input
              id="e2ee-unlock-password"
              v-model="passwordInput"
              name="e2eeUnlockPassword"
              type="password"
              autocomplete="current-password"
              :class="field.input"
            />
          </div>
          <SavePassword v-if="offered && !saved" v-model="wanted" />
          <button type="submit" :class="button({ block: true })" :disabled="busy || !passwordInput">
            {{ busy ? 'Unlocking…' : 'Unlock' }}
          </button>
          <button
            type="button"
            :class="button({ variant: 'ghost', size: 'sm' })"
            @click="unlockMode = 'choose'"
          >
            Back
          </button>
        </form>

        <p v-if="failure" class="mt-4 text-px-13 text-danger" role="alert">{{ failure }}</p>

        <details class="mt-6 text-px-13 text-muted">
          <summary class="cursor-pointer">Lost all of them?</summary>
          <p class="mt-2 text-pretty">
            You can start over with new keys. Messages encrypted with your old keys can't be read
            again, and the people you chat with will see that your safety number changed.
            <template v-if="resetReplacesPassword()">
              You'll also make a new password for your Chatter account.
            </template>
          </p>
          <button
            type="button"
            :class="['mt-3', button({ variant: 'secondary', size: 'sm' })]"
            :disabled="busy"
            data-testid="e2ee-reset"
            @click="startReset"
          >
            Reset encryption
          </button>
        </details>
      </template>

      <!-- Just unlocked with a recovery key or password: offer a passkey. -->
      <template v-if="status === 'ready' && offerPasskey">
        <h2 class="text-lg font-semibold">Unlocked</h2>
        <p class="mt-2 text-sm text-pretty text-muted">
          Add a passkey so next time you can unlock with Face ID, Touch ID, or your device PIN.
        </p>
        <button
          type="button"
          :class="['mt-6', button({ block: true })]"
          :disabled="busy"
          data-testid="e2ee-add-passkey"
          @click="addPasskey"
        >
          <Fingerprint :size="16" /> Add a passkey
        </button>
        <button
          type="button"
          :class="['mt-2', button({ variant: 'ghost', block: true })]"
          data-testid="e2ee-skip-passkey"
          @click="skipPasskey"
        >
          Not now
        </button>
        <p v-if="failure" class="mt-4 text-px-13 text-danger" role="alert">{{ failure }}</p>
      </template>
    </div>
  </div>
</template>

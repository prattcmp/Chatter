<script setup lang="ts">
/**
 * Settings → Security → New recovery key. Proving it's you (passkey,
 * password or the current recovery key) unlocks the master key in this
 * browser, which is then wrapped with a fresh recovery key. Nothing is
 * saved until the new key has been shown and saved; then the old one stops
 * working. Messages aren't re-encrypted, and the server never sees the key.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { router, usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { toast } from 'vue-sonner'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import { useE2ee } from '~/composables/use_e2ee'
import { ApiError } from '~/lib/e2ee/api'
import type { RecoveryProof } from '~/lib/e2ee/client'
import { pendingUnlock } from '~/lib/password'
import { button, field, link } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })

type User = { id: number; email: string | null; passwordId: string; fullName: string | null }
const page = usePage<{ user?: User }>()
const { client, open } = useE2ee()

type Step = 'loading' | 'unavailable' | 'prove' | 'show' | 'done'
const step = ref<Step>('loading')
const busy = ref(false)
const failure = ref<string | null>(null)
const password = ref('')
const currentKey = ref('')
const useCurrentKey = ref(false)
const prepared = ref<{ recoveryKey: string; commit: () => Promise<void> } | null>(null)

const proofs = computed(
  () => client.value?.recoveryProofs() ?? { passkey: false, password: false, recovery: false }
)

onMounted(async () => {
  const user = page.props.user
  if (!user) return
  try {
    const c = await open(user)
    if (c.status === 'new') {
      step.value = 'unavailable'
      return
    }
  } catch {
    step.value = 'unavailable'
    return
  }
  step.value = 'prove'
  // Signed in (or confirmed) with the password a moment ago: no need to ask again.
  const unlock = pendingUnlock(user.passwordId)
  if (unlock) await prove({ kind: 'password', unlock }, { quiet: true })
  if (step.value === 'prove' && !proofs.value.passkey && !proofs.value.password)
    useCurrentKey.value = true
})

async function prove(proof: RecoveryProof, options: { quiet?: boolean } = {}) {
  if (!client.value || busy.value) return
  busy.value = true
  failure.value = null
  try {
    prepared.value = await client.value.prepareNewRecoveryKey(proof)
    step.value = 'show'
  } catch (error) {
    if (!options.quiet) failure.value = (error as Error).message || "That didn't work. Try again."
  } finally {
    busy.value = false
  }
}

function copyKey() {
  navigator.clipboard
    ?.writeText(prepared.value!.recoveryKey)
    .then(() => toast.success('Recovery key copied'))
}

async function save() {
  if (!prepared.value || busy.value) return
  busy.value = true
  failure.value = null
  try {
    await prepared.value.commit()
    prepared.value = null
    step.value = 'done'
  } catch (error) {
    if (error instanceof ApiError && error.status === 403 && error.body?.confirmUrl) {
      // The confirmation expired while the key was on screen: nothing was saved.
      router.visit(error.body.confirmUrl)
      return
    }
    failure.value = (error as Error).message || "Couldn't save the new key. Try again."
  } finally {
    busy.value = false
  }
}

// Don't leave the unsaved key around once the page is gone.
onBeforeUnmount(() => {
  prepared.value = null
})
</script>

<template>
  <Section
    title="New recovery key"
    description="Your recovery key unlocks your messages if you lose your passkey and password. Make a new one if the old key was lost or seen by someone else. The old key stops working once the new one is saved."
  >
    <p v-if="step === 'loading'" class="text-sm text-muted">One moment…</p>

    <div v-else-if="step === 'unavailable'" class="flex max-w-md flex-col gap-4">
      <p class="text-sm text-pretty text-muted">
        Encryption isn't set up for your account yet. Open your chats to set it up; you'll get a
        recovery key then.
      </p>
      <div>
        <Link route="chats" :class="button({ variant: 'secondary' })">Go to chats</Link>
      </div>
    </div>

    <!-- Prove it's you, with something you still have. -->
    <div v-else-if="step === 'prove'" class="flex max-w-sm flex-col gap-4">
      <template v-if="!useCurrentKey">
        <div v-if="proofs.passkey">
          <button
            type="button"
            :class="button()"
            :disabled="busy"
            data-testid="recovery-use-passkey"
            @click="prove({ kind: 'passkey' })"
          >
            {{ busy ? 'One moment…' : 'Continue with your passkey' }}
          </button>
        </div>

        <form
          v-if="proofs.password"
          class="flex flex-col gap-4"
          @submit.prevent="prove({ kind: 'password', password })"
        >
          <div :class="field.wrapper">
            <label :class="field.label" for="recoveryPassword">
              {{ proofs.passkey ? 'Or enter your password' : 'Your password' }}
            </label>
            <input
              id="recoveryPassword"
              v-model="password"
              name="password"
              type="password"
              autocomplete="current-password"
              :class="field.input"
            />
          </div>
          <div>
            <button
              type="submit"
              :class="button({ variant: proofs.passkey ? 'secondary' : 'primary' })"
              :disabled="busy || !password"
            >
              {{ busy ? 'One moment…' : 'Continue' }}
            </button>
          </div>
        </form>

        <button
          v-if="proofs.recovery"
          type="button"
          :class="[link, 'self-start text-sm']"
          @click="((useCurrentKey = true), (failure = null))"
        >
          Use your current recovery key instead
        </button>
      </template>

      <form
        v-else
        class="flex flex-col gap-4"
        @submit.prevent="prove({ kind: 'recovery', key: currentKey })"
      >
        <div :class="field.wrapper">
          <label :class="field.label" for="currentRecoveryKey">Current recovery key</label>
          <textarea
            id="currentRecoveryKey"
            v-model="currentKey"
            name="currentRecoveryKey"
            rows="3"
            autocomplete="off"
            spellcheck="false"
            :class="[field.input, 'h-auto py-2 font-mono']"
          />
        </div>
        <div class="flex items-center gap-4">
          <button type="submit" :class="button()" :disabled="busy || !currentKey.trim()">
            {{ busy ? 'One moment…' : 'Continue' }}
          </button>
          <button
            v-if="proofs.passkey || proofs.password"
            type="button"
            :class="[link, 'text-sm']"
            @click="((useCurrentKey = false), (failure = null))"
          >
            Use your {{ proofs.passkey ? 'passkey' : 'password' }} instead
          </button>
        </div>
      </form>
    </div>

    <!-- The new key: shown once, saved only after confirming. -->
    <div v-else-if="step === 'show' && prepared" class="flex max-w-md flex-col gap-4">
      <p class="text-sm text-pretty text-muted">
        This is your new recovery key. Store it in a password manager or print it. Nobody, including
        us, can recover your messages without it.
      </p>
      <div
        class="rounded-ui border border-line-2 bg-paper p-4 text-center font-mono text-[14px] leading-7 tracking-wide break-words select-all"
        data-testid="new-recovery-key"
      >
        {{ prepared.recoveryKey }}
      </div>
      <div class="flex flex-wrap gap-2.5">
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          @click="copyKey"
        >
          Copy
        </button>
      </div>
      <div class="flex flex-wrap items-center gap-4">
        <button
          type="button"
          :class="button()"
          :disabled="busy"
          data-testid="recovery-key-saved"
          @click="save"
        >
          {{ busy ? 'Saving…' : "I've saved it, replace my old key" }}
        </button>
        <Link route="security.show" :class="[link, 'text-sm']">Cancel</Link>
      </div>
    </div>

    <div v-else-if="step === 'done'" class="flex max-w-md flex-col gap-4">
      <p class="text-sm text-pretty text-ink" role="status" data-testid="recovery-key-replaced">
        Your new recovery key is active. The old one no longer works.
      </p>
      <div>
        <Link route="security.show" :class="button({ variant: 'secondary' })">
          Back to security
        </Link>
      </div>
    </div>

    <p v-if="failure" :class="field.error" role="alert">{{ failure }}</p>
  </Section>
</template>

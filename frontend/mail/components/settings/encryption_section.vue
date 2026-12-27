<script setup lang="ts">
/**
 * What the Chatter server can and can't tell about this person's mail, and
 * turning on encryption for mail stored there from before. Only say here what
 * the code does.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { LockKeyhole } from '@lucide/vue'
import EncryptFirst from '~/mail/components/settings/encrypt_first.vue'
import MailGate from '~/mail/components/mail_gate.vue'
import { appState } from '~/mail/lib/app_state'
import { encryption, mailLock } from '~/mail/lib/encryption_state'
import { refresh } from '~/mail/lib/mailbox_store'
import { modeOf } from '~/mail/lib/mailbox_modes'
import { refreshEncryption } from '~/mail/lib/sealed'
import { serverMail } from '~/mail/lib/sources'
import { button } from '~/styles'

const turningOn = ref(false)
const mailboxes = computed(() => (appState.mail?.accounts ?? []).filter(({ local }) => !local))
const alwaysOn = computed(() => mailboxes.value.some((one) => modeOf(one) === 'always-on'))
const priv = computed(() => mailboxes.value.some((one) => modeOf(one) === 'private'))
const proton = computed(() => mailboxes.value.some((one) => one.provider === 'proton'))
/** The server keeps mail of theirs, or did: only Private mailboxes leave nothing there to encrypt. */
const stored = computed(() => alwaysOn.value || Boolean(encryption.keyId && serverMail.keeps))

function turnedOn() {
  turningOn.value = false
  void refresh()
}

/* While older mail is being encrypted, how much is left. */
const COUNT_EVERY_MS = 3000
let timer: ReturnType<typeof setInterval> | undefined
watch(
  () => encryption.left > 0,
  (counting) => {
    clearInterval(timer)
    if (counting) {
      timer = setInterval(() => void refreshEncryption().catch(() => undefined), COUNT_EVERY_MS)
    }
  },
  { immediate: true }
)
onBeforeUnmount(() => clearInterval(timer))
</script>

<template>
  <section
    v-if="encryption.available && (stored || priv)"
    class="rounded-card border border-line bg-card p-6"
    data-testid="encryption-section"
  >
    <h2 class="flex items-center gap-2 font-semibold">
      <LockKeyhole :size="16" aria-hidden="true" />
      <template v-if="!stored">Only your devices can read your mail</template>
      <template v-else>
        {{ encryption.keyId ? 'Your stored mail is encrypted' : 'Encrypt your stored mail' }}
      </template>
    </h2>
    <template v-if="priv">
      <h3 v-if="stored" class="mt-3 text-px-13.5 font-medium">Private mailboxes</h3>
      <p class="mt-1 text-px-13.5 text-muted">
        Your devices share this mail as sealed pieces with random names, kept on the Chatter server.
      </p>
      <ul class="mt-3 flex list-disc flex-col gap-1 pl-5 text-px-13 text-muted">
        <li>
          The server can tell how many pieces there are, roughly how big they are, and when they
          come and go. It can't tell what they are, or who wrote, when, or about what.
        </li>
        <li>
          Nothing stored with them says they're yours, but they come from the same internet address
          as the rest of your Chatter.
        </li>
        <li>
          When you schedule mail, the server is told a random ID and the time, to wake your phone.
        </li>
        <li>
          When a message shows pictures from the web, the server fetches them for you, so it sees
          their addresses.
        </li>
        <li>
          Lose your passkey, password and recovery key, and nobody can open them any more. You'd add
          the mailboxes again, and lose drafts, labels and anything else that's only in Chatter.
        </li>
      </ul>
    </template>
    <template v-if="stored">
      <h3 v-if="priv" class="mt-4 text-px-13.5 font-medium">Always on mailboxes</h3>
      <p class="mt-1 text-px-13.5 text-muted">
        <template v-if="encryption.keyId">
          Only your devices can open the mail kept on the Chatter server.
        </template>
        <template v-else>
          The mail kept on the Chatter server can be read there today. Encrypted, only your devices
          can open it.
        </template>
      </p>
      <ul class="mt-3 flex list-disc flex-col gap-1 pl-5 text-px-13 text-muted">
        <li>
          The server can always see dates, sizes, folders, labels, flags and what's been read, your
          mailboxes' addresses, and your rules, templates and signatures.
        </li>
        <li v-if="alwaysOn">
          It also keeps the mailbox's sign-in and sees each message as it arrives and as you write
          or send one. A message you schedule can be read there until it's sent.
        </li>
        <li v-if="proton">
          Proton Mail Bridge keeps its own copy of your Proton mailbox there, which the server can
          open.
        </li>
        <li v-if="!priv">
          When a message shows pictures from the web, the server fetches them for you, so it sees
          their addresses.
        </li>
        <li>
          Search and address suggestions come from a copy on each device, and the local AI can only
          be asked about new mail.
        </li>
        <li>
          Lose your passkey, password and recovery key, and Chatter has to fetch this mail again.
          Drafts and labels would be lost.
        </li>
      </ul>
    </template>

    <p
      v-if="encryption.keyId && encryption.left"
      class="mt-4 text-px-13.5 font-medium"
      data-testid="encryption-progress"
    >
      Encrypting older mail: {{ encryption.left.toLocaleString() }} to go.
    </p>
    <MailGate v-if="mailLock === 'changed'" class="mt-4" />
    <template v-if="stored && !encryption.keyId">
      <p class="mt-4 text-px-13.5">
        Update Chatter on your phone and computer first: older versions can't open encrypted mail.
        This can't be turned off again.
      </p>
      <EncryptFirst v-if="turningOn" class="mt-4" @done="turnedOn" @cancel="turningOn = false" />
      <button
        v-else
        type="button"
        :class="['mt-4', button({ size: 'sm' })]"
        data-testid="encrypt-mail"
        @click="turningOn = true"
      >
        Encrypt my stored mail
      </button>
    </template>
  </section>
</template>

<script setup lang="ts">
/**
 * Settings → Mail accounts: the addresses you send as and the mailboxes
 * kept in sync (IMAP both ways), each with its own signature. One is the
 * default From.
 */
import { onMounted, reactive, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Plus, RefreshCw, Trash2 } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import { ApiError } from '~/mail/lib/http'
import { accounts, type MailAccount, type MailAccountForm } from '~/mail/lib/mail'
import { appState, refreshAppState } from '~/mail/lib/app_state'
import { button, field } from '~/styles'

const list = ref<MailAccount[]>([])
const loaded = ref(false)
/** The account being edited: its id, 'new', or null when the form is closed. */
const editing = ref<number | 'new' | null>(null)
const busy = ref('')
const errors = ref<Record<string, string>>({})

const blank = (): MailAccountForm & { imapPassword: string; smtpPassword: string } => ({
  emailAddress: '',
  displayName: '',
  signature: '',
  isDefault: false,
  imapHost: '',
  imapPort: null,
  imapSecure: true,
  imapUsername: '',
  imapPassword: '',
  smtpHost: '',
  smtpPort: null,
  smtpSecure: false,
  smtpUsername: '',
  smtpPassword: '',
})
const form = reactive(blank())
const saved = reactive({ imap: false, smtp: false })

async function load() {
  try {
    list.value = await accounts.list()
    loaded.value = true
  } catch (error) {
    toast.error((error as Error).message)
  }
}
onMounted(load)

function edit(account: MailAccount | null) {
  errors.value = {}
  Object.assign(form, blank())
  saved.imap = saved.smtp = false
  if (account) {
    Object.assign(form, {
      ...account,
      displayName: account.displayName ?? '',
      signature: account.signature ?? '',
      imapHost: account.imapHost ?? '',
      imapUsername: account.imapUsername ?? '',
      smtpHost: account.smtpHost ?? '',
      smtpUsername: account.smtpUsername ?? '',
      imapPassword: '',
      smtpPassword: '',
    })
    saved.imap = account.hasImapPassword
    saved.smtp = account.hasSmtpPassword
    editing.value = account.id
  } else {
    form.isDefault = list.value.length === 0
    editing.value = 'new'
  }
}

const port = (value: unknown) => (value === '' || value === null ? null : Number(value))
const orNull = (value: string | null) => (value && value.trim() ? value.trim() : null)

async function save() {
  busy.value = 'save'
  errors.value = {}
  const payload: MailAccountForm = {
    emailAddress: form.emailAddress.trim(),
    displayName: orNull(form.displayName),
    signature: orNull(form.signature),
    isDefault: form.isDefault,
    imapHost: orNull(form.imapHost),
    imapPort: port(form.imapPort),
    imapSecure: form.imapSecure,
    imapUsername: orNull(form.imapUsername),
    imapPassword: form.imapPassword || null,
    smtpHost: orNull(form.smtpHost),
    smtpPort: port(form.smtpPort),
    smtpSecure: form.smtpSecure,
    smtpUsername: orNull(form.smtpUsername),
    smtpPassword: form.smtpPassword || null,
  }
  try {
    const account =
      editing.value === 'new'
        ? await accounts.create(payload)
        : await accounts.update(editing.value as number, payload)
    editing.value = null
    await Promise.all([load(), refreshAppState()])
    toast.success('Saved.')
    if (account.canFetch) void sync(account)
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) errors.value = error.fields
    else toast.error((error as Error).message)
  } finally {
    busy.value = ''
  }
}

async function sync(account: MailAccount) {
  busy.value = `sync-${account.id}`
  try {
    const result = await accounts.sync(account.id)
    toast.success(
      result.fetched
        ? `${result.fetched} new message${result.fetched === 1 ? '' : 's'} in ${account.label}.`
        : `${account.label} is up to date.`
    )
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    busy.value = ''
    await load()
  }
}

async function remove(account: MailAccount) {
  if (
    !window.confirm(
      `Remove ${account.label}? Its messages stay here, but stop syncing with the server.`
    )
  )
    return
  try {
    await accounts.remove(account.id)
    editing.value = null
    await Promise.all([load(), refreshAppState()])
  } catch (error) {
    toast.error((error as Error).message)
  }
}

const lastSync = (account: MailAccount) =>
  account.lastSyncedAt ? new Date(account.lastSyncedAt).toLocaleString() : 'never'

const section = 'rounded-card border border-line bg-card p-6'
const check = 'size-4 accent-[var(--btn)]'
</script>

<template>
  <section :class="section" data-testid="accounts-section">
    <div class="flex items-start justify-between gap-3">
      <div>
        <h2 class="font-semibold">Mail accounts</h2>
        <p class="mt-1 text-px-13.5 text-muted">
          Your own addresses, kept in sync with their mail servers: reading, starring, moving and
          deleting here happens there too. Your mail and sign-in for it are kept on this Chatter
          server. Mail isn't end-to-end encrypted like your chats, so the server can read it.
        </p>
      </div>
      <button
        v-if="editing === null"
        type="button"
        :class="button({ variant: 'secondary', size: 'sm' })"
        data-testid="add-account"
        @click="edit(null)"
      >
        <Plus :size="15" /> Add
      </button>
    </div>

    <p v-if="!loaded" class="mt-4 text-sm text-muted">Loading…</p>
    <ul v-else-if="editing === null" class="mt-4 flex flex-col divide-y divide-line">
      <li v-if="!list.length" class="py-2 text-px-13.5 text-muted">
        None yet. Add one to read and send its mail here.
      </li>
      <li v-for="account in list" :key="account.id" class="flex items-center gap-3 py-3">
        <button
          type="button"
          class="min-w-0 flex-1 cursor-pointer text-left"
          @click="edit(account)"
        >
          <span class="block truncate text-sm font-medium">
            {{ account.label }}
            <span v-if="account.isDefault" class="ml-1 text-px-12 font-normal text-muted"
              >default</span
            >
          </span>
          <span class="block truncate text-px-12.5 text-muted">
            <template v-if="account.canFetch">Synced {{ lastSync(account) }}</template>
            <template v-else>Sending only</template>
            <span v-if="account.lastSyncError" class="text-danger">
              · {{ account.lastSyncError }}</span
            >
          </span>
        </button>
        <button
          v-if="account.canFetch"
          type="button"
          :class="button({ variant: 'ghost', size: 'sm' })"
          :disabled="busy === `sync-${account.id}`"
          :aria-label="`Sync ${account.label}`"
          @click="sync(account)"
        >
          <RefreshCw :size="15" :class="busy === `sync-${account.id}` && 'animate-spin'" />
        </button>
      </li>
    </ul>

    <form v-else class="mt-5 flex flex-col gap-4" @submit.prevent="save">
      <TextField
        v-model="form.emailAddress"
        label="Email address"
        name="emailAddress"
        type="email"
        required
        :error="errors.emailAddress"
      />
      <TextField
        v-model="form.displayName"
        label="Name on sent mail"
        name="displayName"
        :hint="`Leave empty to use ${appState.user?.fullName || 'your name'}.`"
      />
      <div :class="field.wrapper">
        <label for="signature" :class="field.label">Signature</label>
        <textarea
          id="signature"
          v-model="form.signature"
          rows="3"
          :class="[field.input, 'h-auto py-2']"
        />
      </div>
      <label class="flex items-center gap-2 text-px-13.5">
        <input v-model="form.isDefault" type="checkbox" :class="check" /> Send new mail from this
        account
      </label>

      <h3 class="mt-2 text-px-13 font-semibold text-ink-2">Incoming (IMAP)</h3>
      <div class="grid grid-cols-[1fr_110px] gap-3">
        <TextField
          v-model="form.imapHost"
          label="Server"
          name="imapHost"
          placeholder="imap.example.com"
          :error="errors.imapHost"
        />
        <TextField
          v-model="form.imapPort"
          label="Port"
          name="imapPort"
          type="number"
          :placeholder="form.imapSecure ? '993' : '143'"
          :error="errors.imapPort"
        />
        <TextField
          v-model="form.imapUsername"
          label="User name"
          name="imapUsername"
          autocomplete="off"
          placeholder="The email address"
        />
        <div />
        <TextField
          v-model="form.imapPassword"
          label="Password"
          name="imapPassword"
          type="password"
          autocomplete="new-password"
          :placeholder="saved.imap ? 'Saved (leave empty to keep)' : ''"
        />
      </div>
      <label class="flex items-center gap-2 text-px-13.5">
        <input v-model="form.imapSecure" type="checkbox" :class="check" /> Use TLS
      </label>

      <h3 class="mt-2 text-px-13 font-semibold text-ink-2">Outgoing (SMTP)</h3>
      <div class="grid grid-cols-[1fr_110px] gap-3">
        <TextField
          v-model="form.smtpHost"
          label="Server"
          name="smtpHost"
          placeholder="smtp.example.com"
          :error="errors.smtpHost"
        />
        <TextField
          v-model="form.smtpPort"
          label="Port"
          name="smtpPort"
          type="number"
          :placeholder="form.smtpSecure ? '465' : '587'"
          :error="errors.smtpPort"
        />
        <TextField
          v-model="form.smtpUsername"
          label="User name"
          name="smtpUsername"
          autocomplete="off"
          placeholder="The email address"
        />
        <div />
        <TextField
          v-model="form.smtpPassword"
          label="Password"
          name="smtpPassword"
          type="password"
          autocomplete="new-password"
          :placeholder="saved.smtp ? 'Saved (leave empty to keep)' : ''"
        />
      </div>
      <label class="flex items-center gap-2 text-px-13.5">
        <input v-model="form.smtpSecure" type="checkbox" :class="check" /> Use TLS from the start
        (port 465)
      </label>
      <p :class="field.hint">
        Many providers (Gmail, iCloud, Outlook) need an app password here, not your usual one.
      </p>

      <div class="mt-2 flex flex-wrap items-center gap-3">
        <button type="submit" :class="button({ size: 'sm' })" :disabled="busy === 'save'">
          Save
        </button>
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          @click="editing = null"
        >
          Cancel
        </button>
        <button
          v-if="editing !== 'new'"
          type="button"
          :class="['ml-auto text-danger', button({ variant: 'ghost', size: 'sm' })]"
          @click="remove(list.find((a) => a.id === editing)!)"
        >
          <Trash2 :size="15" /> Remove
        </button>
      </div>
    </form>
  </section>
</template>

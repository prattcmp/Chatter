<script setup lang="ts">
/**
 * Settings → Mail accounts: every mailbox, wherever it syncs. Most sync
 * through the Chatter server (IMAP both ways), each with its own signature;
 * one is the default From. In the desktop app, Proton mailboxes can instead
 * stay on this computer (desktop/src/proton.ts), served to its mail apps;
 * the server never hears of those.
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Monitor, Plus, RefreshCw, Trash2 } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import ProviderIcon from '~/mail/components/provider_icon.vue'
import ConnectAccount from '~/mail/components/settings/connect_account.vue'
import { desktop } from '~/lib/desktop'
import { ApiError } from '~/mail/lib/http'
import {
  PROVIDER_LABELS,
  accounts,
  type MailAccount,
  type MailAccountForm,
  type MailAppSettings,
} from '~/mail/lib/mail'
import { appState, refreshAppState } from '~/mail/lib/app_state'
import { clientKind, openConnectPage } from '~/lib/native'
import { button, field } from '~/styles'

const list = ref<MailAccount[]>([])
const loaded = ref(false)
/**
 * The account being edited: its id, 'new' (set up by hand), 'connect'
 * (choosing a provider), or null when nothing is open.
 */
const editing = ref<number | 'new' | 'connect' | null>(null)
const current = computed(() =>
  typeof editing.value === 'number' ? list.value.find((a) => a.id === editing.value) : undefined
)
/** Gmail, Microsoft 365 and Proton decide their servers and sign-in; only names and signatures change. */
const managed = computed(() => Boolean(current.value && current.value.provider !== 'imap'))
const offersProviders = computed(() => {
  const providers = appState.mail?.providers
  return Boolean(providers && (providers.google || providers.microsoft || providers.proton))
})
const mailApps = ref<MailAppSettings | null>(null)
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

/* -------------------------- Mailboxes on this computer -------------------------- */

type LocalStatus = Exclude<
  Awaited<ReturnType<DesktopProtonBridge['status']>>,
  null | { error: string }
>
type LocalAccount = LocalStatus['accounts'][number]

const localBridge = desktop?.proton ?? null
const local = ref<LocalStatus | null>(null)
const localProblem = ref('')
/** The mailbox on this computer whose mail-app settings are showing. */
const localShown = ref<string | null>(null)

async function loadLocal() {
  if (!localBridge) return
  try {
    const result = await localBridge.status()
    if (result && 'error' in result) localProblem.value = result.error
    else {
      localProblem.value = ''
      local.value = result
    }
  } catch (error) {
    localProblem.value = (error as Error).message
  }
}

async function removeLocal(account: LocalAccount) {
  if (
    !window.confirm(
      `Remove ${account.email} from this computer? Mail apps using it stop getting its mail.`
    )
  )
    return
  await localBridge!.remove(account.id)
  await loadLocal()
}

async function load() {
  try {
    const [server] = await Promise.all([accounts.list(), loadLocal()])
    list.value = server
    loaded.value = true
  } catch (error) {
    toast.error((error as Error).message)
  }
}
onMounted(() => {
  void load()
  // Back from connecting Gmail or Microsoft 365 on the web.
  const connected = new URL(location.href).searchParams.get('connected')
  if (connected === 'google' || connected === 'microsoft') {
    toast.success(`${PROVIDER_LABELS[connected]} is connected.`)
    history.replaceState(history.state, '', location.pathname)
    void refreshAppState()
  }
})

function add() {
  if (offersProviders.value || localBridge) editing.value = 'connect'
  else edit(null)
}

async function added(account: MailAccount | null) {
  editing.value = null
  await Promise.all([load(), refreshAppState()])
  if (account) {
    toast.success(`${account.label} is added. Its mail is syncing now.`)
    if (account.canFetch) void sync(account)
  }
}

async function addedHere() {
  editing.value = null
  await load()
  toast.success('Added on this computer. Its mail is syncing; add it to your mail app below.')
}

async function reconnect(account: MailAccount) {
  if (account.provider !== 'google' && account.provider !== 'microsoft') return
  try {
    await openConnectPage(await accounts.oauthStart(account.provider, clientKind()))
    if (clientKind() === 'ios') await load()
  } catch (error) {
    toast.error((error as Error).message)
  }
}

async function showMailApps(account: MailAccount) {
  try {
    mailApps.value = await accounts.mailApps(account.id)
  } catch (error) {
    toast.error((error as Error).message)
  }
}

function edit(account: MailAccount | null) {
  mailApps.value = null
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
          deleting here happens there too. Mailboxes synced through the Chatter server keep their
          mail and sign-in there. Mail isn't end-to-end encrypted like your chats, so the server can
          read it.
          <template v-if="localBridge">
            A mailbox you keep on this computer never goes through the server.</template
          >
        </p>
      </div>
      <button
        v-if="editing === null"
        type="button"
        :class="button({ variant: 'secondary', size: 'sm' })"
        data-testid="add-account"
        @click="add"
      >
        <Plus :size="15" /> Add
      </button>
    </div>

    <p v-if="!loaded" class="mt-4 text-sm text-muted">Loading…</p>
    <ul v-else-if="editing === null" class="mt-4 flex flex-col divide-y divide-line">
      <li v-if="!list.length && !local?.accounts.length" class="py-2 text-px-13.5 text-muted">
        None yet. Add one to read and send its mail here.
      </li>
      <li
        v-for="account in list"
        :key="account.id"
        class="flex items-center gap-3 py-3"
        data-testid="account-row"
      >
        <ProviderIcon :provider="account.provider" />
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
            <template v-if="account.provider !== 'imap'"
              >{{ PROVIDER_LABELS[account.provider] }} ·
            </template>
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

      <li
        v-for="account in local?.accounts ?? []"
        :key="`local-${account.id}`"
        class="py-3"
        data-testid="local-account-row"
      >
        <div class="flex items-center gap-3">
          <ProviderIcon provider="proton" />
          <button
            type="button"
            class="min-w-0 flex-1 cursor-pointer text-left"
            @click="localShown = localShown === account.id ? null : account.id"
          >
            <span class="block truncate text-sm font-medium">{{ account.email }}</span>
            <span class="flex items-center gap-1 truncate text-px-12.5 text-muted">
              <Monitor :size="12" class="shrink-0" /> On this computer ·
              <template v-if="account.connected">{{ account.messages }} messages synced</template>
              <template v-else>Connecting…</template>
              <span v-if="account.error" class="text-danger"> · {{ account.error }}</span>
            </span>
          </button>
          <button
            type="button"
            :class="['text-danger', button({ variant: 'ghost', size: 'sm' })]"
            :aria-label="`Remove ${account.email}`"
            @click="removeLocal(account)"
          >
            <Trash2 :size="15" />
          </button>
        </div>
        <div v-if="localShown === account.id" class="mt-3 rounded-lg bg-paper px-4 py-3 text-px-13">
          <p class="text-muted">
            Proton Mail, through the bridge in this app. Add it to this computer's mail apps (Apple
            Mail, Thunderbird, Outlook) with:
          </p>
          <dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt class="text-muted">IMAP</dt>
            <dd>{{ local!.imap.host }} port {{ local!.imap.port }}, {{ local!.imap.security }}</dd>
            <dt class="text-muted">SMTP</dt>
            <dd>{{ local!.smtp.host }} port {{ local!.smtp.port }}, {{ local!.smtp.security }}</dd>
            <dt class="text-muted">User name</dt>
            <dd>{{ account.email }}</dd>
            <dt class="text-muted">Password</dt>
            <dd class="font-mono break-all">{{ account.password }}</dd>
          </dl>
        </div>
      </li>
    </ul>

    <ConnectAccount
      v-else-if="editing === 'connect'"
      @manual="edit(null)"
      @added="added"
      @added-here="addedHere"
      @cancel="editing = null"
    />

    <form v-else class="mt-5 flex flex-col gap-4" @submit.prevent="save">
      <div
        v-if="managed && current"
        class="rounded-lg bg-paper px-4 py-3 text-px-13.5"
        data-testid="managed-account"
      >
        <p class="font-medium">{{ current.emailAddress }}</p>
        <p class="mt-1 text-muted">
          <template v-if="current.provider === 'proton'">
            Proton Mail, through the bridge on the Chatter server.
            <template v-if="current.protonAddresses && current.protonAddresses.length > 1">
              It can also send as
              {{ current.protonAddresses.filter((a) => a !== current!.emailAddress).join(', ') }}.
            </template>
          </template>
          <template v-else>
            Signed in with {{ current.provider === 'google' ? 'Google' : 'Microsoft' }}; no password
            is kept here.
          </template>
        </p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button
            v-if="current.provider === 'google' || current.provider === 'microsoft'"
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            @click="reconnect(current)"
          >
            Sign in again
          </button>
          <button
            v-if="current.provider === 'proton' && appState.mail?.providers?.protonMailApps"
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            data-testid="show-mail-apps"
            @click="showMailApps(current)"
          >
            Use in other mail apps
          </button>
        </div>
        <dl v-if="mailApps" class="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-px-13">
          <dt class="text-muted">IMAP</dt>
          <dd>{{ mailApps.imap.host }}:{{ mailApps.imap.port }} ({{ mailApps.imap.security }})</dd>
          <dt class="text-muted">SMTP</dt>
          <dd>{{ mailApps.smtp.host }}:{{ mailApps.smtp.port }} ({{ mailApps.smtp.security }})</dd>
          <dt class="text-muted">User name</dt>
          <dd>{{ mailApps.username }}</dd>
          <dt class="text-muted">Password</dt>
          <dd class="font-mono break-all">{{ mailApps.password }}</dd>
        </dl>
      </div>
      <TextField
        v-if="!managed"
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

      <template v-if="!managed">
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
          Many providers (iCloud, Yahoo) need an app password here, not your usual one.
          <template v-if="offersProviders"
            >Gmail, Microsoft 365 and Proton have their own way in: go back and choose
            one.</template
          >
        </p>
      </template>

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

    <p v-if="localProblem && editing === null" class="mt-2 text-px-13 text-danger">
      Mailboxes on this computer: {{ localProblem }}
    </p>
  </section>
</template>

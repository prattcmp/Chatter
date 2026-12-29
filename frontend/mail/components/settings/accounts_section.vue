<script setup lang="ts">
/**
 * Settings → Mail accounts: every mailbox, wherever it syncs (IMAP both
 * ways), each with its own signature; one is the default From. Most sync
 * through the Chatter server. In the desktop app a mailbox can instead be
 * kept on this computer, by the app's mail engine (lib/local_engine.ts):
 * the server never hears of those. A Private one is fetched and sent from by
 * this person's own devices (lib/device_mail.ts), and kept in their vault.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import { Monitor, Plus, RefreshCw, Settings, Trash2 } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import ProviderIcon from '~/mail/components/provider_icon.vue'
import ConnectAccount from '~/mail/components/settings/connect_account.vue'
import ProtonSignIn from '~/mail/components/settings/proton_sign_in.vue'
import SwitchMode from '~/mail/components/settings/switch_mode.vue'
import YahooSignIn from '~/mail/components/settings/yahoo_sign_in.vue'
import GmailSignIn from '~/mail/components/settings/gmail_sign_in.vue'
import KeepCountField from '~/mail/components/settings/keep_count_field.vue'
import { ApiError } from '~/mail/lib/http'
import {
  PROVIDER_LABELS,
  accounts,
  isOAuthProvider,
  type AccountHome,
  type MailAccount,
  type MailAccountForm,
  type MailAppSettings,
} from '~/mail/lib/mail'
import { encryption } from '~/mail/lib/encryption_state'
import { canSignInHere, disconnectHere, fetchesMail } from '~/mail/lib/device_mail'
import { MODES, modeName, modeOf } from '~/mail/lib/mailbox_modes'
import { device } from '~/mail/lib/platform'
import type { MailboxAccess } from '@shared/mail/device/jobs'
import { localMail, recheckEngine } from '~/mail/lib/sources'
import { appState, refreshAppState } from '~/mail/lib/app_state'
import { refresh } from '~/mail/lib/mailbox_store'
import { announceChange } from '~/mail/lib/windows'
import { clientKind } from '~/lib/native'
import { button, field } from '~/styles'

const list = ref<MailAccount[]>([])
const loaded = ref(false)
/**
 * The account being edited: its id, 'new' (set up by hand), 'connect'
 * (choosing a provider), 'yahoo' (a new app password for `yahooAgain`), or
 * null when nothing is open.
 */
const editing = ref<number | 'new' | 'connect' | 'yahoo' | 'gmail' | null>(null)
const yahooAgain = ref<MailAccount | null>(null)
/** A Gmail one Google's sign-in stopped working for, getting an app password instead ('gmail'). */
const gmailAgain = ref<MailAccount | null>(null)
const gmailReason = ref<string | null>(null)
/** Back from Google's sign-in failing on the website: the choice opens on Gmail's app password form. */
const gmailFromUrl = ref(false)
const current = computed(() =>
  typeof editing.value === 'number' ? list.value.find((a) => a.id === editing.value) : undefined
)
/** Gmail, Microsoft 365, Yahoo and Proton decide their servers and sign-in; only names and signatures change. */
const managed = computed(() =>
  Boolean(current.value && (current.value.provider !== 'imap' || byDevices(current.value)))
)
const modeIcon = (account: MailAccount) => {
  const mode = modeOf(account)
  return mode === 'this-computer' ? Monitor : MODES[mode].icon
}
const byDevices = (account: MailAccount) => Boolean(account.private)
const offersProviders = computed(() => {
  const providers = appState.mail?.providers
  return Boolean(
    providers &&
    (providers.google || providers.microsoft || providers.yahoo || providers.protonMail)
  )
})
const mailApps = ref<MailAppSettings | null>(null)
/** The servers and password are being typed, to sign in on this device. */
const signingIn = ref(false)
/** Signing in to Proton again, for the one being edited. */
const signingInToProton = ref(false)
const showServers = computed(() => !managed.value || signingIn.value)
const busy = ref('')
const errors = ref<Record<string, string>>({})

const blank = (): MailAccountForm & {
  imapPassword: string
  smtpPassword: string
  keepCount: number | null
} => ({
  emailAddress: '',
  displayName: '',
  signature: '',
  isDefault: false,
  inUnifiedInbox: true,
  notify: true,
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
  keepCount: 1000,
})
const form = reactive(blank())

/* ------------------------- How far each has come in ------------------------- */

const storage = computed(() => appState.mail?.storage ?? null)
/** Bytes per message kept through the server so far, for the size estimate. */
const averageBytes = computed(() => {
  const kept = list.value
    .filter((a) => !a.local && !a.private)
    .reduce((sum, a) => sum + (a.kept ?? 0), 0)
  return storage.value && kept ? storage.value.used / kept : null
})
const backfilling = computed(() => list.value.some((a) => a.backfilling))
// While older mail comes in, the counts here keep up.
let poll: ReturnType<typeof setInterval> | null = null
watch(
  backfilling,
  (on) => {
    if (poll) clearInterval(poll)
    poll = on
      ? setInterval(
          () => void Promise.all([load(), refreshAppState().catch(() => undefined)]),
          4000
        )
      : null
  },
  { immediate: true }
)
onBeforeUnmount(() => poll && clearInterval(poll))

const number = (n: number) => n.toLocaleString()
const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : ''
function sizeOf(bytes: number) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`
  return `${Math.round(bytes / 1e3)} KB`
}
/** How much of what it keeps has come in (0–1), while it's coming in toward a number. */
const share = (account: MailAccount) =>
  account.bringingIn
    ? account.bringingIn.percent / 100
    : account.keepCount && account.kept !== null
      ? Math.min(1, account.kept / account.keepCount)
      : null
/** Bridge's own guess, roughly: it takes hours for a big mailbox. */
function timeLeft({ minutesLeft }: { minutesLeft: number | null }) {
  if (!minutesLeft) return ''
  if (minutesLeft < 90) return `, about ${minutesLeft} min to go`
  return `, about ${Math.round(minutesLeft / 60)} hours to go`
}
const saved = reactive({ imap: false, smtp: false })
/** Where the account set up by hand goes. */
const newHome = ref<AccountHome>('server')

async function load() {
  try {
    list.value = await accounts.list()
    loaded.value = true
  } catch (error) {
    toast.error((error as Error).message)
  }
}

// One may turn up from another device, or finish its way to the server.
watch(
  () => appState.mail?.accounts.map(({ id }) => id).join(),
  () => void load()
)

/** After adding or removing one: the engine may have started (or have nothing left). */
async function reloadAll() {
  await recheckEngine()
  await Promise.all([load(), refreshAppState()])
}
onMounted(() => {
  void load()
  // Back from connecting Gmail, Microsoft 365 or Yahoo on the web.
  const connected = new URL(location.href).searchParams.get('connected')
  if (isOAuthProvider(connected)) {
    toast.success(`${PROVIDER_LABELS[connected]} is connected.`)
    history.replaceState(history.state, '', location.pathname)
    void refreshAppState()
  }
  // Google's sign-in didn't work there (MailOAuthController.notConnected).
  if (new URL(location.href).searchParams.get('gmail') === 'app-password') {
    history.replaceState(history.state, '', location.pathname)
    gmailFromUrl.value = true
    editing.value = 'connect'
  }
})

// Only the first time it opens after coming back.
watch(editing, (now) => now !== 'connect' && (gmailFromUrl.value = false))

/** Whether adding one starts with the choice of provider (else straight to the form). */
const picksProvider = computed(() => offersProviders.value || encryption.available)

function add() {
  // The choice also turns on encryption first, where mail would be stored without it.
  if (picksProvider.value) editing.value = 'connect'
  else edit(null)
}

/**
 * No mailboxes yet: the choice of provider is the page, rather than behind
 * "Add". The form for another provider still waits for "Another provider".
 */
const firstChoice = computed(
  () => loaded.value && editing.value === null && !list.value.length && picksProvider.value
)

async function added(made: MailAccount | number | null) {
  editing.value = null
  await reloadAll()
  const account = typeof made === 'number' ? list.value.find(({ id }) => id === made) : made
  if (account) {
    toast.success(
      account.local
        ? `${account.label} is added on this computer. Its mail is syncing now.`
        : `${account.label} is added. Its mail is syncing now.`
    )
    if (account.canFetch) void sync(account)
  }
}

function manual(home: AccountHome) {
  edit(null)
  newHome.value = home
}

async function reconnect(account: MailAccount) {
  if (!isOAuthProvider(account.provider)) return
  try {
    const home: AccountHome = account.local ? 'local' : 'server'
    if (account.provider === 'yahoo') {
      const offered = account.local ? await accounts.localProviders() : appState.mail?.providers
      if (offered?.yahoo !== 'oauth') return yahooSignIn(account)
    }
    if (account.provider === 'google') {
      const offered = account.local ? await accounts.localProviders() : appState.mail?.providers
      if (!offered?.google && offered?.gmail) return gmailSignIn(account)
    }
    const result = await accounts.connect(account.provider, home, true)
    if (result && result !== 'opened') toast.success(`${result.label} is connected again.`)
    if (result !== 'opened' || clientKind() === 'ios') await reloadAll()
  } catch (error) {
    // Google's sign-in didn't work: Gmail also takes an app password.
    if (account.provider === 'google' && !(error instanceof ApiError && error.status === 409)) {
      return gmailSignIn(account, (error as Error).message)
    }
    toast.error((error as Error).message)
  }
}

/** With a Gmail app password instead of Google's sign-in (gmail_sign_in.vue). */
function gmailSignIn(account: MailAccount, reason: string | null = null) {
  gmailAgain.value = account
  gmailReason.value = reason
  editing.value = 'gmail'
}

async function gmailSignedIn() {
  const account = gmailAgain.value!
  gmailAgain.value = null
  editing.value = null
  toast.success(`${account.label} is connected again, with an app password.`)
  await reloadAll()
}

async function protonAgain(account: MailAccount) {
  editing.value = null
  toast.success(`${account.label} is connected again.`)
  await reloadAll()
  void sync(account)
}

/** Signs in on this device, to a mailbox that another one of this person's added. */
async function signInHere(account: MailAccount) {
  const { provider, emailAddress: address } = account
  if (provider === 'yahoo') return yahooSignIn(account)
  if (provider !== 'google' && provider !== 'microsoft') return void (signingIn.value = true)
  try {
    if (await accounts.signInHere(account, { provider, address })) await signedInTo(account)
  } catch (error) {
    toast.error((error as Error).message)
  }
}

/** With the servers and password typed in the form. */
async function signInWithForm() {
  const account = current.value
  if (!account) return
  busy.value = 'save'
  try {
    await accounts.signInHere(account, { access: accessFrom() })
    await signedInTo(account)
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    busy.value = ''
  }
}

async function signedInTo(account: MailAccount) {
  signingIn.value = false
  editing.value = null
  await reloadAll()
  toast.success(`Signed in to ${account.label} on this ${device}.`)
  void sync({ ...account, canFetch: true })
}

async function switched() {
  editing.value = null
  await reloadAll()
  announceChange()
  await refresh()
}

async function signOutHere(account: MailAccount) {
  await disconnectHere(account.id)
  editing.value = null
  await reloadAll()
}

/** The form's servers and sign-in, for this device alone. */
function accessFrom(): MailboxAccess {
  const user = orNull(form.imapUsername) ?? form.emailAddress.trim()
  const { imapPassword: password, smtpPassword } = form
  const outgoingUser = orNull(form.smtpUsername)
  return {
    incoming: {
      host: form.imapHost?.trim() ?? '',
      port: port(form.imapPort) ?? (form.imapSecure ? 993 : 143),
      secure: form.imapSecure,
    },
    outgoing: {
      host: form.smtpHost?.trim() ?? '',
      port: port(form.smtpPort) ?? (form.smtpSecure ? 465 : 587),
      secure: form.smtpSecure,
    },
    login: { user, password },
    ...((outgoingUser || smtpPassword) && {
      outgoingLogin: { user: outgoingUser ?? user, password: smtpPassword || password },
    }),
  }
}

/** With an app password, on the form for that (yahoo_sign_in.vue). */
function yahooSignIn(account: MailAccount) {
  yahooAgain.value = account
  editing.value = 'yahoo'
}

async function signedInAgain() {
  const account = yahooAgain.value!
  yahooAgain.value = null
  if (byDevices(account)) return signedInTo(account)
  editing.value = null
  toast.success(`${account.label} is connected again.`)
  await reloadAll()
}

async function showMailApps(account: MailAccount) {
  try {
    mailApps.value = await accounts.mailApps(account.id)
  } catch (error) {
    toast.error((error as Error).message)
  }
}

function edit(account: MailAccount | null) {
  signingIn.value = false
  signingInToProton.value = false
  mailApps.value = null
  errors.value = {}
  Object.assign(form, blank())
  saved.imap = saved.smtp = false
  if (account) {
    Object.assign(form, {
      ...account,
      displayName: account.displayName ?? '',
      signature: account.signature ?? '',
      // An older server has no switches: both are on.
      inUnifiedInbox: account.inUnifiedInbox ?? true,
      notify: account.notify ?? true,
      imapHost: account.imapHost ?? '',
      imapUsername: account.imapUsername ?? '',
      smtpHost: account.smtpHost ?? '',
      smtpUsername: account.smtpUsername ?? '',
      imapPassword: '',
      smtpPassword: '',
      keepCount: account.keepCount,
    })
    saved.imap = account.hasImapPassword
    saved.smtp = account.hasSmtpPassword
    editing.value = account.id
  } else {
    form.isDefault = list.value.length === 0
    newHome.value = 'server'
    editing.value = 'new'
  }
}

const port = (value: unknown) => (value === '' || value === null ? null : Number(value))
const orNull = (value: string | null) => (value && value.trim() ? value.trim() : null)

async function save() {
  // Keeping fewer than it has: the oldest go from Chatter (never from the mail server).
  const kept = current.value?.kept ?? 0
  if (form.keepCount !== null && form.keepCount < kept) {
    const extra = kept - form.keepCount
    const sure = window.confirm(
      `Remove the ${number(extra)} oldest message${extra === 1 ? '' : 's'} from Chatter? They stay on your mail server, and come back if you keep more later.`
    )
    if (!sure) return
  }
  busy.value = 'save'
  errors.value = {}
  const payload: MailAccountForm = {
    emailAddress: form.emailAddress.trim(),
    displayName: orNull(form.displayName),
    signature: orNull(form.signature),
    isDefault: form.isDefault,
    inUnifiedInbox: form.inUnifiedInbox,
    notify: form.notify,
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
    keepCount: form.keepCount,
  }
  try {
    if (editing.value === 'new' && newHome.value === 'device') {
      const { emailAddress, displayName, signature, isDefault, inUnifiedInbox, notify, keepCount } =
        payload
      const about = {
        emailAddress,
        displayName,
        signature,
        isDefault,
        inUnifiedInbox,
        notify,
        keepCount,
      }
      return void (await added(await accounts.addHere({ access: accessFrom() }, about)))
    }
    const account =
      editing.value === 'new'
        ? await accounts.create(payload, newHome.value)
        : await accounts.update(editing.value as number, payload)
    editing.value = null
    await reloadAll()
    toast.success('Saved.')
    // The Inbox and the unread counts may have gained or lost this mailbox.
    announceChange()
    void refresh()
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
  const where = account.local ? 'on this computer' : 'here'
  // Left out of the unified Inbox: its mail doesn't all turn up there now.
  const inbox = account.inUnifiedInbox === false ? ' What’s in its Inbox moves to Archive.' : ''
  if (
    !window.confirm(
      `Remove ${account.label}? Its messages stay ${where}, but stop syncing with its mail server.${inbox}`
    )
  )
    return
  busy.value = 'remove'
  // It can wait a while behind the mailbox's own sync: say so, rather than seem stuck.
  let waiting: string | number | null = null
  const slow = setTimeout(() => {
    waiting = toast.loading(
      `Removing ${account.label}… This can take a moment while its mail is syncing.`
    )
  }, 4000)
  try {
    await accounts.remove(account.id)
    editing.value = null
    toast.success(`${account.label} is removed.`)
    await reloadAll()
    void refresh()
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    clearTimeout(slow)
    if (waiting !== null) toast.dismiss(waiting)
    busy.value = ''
  }
}

const lastSync = (account: MailAccount) =>
  account.lastSyncedAt ? new Date(account.lastSyncedAt).toLocaleString() : 'never'

const SIGN_IN_NAMES: Partial<Record<MailAccount['provider'], string>> = {
  google: 'Google',
  microsoft: 'Microsoft',
  yahoo: 'Yahoo',
}

const section = 'rounded-card border border-line bg-card p-6'
const check = 'size-4 accent-[var(--btn)]'
</script>

<template>
  <section :class="section" data-testid="accounts-section">
    <div class="flex items-start justify-between gap-3">
      <div>
        <h2 class="font-semibold">Mail accounts</h2>
      </div>
      <button
        v-if="editing === null && list.length"
        type="button"
        :class="button({ variant: 'secondary', size: 'sm' })"
        data-testid="add-account"
        @click="add"
      >
        <Plus :size="15" /> Add
      </button>
    </div>

    <p v-if="!loaded" class="mt-4 text-sm text-muted">Loading…</p>
    <p v-else-if="firstChoice" class="mt-1 text-px-13.5 text-muted" data-testid="no-accounts">
      Add one to read and send its mail here.
    </p>
    <ul v-else-if="editing === null" class="mt-4 flex flex-col divide-y divide-line">
      <li v-if="!list.length" class="py-2 text-px-13.5 text-muted">
        <p>None yet. Add one to read and send its mail here.</p>
        <button
          type="button"
          class="mt-2"
          :class="button({ variant: 'secondary', size: 'sm' })"
          data-testid="add-account"
          @click="add"
        >
          <Plus :size="15" /> Add
        </button>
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
          <span class="flex items-center gap-1 truncate text-px-12.5 text-muted">
            <template v-if="account.local || encryption.available">
              <component :is="modeIcon(account)" :size="12" class="shrink-0" />
              {{ modeName(account) }} ·
              <template v-if="modeOf(account) === 'always-on' && !encryption.keyId"
                >Not encrypted yet ·
              </template>
              <template v-if="byDevices(account) && !account.canFetch"
                >Not signed in on this {{ device }} ·
              </template>
            </template>
            <template v-if="account.provider !== 'imap'"
              >{{ PROVIDER_LABELS[account.provider] }} ·
            </template>
            <template v-if="!account.canFetch && !byDevices(account)">Sending only</template>
            <template v-else-if="account.bringingIn">
              {{ number(account.kept ?? 0) }} here, more on its way: Bridge has
              {{ account.bringingIn.percent }}% of the mailbox{{ timeLeft(account.bringingIn) }}
            </template>
            <template v-else-if="account.backfilling">
              Fetching older mail…
              {{ number(account.kept ?? 0) }} of
              {{ account.keepCount === null ? 'all' : number(account.keepCount) }}
            </template>
            <template v-else-if="account.kept !== null"> {{ number(account.kept) }} kept </template>
            <template v-else>Synced {{ lastSync(account) }}</template>
            <template v-if="account.canFetch && account.oldestKept">
              · back to {{ day(account.oldestKept) }}</template
            >
            <template v-if="account.inUnifiedInbox === false"> · Not in the Unified Inbox</template>
            <template v-if="account.notify === false"> · No notifications</template>
            <span v-if="account.lastSyncError" class="text-danger">
              · {{ account.lastSyncError }}</span
            >
          </span>
          <span
            v-if="account.backfilling && share(account) !== null"
            class="mt-1.5 block h-1 overflow-hidden rounded-full bg-line"
            data-testid="backfill-progress"
          >
            <span
              class="block h-full rounded-full bg-[var(--btn)] transition-[width]"
              :style="{ width: `${Math.round(share(account)! * 100)}%` }"
            />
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
        <!-- The row opens them too; this says that it can. -->
        <button
          type="button"
          :class="button({ variant: 'ghost', size: 'sm' })"
          :aria-label="`Settings for ${account.label}`"
          title="Mailbox settings"
          data-testid="account-settings"
          @click="edit(account)"
        >
          <Settings :size="15" />
        </button>
      </li>
    </ul>
    <p
      v-if="
        editing === null &&
        !firstChoice &&
        storage?.limit &&
        (storage.used || list.some((a) => modeOf(a) === 'always-on'))
      "
      class="mt-2 text-px-12.5 text-muted"
      data-testid="mail-storage"
    >
      Synced mail: {{ sizeOf(storage.used) }} of {{ sizeOf(storage.limit) }}
    </p>

    <ConnectAccount
      v-else-if="editing === 'connect' || firstChoice"
      :start-with-gmail="gmailFromUrl"
      :cancellable="list.length > 0"
      @manual="manual"
      @added="added"
      @cancel="editing = null"
    />

    <GmailSignIn
      v-else-if="editing === 'gmail' && gmailAgain"
      class="mt-5"
      :again="gmailAgain"
      :reason="gmailReason"
      :home="gmailAgain.local ? 'local' : 'server'"
      @signed-in="gmailSignedIn"
      @back="editing = gmailAgain.id"
    />

    <YahooSignIn
      v-else-if="editing === 'yahoo' && yahooAgain"
      class="mt-5"
      :again="yahooAgain"
      :home="byDevices(yahooAgain) ? 'device' : yahooAgain.local ? 'local' : 'server'"
      @signed-in="signedInAgain"
      @back="editing = yahooAgain.id"
    />

    <ProtonSignIn
      v-else-if="signingInToProton && current"
      class="mt-5"
      :account="current"
      @done="protonAgain"
      @back="signingInToProton = false"
    />

    <form v-else class="mt-5 flex flex-col gap-4" @submit.prevent="save">
      <div
        v-if="managed && current"
        class="rounded-lg bg-paper px-4 py-3 text-px-13.5"
        data-testid="managed-account"
      >
        <p class="font-medium">{{ current.emailAddress }}</p>
        <p class="mt-1 text-muted">
          <template v-if="byDevices(current)">
            {{
              !canSignInHere(current.provider)
                ? 'Your iPhone or computer fetches its mail and sends from it. This website shows it from your vault.'
                : current.canFetch
                  ? fetchesMail
                    ? `This ${device} is signed in.`
                    : current.provider === 'imap' || current.provider === 'yahoo'
                      ? 'This website is signed in, and fetches its mail while it’s open.'
                      : 'This website is signed in for about an hour, and fetches its mail while it’s open.'
                  : `This ${device} isn't signed in, so it can't send from it or look for new mail.`
            }}
          </template>
          <template v-else-if="current.provider === 'proton'">
            {{
              current.local
                ? 'Proton Mail, through the bridge in this app, on this computer.'
                : 'Proton Mail, through Proton Mail Bridge on the Chatter server. Bridge keeps a copy of the whole mailbox there, encrypted, which the server can open. Removing the account here signs Bridge out and deletes it.'
            }}
            <template v-if="current.protonAddresses && current.protonAddresses.length > 1">
              It can also send as
              {{ current.protonAddresses.filter((a) => a !== current!.emailAddress).join(', ') }}.
            </template>
          </template>
          <template v-else-if="current.provider === 'yahoo' && current.hasImapPassword">
            Signed in with a Yahoo app password, kept encrypted
            {{ current.local ? 'on this computer' : 'on the Chatter server' }}. Delete it at Yahoo
            and Chatter can't get in any more.
          </template>
          <template v-else>
            Signed in with {{ SIGN_IN_NAMES[current.provider] }}; no password is kept here.
          </template>
        </p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button
            v-if="byDevices(current) && canSignInHere(current.provider) && !signingIn"
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            data-testid="sign-in-here"
            @click="signInHere(current)"
          >
            {{ current.canFetch ? 'Sign in again' : `Sign in on this ${device}` }}
          </button>
          <button
            v-if="byDevices(current) && current.canFetch"
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            data-testid="sign-out-here"
            @click="signOutHere(current)"
          >
            Sign out on this {{ device }}
          </button>
          <button
            v-if="!byDevices(current) && isOAuthProvider(current.provider)"
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            @click="reconnect(current)"
          >
            Sign in again
          </button>
          <button
            v-if="
              !byDevices(current) &&
              current.provider === 'google' &&
              (current.local || appState.mail?.providers?.gmail)
            "
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            data-testid="gmail-app-password-again"
            @click="gmailSignIn(current)"
          >
            Use an app password
          </button>
          <button
            v-if="
              current.provider === 'proton' &&
              !current.local &&
              appState.mail?.providers?.protonMail
            "
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            data-testid="proton-again"
            @click="signingInToProton = true"
          >
            Sign in again
          </button>
          <button
            v-if="
              current.provider === 'proton' &&
              (current.local || appState.mail?.providers?.protonMailApps)
            "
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
      <SwitchMode
        v-if="current && (current.local || encryption.available)"
        :key="current.id"
        :account="current"
        @switched="switched"
      />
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
      <fieldset class="flex flex-col gap-3">
        <legend class="mb-2 text-px-13 font-semibold text-ink-2">New mail</legend>
        <div>
          <label class="flex items-center gap-2 text-px-13.5">
            <input
              v-model="form.inUnifiedInbox"
              type="checkbox"
              :class="check"
              aria-describedby="in-inbox-hint"
              data-testid="account-in-inbox"
            />
            Show in the Unified Inbox
          </label>
          <p id="in-inbox-hint" :class="[field.hint, 'mt-1 pl-6']">
            The Unified Inbox shows new mail from all your mailboxes together. When off, this
            mailbox's mail stays out of it and its unread count. Open it under Mailboxes, beside
            your folders.
          </p>
        </div>
        <div>
          <label class="flex items-center gap-2 text-px-13.5">
            <input
              v-model="form.notify"
              type="checkbox"
              :class="check"
              aria-describedby="notify-hint"
              data-testid="account-notify"
            />
            Notify me about its new mail
          </label>
          <p id="notify-hint" :class="[field.hint, 'mt-1 pl-6']">
            On the website and in the computer app, where New mail alerts are on in Settings →
            Email. The iPhone app doesn't show notifications for mail.
          </p>
        </div>
      </fieldset>

      <KeepCountField
        v-if="managed || form.imapHost"
        v-model="form.keepCount"
        :average-bytes="averageBytes"
        :cap-bytes="
          current?.local || current?.private || newHome !== 'server'
            ? null
            : (storage?.limit ?? null)
        "
      />

      <template v-if="showServers">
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
          Many providers (iCloud, Fastmail) need an app password here, not your usual one.
          <template v-if="offersProviders"
            >Gmail, Microsoft 365, Yahoo and Proton have their own way in: go back and choose
            one.</template
          >
        </p>
      </template>

      <div class="mt-2 flex flex-wrap items-center gap-3">
        <button
          v-if="signingIn"
          type="button"
          :class="button({ size: 'sm' })"
          :disabled="busy === 'save'"
          data-testid="sign-in-with-form"
          @click="signInWithForm"
        >
          {{ busy === 'save' ? 'Signing in…' : 'Sign in' }}
        </button>
        <button v-else type="submit" :class="button({ size: 'sm' })" :disabled="busy === 'save'">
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
          :disabled="busy !== ''"
          data-testid="remove-account"
          @click="remove(list.find((a) => a.id === editing)!)"
        >
          <Trash2 :size="15" /> {{ busy === 'remove' ? 'Removing…' : 'Remove' }}
        </button>
      </div>
    </form>

    <p v-if="localMail.problem && editing === null" class="mt-2 text-px-13 text-danger">
      {{ localMail.problem }}
    </p>
  </section>
</template>

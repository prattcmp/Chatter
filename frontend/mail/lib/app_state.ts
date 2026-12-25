/**
 * What the Email tab needs to know before it shows: your mail accounts, and
 * whether rules can ask a local AI model (GET /api/mail/state). Who is
 * signed in comes from the app's own state (lib/app_state.ts).
 */
import { reactive, watch } from 'vue'
import { appState as app } from '~/lib/app_state'
import { request } from '~/mail/lib/http'
import { readReadyMail } from '~/mail/lib/ready_mail'

export type AccountSummary = {
  id: number
  provider: 'imap' | 'google' | 'microsoft' | 'proton'
  label: string
  emailAddress: string | null
  displayName: string | null
  signature: string | null
  isDefault: boolean
  canFetch: boolean
  canSend: boolean
  lastSyncError: string | null
}

/** The kinds of account this server can add. */
export type MailProviders = {
  google: boolean
  microsoft: boolean
  proton: boolean
  /** Whether Proton accounts can be used from other mail apps too. */
  protonMailApps: boolean
}

export type State = {
  mail: { canFetch: boolean; accounts: AccountSummary[]; providers?: MailProviders } | null
  ai: { enabled: boolean; downloadsAllowed: boolean } | null
}

const state = reactive<State>({ mail: null, ai: null })

export const appState = reactive({
  get user() {
    return app.user
  },
  get mail() {
    return state.mail
  },
  get ai() {
    return state.ai
  },
})

/** Opening the tab waits this long at most; then it opens with what it has. */
const FIRST_WAIT_MS = 8000

export async function refreshAppState(timeoutMs?: number) {
  const account = app.user?.id
  const next = await request<State>('GET', '/api/mail/state', undefined, timeoutMs)
  if (app.user?.id === account) Object.assign(state, next)
}

/** Loads it once, before the first page of the tab (see mail/routes.ts). Never throws. */
export async function ensureAppState() {
  if (state.mail || !app.user) return
  // The iPhone has it already: the tab opens with that, and asks after.
  const ready = await readReadyMail()
  if (ready) {
    if (!state.mail) Object.assign(state, ready.state)
    void refreshAppState().catch(() => undefined)
    return
  }
  await refreshAppState(FIRST_WAIT_MS).catch(() => undefined)
}

watch(
  () => app.user?.id,
  () => Object.assign(state, { mail: null, ai: null })
)

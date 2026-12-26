<script setup lang="ts">
/**
 * Writing a message, or editing a draft: in the main window's pane, or in a
 * window of its own (/mail/window/compose/:draftId). The same page in both.
 *
 * Everything is saved as a draft shortly after you stop typing, so moving
 * between the main window and a separate window (the toolbar's button)
 * only has to save first: the other place opens the same draft.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import {
  ArrowLeft,
  CalendarClock,
  FileText,
  Paperclip,
  PanelTop,
  Send,
  SquareArrowOutUpRight,
  Trash2,
  TriangleAlert,
  X,
} from '@lucide/vue'
import { formatAddressList } from '@shared/mail/addresses'
import { ApiError } from '~/mail/lib/http'
import {
  mail,
  templates,
  type AttachmentInfo,
  type DraftFields,
  type Template,
} from '~/mail/lib/mail'
import { appState } from '~/mail/lib/app_state'
import { fileSize } from '~/mail/lib/format'
import { canOpenWindows } from '~/mail/lib/platform'
import {
  announceChange,
  mainPaths,
  moveToMainWindow,
  onMailChanged,
  openSeparateWindow,
  windowKeys,
  windowPaths,
} from '~/mail/lib/windows'
import { loadCounts, loadFolder, refresh, store } from '~/mail/lib/mailbox_store'
import { useOpen } from '~/mail/composables/use_open'
import AddressInput from '~/mail/components/address_input.vue'
import RichEditor from '~/mail/components/rich_editor.vue'
import { signatureHtml, textToComposedHtml } from '@shared/mail/compose_html'
import DropdownMenu from '~/mail/components/dropdown_menu.vue'
import WhenMenu from '~/mail/components/when_menu.vue'
import { undoSeconds } from '~/mail/lib/undo_send'
import { ask } from '~/mail/lib/ask'
import { offerUndo, scheduledNotice, sendFromHere } from '~/mail/lib/sending'
import { deviceMailboxes } from '~/mail/lib/encryption_state'
import { button, iconButton, menuItem } from '~/styles'

const route = useRoute()
const router = useRouter()
const { inWindow, openDraft } = useOpen()

const SAVE_AFTER_MS = 700

const draftId = ref<number | null>(route.params.draftId ? Number(route.params.draftId) : null)
const defaultAccount = () => {
  const sending = appState.mail?.accounts.filter((a) => a.canSend) ?? []
  return sending.find((a) => a.isDefault) ?? sending[0] ?? null
}
/** The form as saved: `html` is the formatted text (the server makes the plain text from it). */
const fields = reactive<Omit<DraftFields, 'body'> & { html: string }>({
  from: defaultAccount()?.id ?? null,
  to: '',
  cc: '',
  bcc: '',
  subject: '',
  html: '',
})
const showCopies = ref(false)
const attachments = ref<AttachmentInfo[]>([])
const errors = ref<Record<string, string>>({})
const loading = ref(Boolean(draftId.value))
const sending = ref(false)
/** Why the last scheduled send of this draft didn't go. */
const sendError = ref<string | null>(null)
/** In a window of its own: sent, with a few seconds left to undo. */
const undoPending = ref(false)
const status = ref<'idle' | 'saving' | 'saved' | 'failed'>('idle')
/** Set once the draft is sent or thrown away: nothing more to save. */
let finished = false

const accounts = computed(() => appState.mail?.accounts ?? [])
/** Who it's from, when there's no choice to make. */
const from = computed(() => {
  const account = accounts.value.find((a) => a.id === fields.from)
  return account ? account.label : 'Add a mail account in Settings to send from'
})
const fromChoices = computed(() => [
  ...accounts.value
    .filter((a) => a.canSend || a.id === fields.from)
    .map((a) => ({ id: a.id as number | null, label: a.label })),
])

const signatureOf = (id: number | null) =>
  signatureHtml(accounts.value.find((a) => a.id === id)?.signature)
/** A different From: its signature takes the place of the last one. */
watch(
  () => fields.from,
  (next) => {
    if (paused) return
    editor.value?.setSignature(signatureOf(next))
  }
)

const toField = ref<InstanceType<typeof AddressInput> | null>(null)
const editor = ref<InstanceType<typeof RichEditor> | null>(null)
const subject = ref<HTMLInputElement | null>(null)

/* --------------------------------- Loading -------------------------------- */

async function load(id: number) {
  loading.value = true
  try {
    const draft = await mail.show(id)
    if (draft.folder !== 'drafts') {
      // Sent from elsewhere meanwhile: show the message instead.
      return void router.replace(
        inWindow() ? windowPaths.message(id) : mainPaths.message(draft.folder, id)
      )
    }
    paused = true
    Object.assign(fields, {
      from: draft.mailAccountId,
      to: formatAddressList(draft.to),
      cc: formatAddressList(draft.cc),
      bcc: formatAddressList(draft.bcc),
      subject: draft.subject,
      html: draft.editHtml ?? textToComposedHtml(draft.textBody),
    })
    attachments.value = draft.attachments
    sendError.value = draft.sendError
    showCopies.value = Boolean(draft.cc.length || draft.bcc.length)
    draftId.value = id
    await nextTick()
    paused = false
    status.value = 'saved'
    // A reply starts at the top, above the quote; anything else at the To line.
    if (!fields.to) toField.value?.focus()
    else void editor.value?.focus(true)
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  document.title = 'New message'
  if (draftId.value) void load(draftId.value)
  else {
    // A new message starts with the signature of the account it's from.
    paused = true
    fields.html = signatureOf(fields.from) ? `<div><br></div>${signatureOf(fields.from)}` : ''
    void nextTick(() => {
      paused = false
      toField.value?.focus()
    })
  }
})

// Another draft opened in this same pane.
watch(
  () => route.params.draftId,
  (param) => {
    const id = param ? Number(param) : null
    if (id && id !== draftId.value) {
      void flush().then(() => load(id))
    }
  }
)

/* --------------------------------- Saving --------------------------------- */

let paused = false
let dirty = false
let timer: ReturnType<typeof setTimeout> | undefined
let saving: Promise<void> | null = null

watch(
  fields,
  () => {
    if (paused || finished) return
    dirty = true
    status.value = 'idle'
    clearTimeout(timer)
    timer = setTimeout(() => void save(), SAVE_AFTER_MS)
  },
  { deep: true }
)

watch(
  () => fields.subject,
  (title) => (document.title = title || 'New message')
)

/** Saves what's in the form now (making the draft the first time). */
function save(): Promise<void> {
  if (saving) return saving.then(() => (dirty ? save() : undefined))
  if (finished) return Promise.resolve()
  dirty = false
  status.value = 'saving'
  saving = (async () => {
    try {
      if (draftId.value) {
        await mail.saveDraft(draftId.value, { ...fields })
      } else {
        const draft = await mail.createDraft({ ...fields })
        draftId.value = draft.id
        // The address follows, without starting the page over (see pane_key.ts).
        await router.replace(
          inWindow()
            ? windowPaths.compose(draft.id)
            : mainPaths.compose(String(route.params.folder ?? 'drafts'), draft.id)
        )
      }
      errors.value = {}
      status.value = 'saved'
      announceChange({ draftId: draftId.value! })
      if (!inWindow()) {
        void loadCounts()
        // The Drafts list beside it shows the new subject and first line.
        if (store.folder === 'drafts') void loadFolder()
      }
    } catch (error) {
      dirty = true
      status.value = 'failed'
      // An address it can't read yet is fine while typing; it shows under the field.
      if (error instanceof ApiError && error.status === 422) errors.value = error.fields
    } finally {
      saving = null
    }
  })()
  return saving
}

/** Saves anything not saved yet, and waits for it. */
async function flush() {
  clearTimeout(timer)
  if (dirty || saving || !draftId.value) await save()
}

/* ------------------------------ Send, discard ----------------------------- */

function leave() {
  finished = true
  clearTimeout(timer)
  if (inWindow()) window.close()
  else void router.push(`/mail/${route.params.folder ?? 'inbox'}`)
}

/** Its mailbox is one that only this person's devices send from: this one does it. */
const sendsHere = computed(() => fields.from !== null && deviceMailboxes.value.has(fields.from))

function sendHere(id: number) {
  const going = { ...fields }
  finished = true
  sendError.value = null
  sendFromHere(
    id,
    undoSeconds.value,
    () => mail.sendHere(id, going),
    () => void openDraft(id, 'main')
  )
  announceChange({ draftId: id, closedDraft: true })
  leave()
}

/** Sends now (after the seconds Settings gives to undo it), or at a time. */
async function send(at?: Date) {
  if (sending.value) return
  sending.value = true
  errors.value = {}
  try {
    clearTimeout(timer)
    if (saving) await saving
    if (!draftId.value) await save()
    if (!draftId.value) throw new Error("Couldn't save the message. Try again.")
    const id = draftId.value
    if (sendsHere.value) {
      // Checked now, while the form is still here to say what's wrong.
      await mail.saveDraft(id, { ...fields })
      if (![fields.to, fields.cc, fields.bcc].some((list) => list.trim())) {
        errors.value = { to: 'Add at least one recipient.' }
        return
      }
      return sendHere(id)
    }
    const delay = at ? 0 : undoSeconds.value
    await mail.send(id, {
      ...fields,
      ...(at ? { sendAt: at.toISOString() } : delay ? { delay } : {}),
    })
    finished = true
    sendError.value = null
    if (at) scheduledNotice(at)
    else if (delay) {
      offerUndo(id, delay, () => {
        // Called back: the draft opens again to change.
        if (inWindow()) {
          undoPending.value = false
          finished = false
          void load(id)
        } else void openDraft(id, 'main')
      })
    } else {
      toast.success('Sent')
    }
    announceChange({ draftId: id, closedDraft: true, sendingIn: delay || undefined })
    if (!inWindow()) {
      void refresh()
      // Once it has gone, Sent and the counts catch up.
      if (delay) setTimeout(() => void refresh(), (delay + 2.5) * 1000)
    }
    if (inWindow() && delay && !at) {
      // A window of its own stays for the seconds there are to undo, then closes.
      undoPending.value = true
      setTimeout(
        () => {
          if (undoPending.value) window.close()
        },
        delay * 1000 + 300
      )
      return
    }
    leave()
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) {
      errors.value = error.fields
      if (errors.value.cc || errors.value.bcc) showCopies.value = true
      if (errors.value.sendAt) toast.error(errors.value.sendAt)
    } else {
      toast.error((error as Error).message)
    }
  } finally {
    sending.value = false
  }
}

/* -------------------------------- Templates -------------------------------- */

const savedTemplates = ref<Template[] | null>(null)

async function loadTemplates() {
  try {
    savedTemplates.value = await templates.list()
  } catch {
    savedTemplates.value = []
  }
}
onMounted(() => void loadTemplates())

/** Puts a template's text where the cursor is (its subject too, if there's none yet). */
function useTemplate(template: Template, close: () => void) {
  close()
  if (template.subject && !fields.subject.trim()) fields.subject = template.subject
  editor.value?.insertText(template.body)
}

/** This message's subject and text (without the signature) as a new template. */
async function saveAsTemplate(close: () => void) {
  close()
  const name = await ask('Save as a template', {
    label: 'Template name',
    value: fields.subject,
    action: 'Save',
  })
  if (!name) return
  // The text without its signature or a quoted reply.
  const box = document.createElement('div')
  box.innerHTML = fields.html
  box.querySelector('[data-signature]')?.remove()
  box.querySelectorAll('blockquote').forEach((quote) => quote.remove())
  box.innerHTML = box.innerHTML.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li)>/gi, '\n')
  const body = (box.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim()
  try {
    const template = await templates.create({ name, subject: fields.subject, body })
    savedTemplates.value = [...(savedTemplates.value ?? []), template].sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    toast.success(`Saved the template “${name}”.`)
  } catch (error) {
    toast.error((error as Error).message)
  }
}

async function discard() {
  finished = true
  clearTimeout(timer)
  try {
    if (saving) await saving
    if (draftId.value) {
      await mail.remove(draftId.value)
      announceChange({ draftId: draftId.value, closedDraft: true })
      if (!inWindow()) void refresh()
      toast.success('Draft moved to Trash.')
    }
  } catch (error) {
    toast.error((error as Error).message)
  }
  leave()
}

/* ------------------------ The other place it can open ----------------------- */

async function openInWindow() {
  await flush()
  if (!draftId.value) return
  const opened = await openSeparateWindow(
    windowPaths.compose(draftId.value),
    windowKeys.compose(draftId.value)
  )
  if (!opened) return toast.error('Your browser blocked the new window.')
  // This pane lets go of the draft without saving over the window's typing.
  finished = true
  void router.push(`/mail/${route.params.folder ?? 'drafts'}`)
}

async function openInMain() {
  await flush()
  if (!draftId.value) return
  finished = true
  await moveToMainWindow(mainPaths.compose('drafts', draftId.value))
}

// The same draft was sent or thrown away in another window: this copy goes too.
const stopListening = onMailChanged((change) => {
  if (change.closedDraft && change.draftId && change.draftId === draftId.value && !finished) {
    finished = true
    if (inWindow()) window.close()
    else void router.push(`/mail/${route.params.folder ?? 'inbox'}`)
  }
})

/* ---------------------------------- Files --------------------------------- */

const fileInput = ref<HTMLInputElement | null>(null)
const uploading = ref(0)

async function addFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length) return
  await flush()
  if (!draftId.value) return
  for (const file of files) {
    uploading.value++
    try {
      attachments.value.push(await mail.attach(draftId.value, file))
      announceChange({ draftId: draftId.value })
    } catch (error) {
      toast.error(`${file.name}: ${(error as Error).message}`)
    } finally {
      uploading.value--
    }
  }
}

async function removeFile(file: AttachmentInfo) {
  try {
    await mail.detach(file.id)
    attachments.value = attachments.value.filter((f) => f.id !== file.id)
    announceChange({ draftId: draftId.value! })
  } catch (error) {
    toast.error((error as Error).message)
  }
}

/* ------------------------------ Leaving early ----------------------------- */

function onKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    void send()
    return
  }
  // Enter in a field goes on to the next one: it must not send what's half written.
  const field = event.target
  if (event.key !== 'Enter' || event.isComposing || event.defaultPrevented) return
  if (!(field instanceof HTMLInputElement) || field.type === 'checkbox') return
  event.preventDefault()
  if (field.name === 'subject') void editor.value?.focus()
  else subject.value?.focus()
}

function manageTemplates(close: () => void) {
  close()
  if (inWindow()) void moveToMainWindow('/settings/email/templates')
  else void router.push('/settings/email/templates')
}

/** Closing a window (or tab) mid-save asks first; everything else is already saved. */
function onBeforeUnload(event: BeforeUnloadEvent) {
  if (!finished && (dirty || saving)) {
    void flush()
    event.preventDefault()
  }
}

onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
  stopListening()
  if (!finished && dirty) void flush()
})

function closeWindow() {
  window.close()
}

const statusText = computed(() => {
  if (uploading.value) return 'Adding files…'
  return {
    idle: '',
    saving: 'Saving…',
    saved: draftId.value ? 'Draft saved' : '',
    failed: 'Not saved yet',
  }[status.value]
})

const inputClass =
  'min-w-0 flex-1 bg-transparent py-2.5 text-px-14 text-ink placeholder:text-subtle focus:outline-none pointer-coarse:text-touch'
</script>

<template>
  <form
    class="flex min-h-0 flex-1 flex-col"
    data-testid="composer"
    @submit.prevent="send()"
    @keydown="onKeydown"
  >
    <div class="flex h-14 shrink-0 items-center gap-1.5 border-b border-line bg-card px-3">
      <RouterLink
        v-if="!inWindow()"
        :to="`/mail/${route.params.folder ?? 'inbox'}`"
        :class="[iconButton, 'min-[721px]:hidden']"
        aria-label="Back to the list"
        title="Back"
      >
        <ArrowLeft :size="16" />
      </RouterLink>
      <button
        type="submit"
        :class="button({ size: 'sm' })"
        :disabled="sending || loading"
        data-testid="send"
      >
        <Send :size="14" /> {{ sending ? 'Sending…' : 'Send' }}
      </button>
      <!-- Nothing sends for a device that's asleep: only mail the server sends can wait. -->
      <WhenMenu
        v-if="!sendsHere"
        purpose="send"
        label="Send later"
        :button-class="iconButton"
        :disabled="sending || loading"
        testid="send-later"
        @pick="send"
      >
        <CalendarClock :size="16" />
      </WhenMenu>
      <button
        type="button"
        :class="iconButton"
        title="Add files"
        aria-label="Add files"
        @click="fileInput?.click()"
      >
        <Paperclip :size="16" />
      </button>
      <input
        ref="fileInput"
        type="file"
        multiple
        class="hidden"
        data-testid="file-input"
        @change="addFiles"
      />
      <DropdownMenu label="Templates" :button-class="iconButton" testid="templates">
        <template #trigger><FileText :size="16" /></template>
        <template #default="{ close }">
          <p class="px-3 pt-1.5 pb-1 text-px-12 font-semibold text-muted">Insert a template</p>
          <p
            v-if="savedTemplates && !savedTemplates.length"
            class="px-3 py-1.5 text-px-12.5 text-muted"
          >
            No templates yet.
          </p>
          <button
            v-for="template in savedTemplates ?? []"
            :key="template.id"
            type="button"
            role="menuitem"
            :class="menuItem"
            data-testid="template-item"
            @click="useTemplate(template, close)"
          >
            <span class="truncate">{{ template.name }}</span>
          </button>
          <div class="mt-1 border-t border-line pt-1">
            <button
              type="button"
              role="menuitem"
              :class="menuItem"
              data-testid="save-template"
              @click="saveAsTemplate(close)"
            >
              Save this message as a template
            </button>
            <button type="button" role="menuitem" :class="menuItem" @click="manageTemplates(close)">
              Manage templates
            </button>
          </div>
        </template>
      </DropdownMenu>
      <button
        type="button"
        :class="iconButton"
        title="Discard draft"
        aria-label="Discard draft"
        data-testid="discard"
        @click="discard"
      >
        <Trash2 :size="16" />
      </button>
      <span
        class="flex-1 truncate px-2 text-right text-px-12 text-subtle"
        role="status"
        data-testid="save-status"
      >
        {{ statusText }}
      </span>
      <button
        v-if="!inWindow() && canOpenWindows()"
        type="button"
        :class="[iconButton, 'max-[720px]:hidden']"
        title="Open in a new window"
        aria-label="Open in a new window"
        data-testid="open-in-window"
        @click="openInWindow"
      >
        <SquareArrowOutUpRight :size="16" />
      </button>
      <template v-if="inWindow()">
        <button
          type="button"
          :class="iconButton"
          title="Open in the main window"
          aria-label="Open in the main window"
          data-testid="open-in-main"
          @click="openInMain"
        >
          <PanelTop :size="16" />
        </button>
        <button
          type="button"
          :class="iconButton"
          title="Close (the draft is saved)"
          aria-label="Close window"
          @click="closeWindow"
        >
          <X :size="16" />
        </button>
      </template>
    </div>

    <div v-if="loading" class="grid flex-1 place-items-center text-sm text-muted">Loading…</div>
    <div
      v-else-if="undoPending"
      class="grid flex-1 place-items-center p-6 text-center text-sm text-muted"
      data-testid="undo-pending"
    >
      Sending… Use Undo in the notice to change it.
    </div>
    <div v-else class="flex min-h-0 flex-1 flex-col bg-card">
      <p
        v-if="sendError"
        class="flex shrink-0 items-start gap-2 border-b border-line bg-[color-mix(in_oklab,var(--danger)_8%,var(--card))] px-4 py-2 text-px-13 text-ink min-[721px]:px-6"
        role="alert"
        data-testid="send-error"
      >
        <TriangleAlert :size="15" class="mt-0.5 shrink-0 text-danger" />
        <span>This message wasn't sent: {{ sendError }}</span>
      </p>
      <div class="shrink-0 border-b border-line px-4 text-px-13.5 text-muted min-[721px]:px-6">
        <label
          v-if="fromChoices.length > 1"
          class="flex items-center gap-2 border-b border-line py-1.5"
        >
          <span class="w-14 shrink-0">From</span>
          <select
            v-model="fields.from"
            name="from"
            class="min-w-0 flex-1 cursor-pointer truncate bg-transparent py-1 text-px-14 text-ink-2 focus:outline-none"
            data-testid="from"
          >
            <option v-for="choice in fromChoices" :key="choice.id ?? 'none'" :value="choice.id">
              {{ choice.label }}
            </option>
          </select>
        </label>
        <div v-else class="flex items-center gap-2 border-b border-line py-2.5">
          <span class="w-14 shrink-0">From</span>
          <span class="truncate text-ink-2">{{ from }}</span>
        </div>
        <p v-if="errors.from" class="py-1 text-px-12.5 text-danger">{{ errors.from }}</p>
        <label class="flex items-center gap-2 border-b border-line">
          <span class="w-14 shrink-0">To</span>
          <AddressInput
            ref="toField"
            v-model="fields.to"
            name="to"
            :input-class="inputClass"
            :invalid="Boolean(errors.to)"
            testid="to"
          />
          <button
            v-if="!showCopies"
            type="button"
            class="shrink-0 text-px-12.5 text-muted hover:text-ink"
            @click="showCopies = true"
          >
            Cc/Bcc
          </button>
        </label>
        <p v-if="errors.to" class="py-1 text-px-12.5 text-danger" data-testid="to-error">
          {{ errors.to }}
        </p>
        <template v-if="showCopies">
          <label class="flex items-center gap-2 border-b border-line">
            <span class="w-14 shrink-0">Cc</span>
            <AddressInput
              v-model="fields.cc"
              name="cc"
              :input-class="inputClass"
              :invalid="Boolean(errors.cc)"
            />
          </label>
          <p v-if="errors.cc" class="py-1 text-px-12.5 text-danger">{{ errors.cc }}</p>
          <label class="flex items-center gap-2 border-b border-line">
            <span class="w-14 shrink-0">Bcc</span>
            <AddressInput
              v-model="fields.bcc"
              name="bcc"
              :input-class="inputClass"
              :invalid="Boolean(errors.bcc)"
            />
          </label>
          <p v-if="errors.bcc" class="py-1 text-px-12.5 text-danger">{{ errors.bcc }}</p>
        </template>
        <label class="flex items-center gap-2">
          <span class="w-14 shrink-0">Subject</span>
          <input
            ref="subject"
            v-model="fields.subject"
            name="subject"
            :class="inputClass"
            data-testid="subject"
          />
        </label>
      </div>

      <ul
        v-if="attachments.length"
        class="flex shrink-0 flex-wrap gap-2 border-b border-line px-4 py-2.5 min-[721px]:px-6"
        aria-label="Files"
      >
        <li
          v-for="file in attachments"
          :key="file.id"
          class="flex items-center gap-1.5 rounded-ui border border-line-2 bg-paper py-1 pr-1 pl-2.5 text-px-12.5"
        >
          <Paperclip :size="12" class="text-muted" />
          <span class="max-w-[200px] truncate">{{ file.filename }}</span>
          <span class="text-subtle">{{ fileSize(file.size) }}</span>
          <button
            type="button"
            class="grid size-6 place-items-center rounded text-muted hover:text-ink"
            :aria-label="`Remove ${file.filename}`"
            @click="removeFile(file)"
          >
            <X :size="12" />
          </button>
        </li>
      </ul>

      <RichEditor ref="editor" v-model="fields.html" placeholder="Write your message" />
    </div>
  </form>
</template>

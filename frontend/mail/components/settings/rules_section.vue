<script setup lang="ts">
/**
 * Settings → Rules: what happens to new mail as it reaches the Inbox.
 * Conditions look at who sent it, its subject and text, its files, the
 * account, or ask a local AI model a yes-or-no question about it.
 */
import { computed, onMounted, reactive, ref, toRaw } from 'vue'
import { toast } from 'vue-sonner'
import { ArrowDown, ArrowUp, Plus, Sparkles, Trash2, X } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import { ApiError } from '~/mail/lib/http'
import {
  ai,
  rules as rulesApi,
  type AiModel,
  type MessageSummary,
  type Rule,
  type RuleForm,
} from '~/mail/lib/mail'
import { aiHere, aiOnServer, modelsHere, privateMailboxes } from '~/mail/lib/ai_here'
import { appState } from '~/mail/lib/app_state'
import { labelById, labelState, loadLabels } from '~/mail/lib/labels_store'
import { customFolderById, folderState, loadCustomFolders } from '~/mail/lib/folders_store'
import { FOLDER_NAMES } from '@shared/mail/folders'
import {
  FIELD_NAMES,
  MAX_ACTIONS,
  MAX_CONDITIONS,
  MOVE_FOLDERS,
  OP_NAMES,
  TEXT_FIELDS,
  TEXT_OPS,
  type RuleAction,
  type RuleCondition,
} from '@shared/mail/rules'
import { formatAddress } from '@shared/mail/addresses'
import { button, field } from '~/styles'

const emit = defineEmits<{ openAi: [] }>()

const list = ref<Rule[]>([])
/** The AI models downloaded on the Chatter server, and on this computer. */
const downloaded = reactive({ server: [] as AiModel[], here: [] as AiModel[] })
const loaded = ref(false)
const editing = ref<number | 'new' | null>(null)
const busy = ref('')
const error = ref('')
const preview = ref<{ checked: number; error: string | null; matches: MessageSummary[] } | null>(
  null
)

const blank = (): RuleForm => ({
  name: '',
  enabled: true,
  match: 'all',
  conditions: [{ field: 'from', op: 'contains', value: '' }],
  actions: [{ type: 'move', folder: 'archive' }],
  stopProcessing: false,
})
const form = reactive<RuleForm>(blank())

const aiOn = computed(() => aiOnServer.value || aiHere.value)
/** Private mailboxes, where this isn't the desktop app: it asks AI about them. */
const aiElsewhere = computed(() => privateMailboxes.value && !aiHere.value)
const downloadedModels = computed(() => {
  const { server, here } = downloaded
  return [...server, ...here.filter(({ key }) => !server.some((m) => m.key === key))]
})
const accountChoices = computed(() => appState.mail?.accounts ?? [])

async function load() {
  try {
    const [rules, server, here] = await Promise.all([
      rulesApi.list(),
      aiOnServer.value ? ai.models().catch(() => null) : null,
      aiHere.value ? modelsHere().catch(() => null) : null,
    ])
    list.value = rules
    downloaded.server = server?.models.filter((m) => m.downloaded) ?? []
    downloaded.here = here?.models.filter((m) => m.downloaded) ?? []
    loaded.value = true
  } catch (err) {
    toast.error((err as Error).message)
  }
}
onMounted(load)
onMounted(() => void loadLabels())
onMounted(() => void loadCustomFolders())

function edit(rule: Rule | null) {
  error.value = ''
  preview.value = null
  Object.assign(form, structuredClone(rule ? toRaw(rule) : blank()))
  editing.value = rule ? rule.id : 'new'
}

/* Conditions */

type ConditionKind = RuleCondition['field']
const CONDITION_KINDS = computed<ConditionKind[]>(() => [
  ...TEXT_FIELDS,
  'has_attachments',
  ...(accountChoices.value.length ? (['account'] as const) : []),
  // Also where there's no local AI, for a rule that already asks it something.
  ...(aiOn.value || form.conditions.some((c) => c.field === 'ai') ? (['ai'] as const) : []),
])

function setKind(index: number, kind: ConditionKind) {
  const current = form.conditions[index]
  let next: RuleCondition
  if ((TEXT_FIELDS as readonly string[]).includes(kind)) {
    next = {
      field: kind as (typeof TEXT_FIELDS)[number],
      op: 'op' in current ? current.op : 'contains',
      value: 'op' in current ? current.value : '',
    }
  } else if (kind === 'has_attachments') next = { field: 'has_attachments', value: true }
  else if (kind === 'account')
    next = { field: 'account', value: accountChoices.value[0]?.id ?? null }
  else next = { field: 'ai', question: '', model: downloadedModels.value[0]?.key ?? '' }
  form.conditions.splice(index, 1, next)
}

function addCondition() {
  form.conditions.push({ field: 'subject', op: 'contains', value: '' })
}

/* Actions */

type ActionKey = 'move' | 'mark_read' | 'star' | 'label'
const ACTION_NAMES: Record<ActionKey, string> = {
  move: 'Move to',
  mark_read: 'Mark as read',
  star: 'Flag',
  label: 'Add the label',
}
function newAction(type: ActionKey): RuleAction {
  if (type === 'move') return { type: 'move', folder: 'archive' }
  if (type === 'label') return { type: 'label', labelId: labelState.list[0]?.id ?? 0 }
  return { type }
}
function setAction(index: number, type: ActionKey) {
  form.actions.splice(index, 1, newAction(type))
}
/** Where a move action goes: one of the usual folders, or "custom:<id>" for one of yours. */
function setMoveTarget(index: number, value: string) {
  const custom = /^custom:(\d+)$/.exec(value)
  form.actions.splice(
    index,
    1,
    custom
      ? { type: 'move', folder: 'custom', customFolderId: Number(custom[1]) }
      : { type: 'move', folder: value as (typeof MOVE_FOLDERS)[number] }
  )
}

function addAction() {
  const used = new Set(form.actions.map((a) => a.type))
  const type = (['mark_read', 'star', 'move'] as ActionKey[]).find((t) => !used.has(t)) ?? 'star'
  form.actions.push(newAction(type))
}

/* Saving */

function payload(): RuleForm {
  return {
    ...form,
    name: form.name.trim() || 'Untitled rule',
    conditions: form.conditions.map((c) => ({ ...c })),
    actions: form.actions.map((a) => ({ ...a })),
  }
}

function showError(err: unknown) {
  if (err instanceof ApiError) error.value = err.message
  else toast.error((err as Error).message)
}

async function save() {
  busy.value = 'save'
  error.value = ''
  try {
    if (editing.value === 'new') await rulesApi.create(payload())
    else await rulesApi.update(editing.value as number, payload())
    editing.value = null
    await load()
    toast.success('Saved. It runs on new mail from now on.')
  } catch (err) {
    showError(err)
  } finally {
    busy.value = ''
  }
}

async function runPreview() {
  busy.value = 'preview'
  error.value = ''
  preview.value = null
  try {
    preview.value = await rulesApi.preview(payload())
  } catch (err) {
    showError(err)
  } finally {
    busy.value = ''
  }
}

async function runNow(rule: Rule) {
  busy.value = `run-${rule.id}`
  try {
    const result = await rulesApi.run(rule.id)
    toast.success(
      `Checked ${result.checked} message${result.checked === 1 ? '' : 's'} in the Inbox; ${result.changed} changed.`
    )
  } catch (err) {
    toast.error((err as Error).message)
  } finally {
    busy.value = ''
  }
}

async function toggle(rule: Rule) {
  try {
    await rulesApi.update(rule.id, { ...rule, enabled: !rule.enabled })
    await load()
  } catch (err) {
    toast.error((err as Error).message)
  }
}

async function move(index: number, by: number) {
  const ids = list.value.map((r) => r.id)
  const [id] = ids.splice(index, 1)
  ids.splice(index + by, 0, id)
  try {
    list.value = await rulesApi.reorder(ids)
  } catch (err) {
    toast.error((err as Error).message)
  }
}

async function remove(id: number) {
  if (!window.confirm('Delete this rule? Mail it already moved stays where it is.')) return
  try {
    await rulesApi.remove(id)
    editing.value = null
    await load()
  } catch (err) {
    toast.error((err as Error).message)
  }
}

function summary(rule: Rule) {
  const parts = rule.conditions.map((c) => {
    if (c.field === 'ai') return `AI: “${c.question}”`
    if (c.field === 'has_attachments') return c.value ? 'has files' : 'no files'
    if (c.field === 'account')
      return `account is ${accountChoices.value.find((a) => a.id === c.value)?.label ?? 'none (removed)'}`
    return `${FIELD_NAMES[c.field].toLowerCase()} ${OP_NAMES[c.op]} “${c.value}”`
  })
  const actions = rule.actions.map((a) =>
    a.type === 'move'
      ? `move to ${a.folder === 'custom' ? (customFolderById(a.customFolderId)?.name ?? 'a folder') : FOLDER_NAMES[a.folder]}`
      : a.type === 'label'
        ? `label “${labelById(a.labelId)?.name ?? '?'}”`
        : ACTION_NAMES[a.type].toLowerCase()
  )
  return `If ${parts.join(rule.match === 'all' ? ' and ' : ' or ')}: ${actions.join(', ')}.`
}

/** Why a rule's AI question can't be asked, if it can't, and what that means for the rule. */
function aiTrouble(rule: Rule) {
  const asked = rule.conditions.filter((c) => c.field === 'ai')
  if (!asked.length) return ''
  const has = (models: AiModel[]) => asked.every((c) => models.some((m) => m.key === c.model))
  const server = has(downloaded.server)
  const here = has(downloaded.here)
  if (aiOnServer.value && aiHere.value && server !== here) {
    return server
      ? 'Its AI model isn’t on this computer, so it isn’t sorting mail of your Private mailboxes.'
      : 'Its AI model isn’t on the server, so it isn’t sorting mail of your Always on mailboxes.'
  }
  if (aiElsewhere.value && (server || !aiOnServer.value)) {
    return aiOnServer.value
      ? 'For Private mailboxes, Chatter on your computer asks its AI question.'
      : 'Chatter on your computer asks its AI question, when it’s open there.'
  }
  if (server || here) return ''
  const why = aiOn.value ? 'Its AI model isn’t downloaded' : 'Local AI isn’t available here'
  const rest = rule.match === 'any' && rule.conditions.length > asked.length
  return rest
    ? `${why}, so only its other conditions count.`
    : `${why}, so this rule isn’t sorting any mail.`
}

const section = 'rounded-card border border-line bg-card p-6'
const select = `${field.input} pr-8`
const check = 'size-4 accent-[var(--btn)]'
</script>

<template>
  <section :class="section" data-testid="rules-section">
    <div class="flex items-start justify-between gap-3">
      <div>
        <h2 class="font-semibold">Rules</h2>
        <p class="mt-1 text-px-13.5 text-muted">
          Sort new mail as it reaches your Inbox, top rule first.
          <template v-if="aiOn">A rule can also ask local AI about each message.</template>
        </p>
      </div>
      <button
        v-if="editing === null"
        type="button"
        :class="button({ variant: 'secondary', size: 'sm' })"
        data-testid="add-rule"
        @click="edit(null)"
      >
        <Plus :size="15" /> New rule
      </button>
    </div>

    <p v-if="!loaded" class="mt-4 text-sm text-muted">Loading…</p>

    <ul v-else-if="editing === null" class="mt-4 flex flex-col divide-y divide-line">
      <li v-if="!list.length" class="py-2 text-px-13.5 text-muted">No rules yet.</li>
      <li v-for="(rule, index) in list" :key="rule.id" class="flex items-center gap-2 py-3">
        <input
          type="checkbox"
          :checked="rule.enabled"
          :class="check"
          :aria-label="`Turn ${rule.name} ${rule.enabled ? 'off' : 'on'}`"
          @change="toggle(rule)"
        />
        <button
          type="button"
          class="min-w-0 flex-1 cursor-pointer text-left"
          :class="!rule.enabled && 'opacity-55'"
          @click="edit(rule)"
        >
          <span class="block truncate text-sm font-medium">{{ rule.name }}</span>
          <span class="line-clamp-2 text-px-12.5 text-muted">{{ summary(rule) }}</span>
          <span
            v-if="rule.enabled && aiTrouble(rule)"
            :class="[
              'mt-0.5 block text-px-12.5',
              aiElsewhere && !aiOnServer ? 'text-muted' : 'text-warn',
            ]"
            data-testid="rule-ai-trouble"
            >{{ aiTrouble(rule) }}</span
          >
        </button>
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          :disabled="busy === `run-${rule.id}`"
          title="Run on the Inbox now"
          @click="runNow(rule)"
        >
          {{ busy === `run-${rule.id}` ? 'Running…' : 'Run' }}
        </button>
        <div class="flex flex-col">
          <button
            type="button"
            class="cursor-pointer p-0.5 text-muted hover:text-ink disabled:opacity-30"
            :disabled="index === 0"
            aria-label="Move up"
            @click="move(index, -1)"
          >
            <ArrowUp :size="14" />
          </button>
          <button
            type="button"
            class="cursor-pointer p-0.5 text-muted hover:text-ink disabled:opacity-30"
            :disabled="index === list.length - 1"
            aria-label="Move down"
            @click="move(index, 1)"
          >
            <ArrowDown :size="14" />
          </button>
        </div>
      </li>
    </ul>

    <form v-else class="mt-5 flex flex-col gap-4" data-testid="rule-form" @submit.prevent="save">
      <TextField v-model="form.name" label="Name" name="name" placeholder="Newsletters" />

      <div class="flex flex-wrap items-center gap-2 text-px-13.5">
        If
        <select v-model="form.match" :class="[select, 'h-8 w-auto']" aria-label="Match">
          <option value="all">all</option>
          <option value="any">any</option>
        </select>
        of these are true:
      </div>

      <div
        v-for="(condition, index) in form.conditions"
        :key="index"
        class="flex flex-wrap items-start gap-2"
        data-testid="rule-condition"
      >
        <select
          :value="condition.field"
          :class="[select, 'w-44']"
          aria-label="What to check"
          @change="setKind(index, ($event.target as HTMLSelectElement).value as ConditionKind)"
        >
          <option v-for="kind in CONDITION_KINDS" :key="kind" :value="kind">
            {{ FIELD_NAMES[kind] }}
          </option>
        </select>

        <template v-if="'op' in condition">
          <select v-model="condition.op" :class="[select, 'w-40']" aria-label="How to compare">
            <option v-for="op in TEXT_OPS" :key="op" :value="op">{{ OP_NAMES[op] }}</option>
          </select>
          <input
            v-model="condition.value"
            :class="[field.input, 'min-w-40 flex-1']"
            aria-label="Text"
            maxlength="500"
          />
        </template>
        <select
          v-else-if="condition.field === 'has_attachments'"
          v-model="condition.value"
          :class="[select, 'w-32']"
          aria-label="Has files"
        >
          <option :value="true">yes</option>
          <option :value="false">no</option>
        </select>
        <select
          v-else-if="condition.field === 'account'"
          v-model="condition.value"
          :class="[select, 'min-w-40 flex-1']"
          aria-label="Account"
        >
          <option v-for="a in accountChoices" :key="a.id" :value="a.id">{{ a.label }}</option>
        </select>
        <div v-else-if="condition.field === 'ai'" class="flex min-w-60 flex-1 flex-col gap-2">
          <textarea
            v-model="condition.question"
            rows="2"
            maxlength="500"
            :class="[field.input, 'h-auto py-2']"
            aria-label="Question for the AI"
            placeholder="Is this a newsletter or marketing email?"
          />
          <select v-if="aiOn" v-model="condition.model" :class="select" aria-label="Model">
            <option v-if="!downloadedModels.length" value="" disabled>
              No model downloaded yet
            </option>
            <option v-for="m in downloadedModels" :key="m.key" :value="m.key">{{ m.name }}</option>
          </select>
          <p v-if="!aiOn" :class="field.hint">
            {{
              aiElsewhere
                ? 'Only Chatter on your computer can ask this. Change it there.'
                : 'Local AI isn’t available here, so this question isn’t asked.'
            }}
            <button
              type="button"
              class="cursor-pointer font-medium text-ink underline"
              @click="emit('openAi')"
            >
              See why
            </button>
          </p>
          <p v-else :class="field.hint">
            The model answers yes or no
            {{ aiOnServer ? 'on the Chatter server' : 'on this computer' }}.
            <template v-if="aiOnServer && privateMailboxes">
              For Private mailboxes, {{ aiHere ? 'this computer' : 'Chatter on your computer' }}
              does.
            </template>
            Nothing is sent to an AI company.
            <button
              v-if="!downloadedModels.length"
              type="button"
              class="cursor-pointer font-medium text-ink underline"
              @click="emit('openAi')"
            >
              Get a model
            </button>
          </p>
        </div>

        <button
          type="button"
          class="mt-2.5 cursor-pointer text-muted hover:text-ink disabled:opacity-30"
          :disabled="form.conditions.length === 1"
          aria-label="Remove condition"
          @click="form.conditions.splice(index, 1)"
        >
          <X :size="16" />
        </button>
      </div>
      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          :class="button({ variant: 'ghost', size: 'sm' })"
          :disabled="form.conditions.length >= MAX_CONDITIONS"
          @click="addCondition"
        >
          <Plus :size="15" /> Condition
        </button>
        <button
          v-if="aiOn"
          type="button"
          :class="button({ variant: 'ghost', size: 'sm' })"
          :disabled="form.conditions.length >= MAX_CONDITIONS"
          @click="
            form.conditions.push({
              field: 'ai',
              question: '',
              model: downloadedModels[0]?.key ?? '',
            })
          "
        >
          <Sparkles :size="15" /> AI question
        </button>
      </div>

      <p class="text-px-13.5">Then:</p>
      <div
        v-for="(action, index) in form.actions"
        :key="`a${index}`"
        class="flex flex-wrap items-center gap-2"
        data-testid="rule-action"
      >
        <select
          :value="action.type"
          :class="[select, 'w-44']"
          aria-label="Action"
          @change="setAction(index, ($event.target as HTMLSelectElement).value as ActionKey)"
        >
          <option v-for="(name, key) in ACTION_NAMES" :key="key" :value="key">{{ name }}</option>
        </select>
        <select
          v-if="action.type === 'move'"
          :value="action.folder === 'custom' ? `custom:${action.customFolderId}` : action.folder"
          :class="[select, 'w-40']"
          aria-label="Folder"
          @change="setMoveTarget(index, ($event.target as HTMLSelectElement).value)"
        >
          <option v-for="f in MOVE_FOLDERS" :key="f" :value="f">{{ FOLDER_NAMES[f] }}</option>
          <option v-for="f in folderState.list" :key="`c${f.id}`" :value="`custom:${f.id}`">
            {{ f.name }}
          </option>
        </select>
        <select
          v-if="action.type === 'label'"
          v-model.number="action.labelId"
          :class="[select, 'w-40']"
          aria-label="Label"
        >
          <option v-if="!labelState.list.length" :value="0" disabled>
            Add a label first (sidebar +)
          </option>
          <option v-for="label in labelState.list" :key="label.id" :value="label.id">
            {{ label.name }}
          </option>
        </select>
        <button
          type="button"
          class="cursor-pointer text-muted hover:text-ink disabled:opacity-30"
          :disabled="form.actions.length === 1"
          aria-label="Remove action"
          @click="form.actions.splice(index, 1)"
        >
          <X :size="16" />
        </button>
      </div>
      <button
        type="button"
        :class="['self-start', button({ variant: 'ghost', size: 'sm' })]"
        :disabled="form.actions.length >= MAX_ACTIONS"
        @click="addAction"
      >
        <Plus :size="15" /> Action
      </button>

      <label class="flex items-center gap-2 text-px-13.5">
        <input v-model="form.stopProcessing" type="checkbox" :class="check" /> Don't run the rules
        below this one on matching mail
      </label>
      <label class="flex items-center gap-2 text-px-13.5">
        <input v-model="form.enabled" type="checkbox" :class="check" /> On
      </label>

      <p v-if="error" class="text-px-13.5 text-danger" role="alert">{{ error }}</p>

      <div
        v-if="preview"
        class="rounded-ui border border-line bg-paper p-3 text-px-13"
        data-testid="rule-preview"
      >
        <p class="font-medium">
          {{ preview.matches.length }} of the {{ preview.checked }} newest messages in your Inbox
          match.
        </p>
        <p v-if="preview.error" class="mt-1 text-danger">{{ preview.error }}</p>
        <ul class="mt-2 flex flex-col gap-1">
          <li v-for="m in preview.matches.slice(0, 8)" :key="m.id" class="truncate text-muted">
            <span class="text-ink">{{ m.from ? formatAddress(m.from) : '(no sender)' }}</span>
            · {{ m.subject || '(no subject)' }}
          </li>
        </ul>
      </div>

      <div class="flex flex-wrap items-center gap-3">
        <button type="submit" :class="button({ size: 'sm' })" :disabled="busy === 'save'">
          Save
        </button>
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          :disabled="busy === 'preview'"
          data-testid="rule-preview-button"
          @click="runPreview"
        >
          {{ busy === 'preview' ? 'Checking…' : 'Try on recent mail' }}
        </button>
        <button
          type="button"
          :class="button({ variant: 'ghost', size: 'sm' })"
          @click="editing = null"
        >
          Cancel
        </button>
        <button
          v-if="editing !== 'new'"
          type="button"
          :class="['ml-auto text-danger', button({ variant: 'ghost', size: 'sm' })]"
          @click="remove(editing as number)"
        >
          <Trash2 :size="15" /> Delete
        </button>
      </div>
    </form>
  </section>
</template>

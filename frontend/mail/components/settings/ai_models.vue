<script setup lang="ts">
/**
 * The local AI's models in one place, the Chatter server or this computer
 * (ai_section.vue): download, remove, and try one.
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Download, Trash2 } from '@lucide/vue'
import { ai, mail, type AiHome, type AiModel, type MessageSummary } from '~/mail/lib/mail'
import { modelsHere, readableAt, type AiInfo } from '~/mail/lib/ai_here'
import { startLocalMail } from '~/mail/lib/local_engine'
import { recheckEngine } from '~/mail/lib/sources'
import { button, field } from '~/styles'

const props = defineProps<{ home: AiHome }>()

const models = ref<AiModel[]>([])
const info = ref<AiInfo | null>(null)
/** It hasn't been used on this computer: nothing of it runs until it's turned on. */
const off = ref(false)
const busy = ref('')
let timer: ReturnType<typeof setTimeout> | undefined

async function load() {
  try {
    const data = props.home === 'here' ? await modelsHere() : await ai.models()
    off.value = !data
    if (!data) return
    info.value = data
    models.value = data.models
    clearTimeout(timer)
    if (data.models.some((m) => m.download)) timer = setTimeout(load, 1000)
  } catch (error) {
    toast.error((error as Error).message)
  }
}
onMounted(load)
onUnmounted(() => clearTimeout(timer))

async function turnOn() {
  busy.value = 'on'
  try {
    await startLocalMail()
    await recheckEngine()
    await load()
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    busy.value = ''
  }
}

async function download(model: AiModel) {
  try {
    await ai.download(model.key, props.home)
    await load()
  } catch (error) {
    toast.error((error as Error).message)
  }
}

async function remove(model: AiModel) {
  if (!window.confirm(`Remove ${model.name}? Rules that use it will skip its question.`)) return
  try {
    await ai.remove(model.key, props.home)
    await load()
  } catch (error) {
    toast.error((error as Error).message)
  }
}

const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`
function progress(model: AiModel) {
  const d = model.download!
  return d.total ? `${Math.floor((d.received / d.total) * 100)}% of ${mb(d.total)}` : mb(d.received)
}

/* Try a question on one message */
const tryModel = ref('')
const question = ref('Is this a newsletter or marketing email?')
const recent = ref<MessageSummary[]>([])
const tryMessage = ref<number | null>(null)
const answer = ref<{ answer: boolean; ms: number } | null>(null)
const downloaded = computed(() => models.value.filter((m) => m.downloaded))

async function openTry() {
  if (!recent.value.length) {
    const page = await mail.list('inbox').catch(() => null)
    const readable = page?.messages.filter((message) => readableAt(props.home, message)) ?? []
    recent.value = readable.slice(0, 20)
    tryMessage.value = recent.value[0]?.id ?? null
  }
  tryModel.value ||= downloaded.value[0]?.key ?? ''
}

async function ask() {
  if (!tryModel.value || !tryMessage.value || !question.value.trim()) return
  busy.value = 'try'
  answer.value = null
  try {
    answer.value = await ai.try(tryModel.value, question.value.trim(), tryMessage.value, props.home)
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    busy.value = ''
  }
}

/** Models worth listing: all of them, or only the ones here when none can be added. */
const shown = computed(() =>
  info.value?.downloadsAllowed ? models.value : models.value.filter((m) => m.downloaded)
)

const here = props.home === 'here'
</script>

<template>
  <div>
    <div v-if="off" class="mt-4">
      <button
        type="button"
        :class="button({ size: 'sm' })"
        :disabled="busy === 'on'"
        data-testid="ai-turn-on"
        @click="turnOn"
      >
        {{ busy === 'on' ? 'Starting…' : 'Use AI on this computer' }}
      </button>
      <p class="mt-2 text-px-12.5 text-muted">You then choose a model to download.</p>
    </div>
    <p v-else-if="!info" class="mt-4 text-sm text-muted">Loading…</p>
    <p v-else-if="!info.enabled" class="mt-4 text-px-13.5" data-testid="ai-unavailable">
      Local AI isn’t available here. Your rules still sort mail by sender, subject, words and files.
      Only the AI question is missing.
    </p>
    <template v-else>
      <p v-if="!info.runtime" class="mt-4 text-px-13.5 text-danger">
        {{
          here
            ? 'The models can’t run on this computer, so AI questions stay unanswered.'
            : 'The models can’t run where your mail is kept, so rules skip AI questions.'
        }}
      </p>
      <p v-if="!info.downloadsAllowed" class="mt-4 text-px-13.5 text-muted" data-testid="ai-ask">
        {{
          shown.length
            ? 'To add another model, ask the person who looks after your Chatter.'
            : 'There are no models yet. Ask the person who looks after your Chatter to add one.'
        }}
      </p>
      <p v-else class="mt-4 text-px-12.5 text-muted">
        The models are Qwen’s, downloaded from Hugging Face{{
          here ? ' to this computer when you press Download' : ''
        }}.
      </p>

      <ul
        v-if="shown.length"
        class="mt-2 flex flex-col divide-y divide-line"
        data-testid="ai-models"
      >
        <li v-for="model in shown" :key="model.key" class="flex items-center gap-3 py-3">
          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium">
              {{ model.name }}
              <span class="font-normal text-muted">· {{ model.size }}</span>
            </p>
            <p class="text-px-12.5 text-muted">
              {{ model.note }} Needs about {{ model.memory }} of memory.
            </p>
            <p v-if="model.download" class="mt-1 text-px-12.5">
              Downloading… {{ progress(model) }}
            </p>
            <p v-else-if="model.error" class="mt-1 text-px-12.5 text-danger">{{ model.error }}</p>
          </div>
          <span v-if="model.downloaded" class="text-px-12.5 text-muted">Downloaded</span>
          <button
            v-if="model.downloaded && info.downloadsAllowed"
            type="button"
            :class="button({ variant: 'ghost', size: 'sm' })"
            :aria-label="`Remove ${model.name}`"
            @click="remove(model)"
          >
            <Trash2 :size="15" />
          </button>
          <button
            v-else-if="!model.downloaded && !model.download && info.downloadsAllowed"
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            @click="download(model)"
          >
            <Download :size="15" /> Download
          </button>
        </li>
      </ul>

      <details v-if="downloaded.length && info.runtime" class="mt-4" @toggle="openTry">
        <summary class="cursor-pointer text-px-13.5 font-medium">Try a question</summary>
        <div class="mt-3 flex flex-col gap-3">
          <select v-model="tryModel" :class="field.input" aria-label="Model">
            <option v-for="m in downloaded" :key="m.key" :value="m.key">{{ m.name }}</option>
          </select>
          <textarea
            v-model="question"
            rows="2"
            :class="[field.input, 'h-auto py-2']"
            aria-label="Question"
          />
          <select v-model="tryMessage" :class="field.input" aria-label="Message">
            <option v-for="m in recent" :key="m.id" :value="m.id">
              {{ m.subject || '(no subject)' }}
            </option>
          </select>
          <div class="flex items-center gap-3">
            <button
              type="button"
              :class="button({ size: 'sm' })"
              :disabled="busy === 'try' || !tryMessage"
              @click="ask"
            >
              {{ busy === 'try' ? 'Thinking…' : 'Ask' }}
            </button>
            <span v-if="answer" class="text-sm">
              <strong>{{ answer.answer ? 'Yes' : 'No' }}</strong>
              <span class="text-muted"> in {{ (answer.ms / 1000).toFixed(1) }} s</span>
            </span>
          </div>
        </div>
      </details>
    </template>
  </div>
</template>

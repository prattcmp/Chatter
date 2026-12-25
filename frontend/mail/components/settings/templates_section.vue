<script setup lang="ts">
/**
 * Saved templates: messages to start from or drop into what you're
 * writing (the composer's Templates menu), like Gmail's templates and
 * Outlook's My Templates.
 */
import { onMounted, reactive, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Pencil, Plus, Trash2 } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import { ApiError } from '~/mail/lib/http'
import { templates, type Template } from '~/mail/lib/mail'
import { button, field, iconButton } from '~/styles'

const list = ref<Template[] | null>(null)
const editing = ref<number | 'new' | null>(null)
const form = reactive({ name: '', subject: '', body: '' })
const errors = ref<Record<string, string>>({})
const busy = ref(false)

onMounted(async () => {
  try {
    list.value = await templates.list()
  } catch (error) {
    list.value = []
    toast.error((error as Error).message)
  }
})

function edit(template: Template | null) {
  editing.value = template?.id ?? 'new'
  Object.assign(form, {
    name: template?.name ?? '',
    subject: template?.subject ?? '',
    body: template?.body ?? '',
  })
  errors.value = {}
}

async function save() {
  busy.value = true
  errors.value = {}
  try {
    const saved =
      editing.value === 'new'
        ? await templates.create({ ...form })
        : await templates.update(editing.value as number, { ...form })
    const others = (list.value ?? []).filter((t) => t.id !== saved.id)
    list.value = [...others, saved].sort((a, b) => a.name.localeCompare(b.name))
    editing.value = null
    toast.success('Template saved.')
  } catch (error) {
    if (error instanceof ApiError) errors.value = error.fields
    else toast.error((error as Error).message)
  } finally {
    busy.value = false
  }
}

async function remove(template: Template) {
  if (!confirm(`Delete the template “${template.name}”?`)) return
  try {
    await templates.remove(template.id)
    list.value = (list.value ?? []).filter((t) => t.id !== template.id)
  } catch (error) {
    toast.error((error as Error).message)
  }
}

const section = 'rounded-card border border-line bg-card p-6'
</script>

<template>
  <section :class="section" data-testid="templates-section">
    <div class="flex items-start justify-between gap-3">
      <div>
        <h2 class="font-semibold">Templates</h2>
        <p class="mt-1 text-px-13.5 text-muted">
          Messages you write often. Put one into a message from the Templates button when writing,
          or save what you're writing as a new one.
        </p>
      </div>
      <button
        v-if="editing === null"
        type="button"
        :class="button({ size: 'sm' })"
        data-testid="template-new"
        @click="edit(null)"
      >
        <Plus :size="14" /> New
      </button>
    </div>

    <form
      v-if="editing !== null"
      class="mt-4 flex flex-col gap-4 rounded-ui border border-line p-4"
      @submit.prevent="save"
    >
      <TextField v-model="form.name" label="Name" name="name" :error="errors.name" />
      <TextField
        v-model="form.subject"
        label="Subject (optional)"
        name="subject"
        hint="Used when the message has no subject yet."
        :error="errors.subject"
      />
      <div :class="field.wrapper">
        <label for="template-body" :class="field.label">Text</label>
        <textarea
          id="template-body"
          v-model="form.body"
          rows="6"
          :class="[field.input, 'h-auto py-2 leading-relaxed']"
          data-testid="template-body"
        />
        <p v-if="errors.body" :class="field.error">{{ errors.body }}</p>
      </div>
      <div class="flex gap-2">
        <button type="submit" :class="button({ size: 'sm' })" :disabled="busy">Save</button>
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          @click="editing = null"
        >
          Cancel
        </button>
      </div>
    </form>

    <p v-if="list === null" class="mt-4 text-px-13.5 text-muted">Loading…</p>
    <p v-else-if="!list.length && editing === null" class="mt-4 text-px-13.5 text-muted">
      No templates yet.
    </p>
    <ul v-else class="mt-4 flex flex-col divide-y divide-line">
      <li
        v-for="template in list"
        :key="template.id"
        class="flex items-center gap-3 py-2.5"
        data-testid="template-row"
      >
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium">{{ template.name }}</p>
          <p class="truncate text-px-12.5 text-muted">
            {{ template.subject || template.body.split('\n')[0] }}
          </p>
        </div>
        <button
          type="button"
          :class="iconButton"
          :aria-label="`Edit ${template.name}`"
          title="Edit"
          @click="edit(template)"
        >
          <Pencil :size="15" />
        </button>
        <button
          type="button"
          :class="iconButton"
          :aria-label="`Delete ${template.name}`"
          title="Delete"
          @click="remove(template)"
        >
          <Trash2 :size="15" />
        </button>
      </li>
    </ul>
  </section>
</template>

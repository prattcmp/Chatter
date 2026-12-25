<script setup lang="ts">
/**
 * Labels (tags): rename them, change their color, or delete them (their
 * messages stay where they are). New ones come from the sidebar's + or a
 * message's Labels menu, or here.
 */
import { onMounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Plus, Trash2 } from '@lucide/vue'
import { FLAG_COLORS, FLAG_HEX, FLAG_NAMES, type FlagColor } from '@shared/mail/flags'
import { labels as labelsApi, type Label } from '~/mail/lib/mail'
import { createLabel, labelState, loadLabels } from '~/mail/lib/labels_store'
import { button, field, iconButton } from '~/styles'

const newName = ref('')

onMounted(() => void loadLabels())

async function add() {
  const name = newName.value.trim()
  if (!name) return
  try {
    await createLabel(name.slice(0, 60))
    newName.value = ''
  } catch (error) {
    toast.error((error as Error).message)
  }
}

async function change(label: Label, changes: { name?: string; color?: FlagColor }) {
  const name = (changes.name ?? label.name).trim()
  if (!name) return
  try {
    const saved = await labelsApi.update(label.id, { name, color: changes.color ?? label.color })
    Object.assign(label, { name: saved.name, color: saved.color })
  } catch (error) {
    toast.error((error as Error).message)
    await loadLabels()
  }
}

async function remove(label: Label) {
  if (!confirm(`Delete the label “${label.name}”? Its messages stay where they are.`)) return
  try {
    await labelsApi.remove(label.id)
    await loadLabels()
  } catch (error) {
    toast.error((error as Error).message)
  }
}

const section = 'rounded-card border border-line bg-card p-6'
</script>

<template>
  <section :class="section" data-testid="labels-section">
    <h2 class="font-semibold">Labels</h2>
    <p class="mt-1 text-px-13.5 text-muted">
      Tag messages in any folder; each label lists its messages in the sidebar. Labels are kept in
      Chatter, not on your mail accounts' servers.
    </p>
    <form class="mt-4 flex gap-2" @submit.prevent="add">
      <input
        v-model="newName"
        :class="[field.input, 'flex-1']"
        placeholder="New label"
        maxlength="60"
        aria-label="New label"
        data-testid="label-name-new"
      />
      <button type="submit" :class="button({ size: 'sm' })"><Plus :size="14" /> Add</button>
    </form>
    <ul class="mt-4 flex flex-col divide-y divide-line">
      <li
        v-for="label in labelState.list"
        :key="label.id"
        class="flex items-center gap-3 py-2.5"
        data-testid="label-row"
      >
        <span class="size-3 shrink-0 rounded-full" :style="{ background: FLAG_HEX[label.color] }" />
        <input
          :value="label.name"
          class="min-w-0 flex-1 rounded-ui border border-transparent bg-transparent px-1.5 py-1 text-sm hover:border-line-2 focus:border-brand focus:outline-none"
          :aria-label="`Name of ${label.name}`"
          maxlength="60"
          @change="change(label, { name: ($event.target as HTMLInputElement).value })"
        />
        <select
          :value="label.color"
          class="h-8 cursor-pointer rounded-ui border border-line-2 bg-field px-2 text-px-13 text-ink"
          :aria-label="`Color of ${label.name}`"
          @change="
            change(label, { color: ($event.target as HTMLSelectElement).value as FlagColor })
          "
        >
          <option v-for="color in FLAG_COLORS" :key="color" :value="color">
            {{ FLAG_NAMES[color] }}
          </option>
        </select>
        <button
          type="button"
          :class="iconButton"
          :aria-label="`Delete ${label.name}`"
          title="Delete"
          @click="remove(label)"
        >
          <Trash2 :size="15" />
        </button>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
/**
 * Folders of your own: make, rename and delete them. Folders on your mail
 * accounts' servers show up here as they sync; a deleted folder's messages
 * move to Archive, and the server keeps its folder.
 */
import { onMounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Folder as FolderIcon, Plus, Trash2 } from '@lucide/vue'
import { customFolders as foldersApi, type CustomFolder } from '~/mail/lib/mail'
import { createCustomFolder, folderState, loadCustomFolders } from '~/mail/lib/folders_store'
import { button, field, iconButton } from '~/styles'

const newName = ref('')

onMounted(() => void loadCustomFolders())

async function add() {
  const name = newName.value.trim()
  if (!name) return
  try {
    await createCustomFolder(name.slice(0, 200))
    newName.value = ''
  } catch (error) {
    toast.error((error as Error).message)
  }
}

async function rename(folder: CustomFolder, name: string) {
  const trimmed = name.trim()
  if (!trimmed || trimmed === folder.name) return
  try {
    const saved = await foldersApi.rename(folder.id, trimmed)
    folder.name = saved.name
  } catch (error) {
    toast.error((error as Error).message)
    await loadCustomFolders()
  }
}

async function remove(folder: CustomFolder) {
  if (
    !confirm(
      `Delete the folder “${folder.name}”? Its messages move to Archive. Folders on your mail servers stay there.`
    )
  )
    return
  try {
    const { moved } = await foldersApi.remove(folder.id)
    toast.success(
      moved ? `Deleted. ${moved} message${moved === 1 ? '' : 's'} moved to Archive.` : 'Deleted.'
    )
    await loadCustomFolders()
  } catch (error) {
    toast.error((error as Error).message)
  }
}

const section = 'rounded-card border border-line bg-card p-6'
</script>

<template>
  <section :class="section" data-testid="folders-section">
    <h2 class="font-semibold">Folders</h2>
    <p class="mt-1 text-px-13.5 text-muted">
      Folders of your own, beside Inbox and Archive. A message is in one folder at a time. They're
      kept in step with folders of the same name on your mail accounts' servers.
    </p>
    <form class="mt-4 flex gap-2" @submit.prevent="add">
      <input
        v-model="newName"
        :class="[field.input, 'flex-1']"
        placeholder="New folder"
        maxlength="200"
        aria-label="New folder"
        data-testid="folder-name-new"
      />
      <button type="submit" :class="button({ size: 'sm' })"><Plus :size="14" /> Add</button>
    </form>
    <ul class="mt-4 flex flex-col divide-y divide-line">
      <li
        v-for="folder in folderState.list"
        :key="folder.id"
        class="flex items-center gap-3 py-2.5"
        data-testid="folder-row"
      >
        <FolderIcon :size="16" class="shrink-0 text-muted" />
        <input
          :value="folder.name"
          class="min-w-0 flex-1 rounded-ui border border-transparent bg-transparent px-1.5 py-1 text-sm hover:border-line-2 focus:border-brand focus:outline-none"
          :aria-label="`Name of ${folder.name}`"
          maxlength="200"
          @change="rename(folder, ($event.target as HTMLInputElement).value)"
        />
        <span class="text-px-12.5 text-muted">{{ folder.total }}</span>
        <button
          type="button"
          :class="iconButton"
          :aria-label="`Delete ${folder.name}`"
          title="Delete"
          @click="remove(folder)"
        >
          <Trash2 :size="15" />
        </button>
      </li>
    </ul>
  </section>
</template>

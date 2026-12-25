/**
 * Your own folders (names and counts), shared by the sidebar, the Move to
 * menus and rules. Loaded once and again whenever mail changes.
 */
import { reactive } from 'vue'
import { customFolders, type CustomFolder } from '~/mail/lib/mail'

export const folderState = reactive<{ list: CustomFolder[]; loaded: boolean }>({
  list: [],
  loaded: false,
})

export async function loadCustomFolders() {
  try {
    folderState.list = await customFolders.list()
    folderState.loaded = true
  } catch {
    // Keeps the folders it had.
  }
}

export function customFolderById(id: number | null | undefined) {
  return folderState.list.find((folder) => folder.id === id) ?? null
}

export async function createCustomFolder(name: string) {
  const folder = await customFolders.create(name)
  folderState.list = [...folderState.list, folder].sort((a, b) => a.name.localeCompare(b.name))
  return folder
}

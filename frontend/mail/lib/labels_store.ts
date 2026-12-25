/**
 * Your labels (names and colors), shared by the sidebar, the list's chips,
 * the message view and the label menus. Loaded once and again whenever
 * mail changes.
 */
import { reactive } from 'vue'
import { labels as labelsApi, type Label } from '~/mail/lib/mail'

export const labelState = reactive<{ list: Label[]; loaded: boolean }>({
  list: [],
  loaded: false,
})

export async function loadLabels() {
  try {
    labelState.list = await labelsApi.list()
    labelState.loaded = true
  } catch {
    // Keeps the labels it had.
  }
}

export function labelById(id: number) {
  return labelState.list.find((label) => label.id === id) ?? null
}

/** Makes a label (asking for its name), or returns null if they changed their mind. */
export async function createLabel(name: string, color: Label['color'] = 'blue') {
  const label = await labelsApi.create({ name, color })
  labelState.list = [...labelState.list, label].sort((a, b) => a.name.localeCompare(b.name))
  return label
}

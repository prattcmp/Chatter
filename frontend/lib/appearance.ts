/**
 * The appearance settings in shared/appearance.ts, on this device: kept in
 * localStorage and shown as data-* attributes on <html> (data-motion,
 * data-contrast, data-density, data-font, data-options), which frontend/css/app.css styles.
 * The clock setting has no attribute; formatTime() and formatDateTime()
 * read it. Other tabs follow a change.
 */
import { reactive, readonly } from 'vue'
import {
  APPEARANCE_NAMES,
  appearanceKey,
  defaultAppearance,
  hourCycleFor,
  normalizeAppearance,
  type Appearance,
  type AppearanceName,
  type AppearanceValue,
} from '@shared/appearance'

/** Shown as an attribute on <html>. */
const ATTRIBUTES: Partial<Record<AppearanceName, string>> = {
  motion: 'data-motion',
  contrast: 'data-contrast',
  density: 'data-density',
  font: 'data-font',
  options: 'data-options',
}

function saved<Name extends AppearanceName>(name: Name): AppearanceValue<Name> {
  try {
    return normalizeAppearance(name, localStorage.getItem(appearanceKey(name)))
  } catch {
    // Storage unavailable: the default.
    return normalizeAppearance(name, null)
  }
}

const state = reactive(
  Object.fromEntries(APPEARANCE_NAMES.map((name) => [name, saved(name)])) as Appearance
)

/** The current settings. */
export const appearance = readonly(state)

function apply(name: AppearanceName) {
  const attribute = ATTRIBUTES[name]
  if (attribute) document.documentElement.setAttribute(attribute, state[name])
}

/** Changes a setting, here and in every other tab, and keeps it. */
export function setAppearance<Name extends AppearanceName>(
  name: Name,
  value: AppearanceValue<Name>
) {
  const next = normalizeAppearance(name, value)
  ;(state as Record<AppearanceName, string>)[name] = next
  apply(name)
  try {
    if (next === defaultAppearance(name)) localStorage.removeItem(appearanceKey(name))
    else localStorage.setItem(appearanceKey(name), next)
  } catch {
    // Storage unavailable: it lasts until the page is reloaded.
  }
}

/** Run once before the app mounts, so the first page is drawn as picked. */
export function applySavedAppearance() {
  for (const name of APPEARANCE_NAMES) apply(name)
  window.addEventListener('storage', (event) => {
    for (const name of APPEARANCE_NAMES) {
      if (event.key !== null && event.key !== appearanceKey(name)) continue
      ;(state as Record<AppearanceName, string>)[name] = saved(name)
      apply(name)
    }
  })
}

/** A time of day ("3:05 PM" or "15:05"), on the clock picked in Settings. */
export function formatTime(date: Date) {
  return date.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: hourCycleFor(appearance.clock),
  })
}

/** A date and time ("Dec 15, 2026, 3:05 PM"), on the clock picked in Settings. */
export function formatDateTime(date: Date) {
  return date.toLocaleString([], {
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: hourCycleFor(appearance.clock),
  })
}

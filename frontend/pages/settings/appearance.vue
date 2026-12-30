<script setup lang="ts">
// Settings → Appearance. Everything here is kept on this device, not with
// the account, so a phone and a laptop can differ. The theme and text size
// are the same settings as the toggle and the Aa button in the header
// (~/lib/theme, ~/lib/text_size), so they always agree; the rest is in
// ~/lib/appearance.
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import TextSizeStepper from '~/components/text_size_stepper.vue'
import { THEME_LABELS, setTheme, theme, type Theme } from '~/lib/theme'
import { appearance, setAppearance } from '~/lib/appearance'
import { hourCycleFor, type AppearanceValue } from '@shared/appearance'
import { field } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })

type Option<T> = { value: T; label: string; hint?: string }

const THEME_HINTS: Record<Theme, string> = {
  system: "Light or dark, following this device's setting.",
  light: 'Always light.',
  dark: 'Always dark.',
}
const THEME_OPTIONS: Option<Theme>[] = (Object.keys(THEME_HINTS) as Theme[]).map((value) => ({
  value,
  label: THEME_LABELS[value],
  hint: THEME_HINTS[value],
}))

const FONT_OPTIONS: Option<AppearanceValue<'font'>>[] = [
  { value: 'lato', label: 'Lato', hint: "Chatter's own font." },
  { value: 'system', label: "This device's font", hint: 'San Francisco, Segoe UI or Roboto.' },
]

const DENSITY_OPTIONS: Option<AppearanceValue<'density'>>[] = [
  { value: 'comfortable', label: 'Comfortable', hint: 'More room around everything.' },
  { value: 'compact', label: 'Compact', hint: 'More fits on the screen.' },
]

/** 3:05 in the afternoon, as each choice shows it. */
const sample = new Date(2026, 0, 1, 15, 5)
const example = (clock: AppearanceValue<'clock'>) =>
  sample.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: hourCycleFor(clock),
  })
const CLOCK_OPTIONS: Option<AppearanceValue<'clock'>>[] = [
  {
    value: 'auto',
    label: 'Automatic',
    hint: `Your language's usual clock, like ${example('auto')}.`,
  },
  { value: '12', label: '12-hour', hint: `Like ${example('12')}.` },
  { value: '24', label: '24-hour', hint: `Like ${example('24')}.` },
]
</script>

<template>
  <Section title="Theme" description="How Chatter looks on this device.">
    <fieldset class="flex max-w-lg flex-col gap-3">
      <legend class="sr-only">Theme</legend>
      <label v-for="option in THEME_OPTIONS" :key="option.value" class="flex cursor-pointer gap-3">
        <input
          type="radio"
          name="theme"
          :value="option.value"
          :checked="theme === option.value"
          class="mt-1 accent-brand"
          :data-testid="`theme-${option.value}`"
          @change="setTheme(option.value)"
        />
        <span class="flex flex-col gap-0.5">
          <span class="text-sm font-medium">{{ option.label }}</span>
          <span :class="field.hint">{{ option.hint }}</span>
        </span>
      </label>
    </fieldset>
  </Section>

  <Section
    title="Text size"
    description="Make text larger or smaller on this device, from 80% to 150%. Spacing and layout stay as they are."
  >
    <TextSizeStepper class="max-w-[240px]" data-testid="settings-text-size" />
  </Section>

  <Section title="Font">
    <fieldset class="flex max-w-lg flex-col gap-3">
      <legend class="sr-only">Font</legend>
      <label v-for="option in FONT_OPTIONS" :key="option.value" class="flex cursor-pointer gap-3">
        <input
          type="radio"
          name="font"
          :value="option.value"
          :checked="appearance.font === option.value"
          class="mt-1 accent-brand"
          :data-testid="`font-${option.value}`"
          @change="setAppearance('font', option.value)"
        />
        <span class="flex flex-col gap-0.5">
          <span class="text-sm font-medium">{{ option.label }}</span>
          <span :class="field.hint">{{ option.hint }}</span>
        </span>
      </label>
    </fieldset>
  </Section>

  <Section
    title="Spacing"
    description="How much room there is between chats, messages, emails, folders and events."
  >
    <fieldset class="flex max-w-lg flex-col gap-3">
      <legend class="sr-only">Spacing</legend>
      <label
        v-for="option in DENSITY_OPTIONS"
        :key="option.value"
        class="flex cursor-pointer gap-3"
      >
        <input
          type="radio"
          name="density"
          :value="option.value"
          :checked="appearance.density === option.value"
          class="mt-1 accent-brand"
          :data-testid="`density-${option.value}`"
          @change="setAppearance('density', option.value)"
        />
        <span class="flex flex-col gap-0.5">
          <span class="text-sm font-medium">{{ option.label }}</span>
          <span :class="field.hint">{{ option.hint }}</span>
        </span>
      </label>
    </fieldset>
  </Section>

  <Section title="Time format" description="For message times and the chat list.">
    <fieldset class="flex max-w-lg flex-col gap-3">
      <legend class="sr-only">Time format</legend>
      <label v-for="option in CLOCK_OPTIONS" :key="option.value" class="flex cursor-pointer gap-3">
        <input
          type="radio"
          name="clock"
          :value="option.value"
          :checked="appearance.clock === option.value"
          class="mt-1 accent-brand"
          :data-testid="`clock-${option.value}`"
          @change="setAppearance('clock', option.value)"
        />
        <span class="flex flex-col gap-0.5">
          <span class="text-sm font-medium">{{ option.label }}</span>
          <span :class="field.hint">{{ option.hint }}</span>
        </span>
      </label>
    </fieldset>
  </Section>

  <Section title="Message options">
    <label class="flex max-w-lg cursor-pointer gap-3">
      <input
        type="checkbox"
        class="mt-1 accent-brand"
        :checked="appearance.options === 'hide'"
        data-testid="options-hide"
        @change="
          setAppearance('options', ($event.target as HTMLInputElement).checked ? 'hide' : 'show')
        "
      />
      <span class="flex flex-col gap-0.5">
        <span class="text-sm font-medium">Hide the options button</span>
        <span :class="field.hint"
          >The … button next to each message shows only when you point at the message. On a touch
          screen, tap the message to see its options.</span
        >
      </span>
    </label>
  </Section>

  <Section
    title="Accessibility"
    description="When these are off, Chatter follows the matching settings on this device."
  >
    <div class="flex max-w-lg flex-col gap-3">
      <label class="flex cursor-pointer gap-3">
        <input
          type="checkbox"
          class="mt-1 accent-brand"
          :checked="appearance.motion === 'reduce'"
          data-testid="motion-reduce"
          @change="
            setAppearance(
              'motion',
              ($event.target as HTMLInputElement).checked ? 'reduce' : 'system'
            )
          "
        />
        <span class="flex flex-col gap-0.5">
          <span class="text-sm font-medium">Reduce motion</span>
          <span :class="field.hint">Turns off animations and sliding transitions.</span>
        </span>
      </label>
      <label class="flex cursor-pointer gap-3">
        <input
          type="checkbox"
          class="mt-1 accent-brand"
          :checked="appearance.contrast === 'more'"
          data-testid="contrast-more"
          @change="
            setAppearance(
              'contrast',
              ($event.target as HTMLInputElement).checked ? 'more' : 'system'
            )
          "
        />
        <span class="flex flex-col gap-0.5">
          <span class="text-sm font-medium">Increase contrast</span>
          <span :class="field.hint">Darker secondary text and stronger borders.</span>
        </span>
      </label>
    </div>
  </Section>
</template>

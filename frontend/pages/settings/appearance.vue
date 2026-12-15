<script setup lang="ts">
// Settings → Appearance: the theme and text size. Both are kept on this
// device, like the toggle and the Aa button in the header, which change the
// same settings (~/lib/theme, ~/lib/text_size), so they always agree.
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import TextSizeStepper from '~/components/text_size_stepper.vue'
import { THEME_LABELS, setTheme, theme, type Theme } from '~/lib/theme'
import { field } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })

const THEME_HINTS: Record<Theme, string> = {
  system: "Light or dark, following this device's setting.",
  light: 'Always light.',
  dark: 'Always dark.',
}
const THEME_OPTIONS = (Object.keys(THEME_HINTS) as Theme[]).map((value) => ({
  value,
  label: THEME_LABELS[value],
  hint: THEME_HINTS[value],
}))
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
</template>

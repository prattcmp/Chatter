<script setup lang="ts">
/**
 * A link's preview, as its sender's device made it. The picture is inside
 * the message, so showing it contacts nobody. The site shown is the link's
 * own host (in punycode for look-alike names), never a name the sender chose.
 */
import { computed } from 'vue'
import { Link } from '@lucide/vue'
import { type LinkPreview, linkHref } from '@shared/chat/links'
import { imageDataUrl, safeHref } from '@shared/safe_url'

const props = defineProps<{ preview: LinkPreview; compact?: boolean }>()

const href = computed(() => safeHref(linkHref(props.preview.url)))
const host = computed(() => (href.value ? new URL(href.value).hostname.replace(/^www\./, '') : ''))
const thumb = computed(() => props.preview.thumb && imageDataUrl('image/jpeg', props.preview.thumb))
</script>

<template>
  <component
    :is="href && !compact ? 'a' : 'div'"
    :href="compact ? undefined : href"
    :target="compact ? undefined : '_blank'"
    :rel="compact ? undefined : 'noopener noreferrer nofollow'"
    :referrerpolicy="compact ? undefined : 'no-referrer'"
    :class="[
      'block overflow-hidden rounded-[16px] border border-line bg-card text-ink',
      compact
        ? 'flex items-center gap-3'
        : 'w-[300px] max-w-full transition-colors duration-150 hover:bg-field focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:outline-none',
    ]"
    data-testid="link-preview"
  >
    <img
      v-if="thumb"
      :src="thumb"
      alt=""
      :class="compact ? 'size-12 shrink-0 object-cover' : 'aspect-[1.91/1] w-full object-cover'"
    />
    <span
      v-else-if="compact"
      class="grid size-12 shrink-0 place-items-center bg-field text-subtle"
      aria-hidden="true"
    >
      <Link :size="16" />
    </span>
    <span :class="['flex min-w-0 flex-col gap-0.5', compact ? 'py-1.5 pr-2' : 'px-3.5 py-2.5']">
      <span class="line-clamp-2 text-px-13.5 leading-snug font-medium">{{ preview.title }}</span>
      <span class="truncate text-px-12 text-muted">{{ host }}</span>
    </span>
  </component>
</template>

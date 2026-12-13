<script setup lang="ts" generic="Route extends Parameters<typeof urlFor>[0]">
/**
 * A link that marks itself with `aria-current="page"` when the current URL
 * matches its route. By default nested URLs count as a match, so a
 * "Settings" link stays active on "/settings/security". Pass `exact` to
 * only match the route itself. It takes the props of a route `Link`, so
 * `params` is checked against the route.
 */
import { computed, useAttrs } from 'vue'
import { urlFor } from '~/client'
import { useRoute } from 'vue-router'
import { Link } from '~/components/navigation'

defineOptions({ inheritAttrs: false })

/** Other Link props, such as `params`, arrive as attributes. */
const props = defineProps<{ route: Route; exact?: boolean }>()

const attrs = useAttrs()
const current = useRoute()

/**
 * Inside this generic component TypeScript can't tie `params` to `route`,
 * so the call is cast. Each caller's props are still checked against its
 * route.
 */
const href = computed(() =>
  (urlFor as (route: string, params?: unknown) => string)(props.route, attrs.params)
)
const linkAttrs = computed(() => {
  const rest = { ...attrs }
  delete rest.params
  return rest
})
const isActive = computed(() => {
  const path = current.path
  return props.exact
    ? path === href.value
    : path === href.value || path.startsWith(`${href.value}/`)
})
</script>

<template>
  <Link v-bind="linkAttrs" :href="href" :aria-current="isActive ? 'page' : undefined">
    <slot />
  </Link>
</template>

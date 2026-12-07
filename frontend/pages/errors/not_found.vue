<script setup lang="ts">
import MarketingLayout from '~/layouts/marketing.vue'
import { prose } from '~/styles'

defineOptions({ layout: MarketingLayout })
</script>

<template>
  <div :class="prose.screen">
    <article :class="prose.card">
      <div :class="prose.top">
        <span :class="[prose.status, 'text-subtle']"> <span :class="prose.dot" /> 404 </span>
      </div>
      <div :class="prose.lead">
        <span>Not found.</span>
        <em>That route hasn't been built yet.</em>
      </div>
      <p :class="prose.paragraph">
        The page you tried to reach doesn't exist. Check the URL or head back home.
      </p>
    </article>
  </div>
</template>

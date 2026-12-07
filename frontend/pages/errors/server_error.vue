<script setup lang="ts">
import MarketingLayout from '~/layouts/marketing.vue'
import { button, prose } from '~/styles'

defineOptions({ layout: MarketingLayout })

const reload = () => window.location.reload()
</script>

<template>
  <div :class="prose.screen">
    <article :class="prose.card">
      <div :class="prose.top">
        <span :class="[prose.status, 'text-danger']"> <span :class="prose.dot" /> 500 </span>
      </div>
      <div :class="prose.lead">
        <span>Something broke.</span>
        <em>The server hit an unexpected error.</em>
      </div>
      <p :class="prose.paragraph">Try again in a moment. Your messages and keys are safe.</p>
      <button type="button" :class="['mt-5 mb-4', button()]" @click="reload">Try again</button>
    </article>
  </div>
</template>

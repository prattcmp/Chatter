<script setup lang="ts">
import MarketingLayout from '~/layouts/marketing.vue'
import { retryPage } from '~/router'
import { button, prose } from '~/styles'

defineOptions({ layout: MarketingLayout })
</script>

<template>
  <div :class="prose.screen">
    <article :class="prose.card">
      <div :class="prose.top">
        <span :class="[prose.status, 'text-subtle']"> <span :class="prose.dot" /> Offline </span>
      </div>
      <div :class="prose.lead">
        <span>Can't reach Chatter.</span>
        <em>This page needs a connection.</em>
      </div>
      <p :class="prose.paragraph">
        Check your connection and try again. Your chats still open without one.
      </p>
      <button type="button" :class="['mt-5 mb-4', button()]" @click="retryPage">Try again</button>
    </article>
  </div>
</template>

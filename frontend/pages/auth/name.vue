<script setup lang="ts">
// /start: the name, asked once per account. With auth disabled it creates the
// default account; with auth enabled it follows the first sign-in (prefilled
// from a social provider when available).
import AuthLayout from '~/layouts/auth.vue'
import { Form } from '~/components/navigation'

import { auth, button, field } from '~/styles'

defineOptions({ layout: AuthLayout })
defineProps<{ fullName: string }>()
</script>

<template>
  <h1 :class="auth.title">What should we call you?</h1>
  <p :class="auth.subtitle">Type in your full name to get started.</p>

  <Form v-slot="{ processing, errors }" route="start.store">
    <div :class="auth.form">
      <div :class="field.wrapper">
        <label :class="field.label" for="fullName">Name</label>
        <input
          id="fullName"
          name="fullName"
          type="text"
          :class="field.input"
          autocomplete="name"
          placeholder="Jerome Doe"
          :value="fullName"
          autofocus
          :aria-invalid="errors.fullName ? 'true' : 'false'"
        />
        <span v-if="errors.fullName" :class="field.error">{{ errors.fullName }}</span>
      </div>

      <button type="submit" :class="['mt-1', button({ block: true })]" :disabled="processing">
        {{ processing ? 'One moment…' : 'Continue' }}
      </button>
    </div>
  </Form>
</template>

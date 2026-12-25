<script setup lang="ts">
import { watch } from 'vue'
import { useRoute } from 'vue-router'
import { flash } from '~/lib/flash'
import { button } from '~/styles'
import { toast, Toaster } from 'vue-sonner'
import { CircleAlert, CircleCheck } from '@lucide/vue'

const route = useRoute()

/** Sonner renders the toasts; these classes style each part. */
const toastClasses = {
  toast:
    'flex w-full flex-row items-start gap-3 rounded-card border border-line-2 bg-card px-[18px] py-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_10px_30px_-12px_rgba(10,10,11,0.18)] dark:shadow-[0_10px_30px_-12px_rgba(0,0,0,0.6)]',
  icon: 'mt-px inline-flex size-[18px] items-center justify-center',
  content: 'flex min-w-0 flex-1 flex-col gap-1',
  title: 'text-px-14.5 leading-[1.35] font-semibold tracking-[-0.005em] text-ink',
  description: 'text-px-13.5 leading-normal text-muted',
  success: '[&_[data-icon]]:text-ok',
  error: '[&_[data-icon]]:text-danger',
  actionButton: button({ size: 'sm' }),
}

/**
 * The last page's toast goes when the page changes, except one that came
 * with the reply that led here (it arrives just before the page changes).
 * Others stay for their time: "Undo" on a sent email has to outlive the
 * page it was sent from.
 */
let fresh = false
watch(
  () => route.path,
  () => {
    if (fresh) fresh = false
    else toast.dismiss('flash')
  }
)

watch(
  flash,
  (message) => {
    fresh = !!(message.error || message.success)
    if (message.error) toast.error(message.error, { id: 'flash' })
    if (message.success) toast.success(message.success, { id: 'flash' })
  },
  { immediate: true, flush: 'post' }
)
</script>

<template>
  <Toaster
    position="top-center"
    class="font-sans [--width:400px]"
    :toast-options="{ unstyled: true, classes: toastClasses }"
  >
    <template #success-icon>
      <CircleCheck :size="18" :stroke-width="1.8" />
    </template>
    <template #error-icon>
      <CircleAlert :size="18" :stroke-width="1.8" />
    </template>
  </Toaster>
</template>

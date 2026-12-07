<script setup lang="ts">
import { watch } from 'vue'
import { usePage } from '@inertiajs/vue3'
import { toast, Toaster } from 'vue-sonner'
import { CircleAlert, CircleCheck } from '@lucide/vue'

const page = usePage()

/** Sonner renders the toasts; these classes style each part. */
const toastClasses = {
  toast:
    'flex w-full flex-row items-start gap-3 rounded-card border border-line-2 bg-card px-[18px] py-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_10px_30px_-12px_rgba(10,10,11,0.18)] dark:shadow-[0_10px_30px_-12px_rgba(0,0,0,0.6)]',
  icon: 'mt-px inline-flex size-[18px] items-center justify-center',
  content: 'flex min-w-0 flex-1 flex-col gap-1',
  title: 'text-[14.5px] leading-[1.35] font-semibold tracking-[-0.005em] text-ink',
  description: 'text-[13.5px] leading-normal text-muted',
  success: '[&_[data-icon]]:text-ok',
  error: '[&_[data-icon]]:text-danger',
}

watch(
  () => page.url,
  () => toast.dismiss()
)

watch(
  () => page.flash,
  (flash) => {
    if (flash.error) toast.error(flash.error, { id: 'flash' })
    if (flash.success) toast.success(flash.success, { id: 'flash' })
  },
  { immediate: true }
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

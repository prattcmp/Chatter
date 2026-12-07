import { computed, ref } from 'vue'
import { router, usePage } from '@inertiajs/vue3'

type Errors = Record<string, string>

/**
 * Submits a form whose request body has to be computed first (Argon2id key
 * derivation and a signature take a moment), with the same error display as
 * Inertia forms: server errors come back in the `errors` page prop, and
 * checks done in the browser (length, confirmation) show the same way.
 */
export function usePasswordForm() {
  const page = usePage()
  const processing = ref(false)
  const local = ref<Errors>({})
  const errors = computed<Errors>(() => ({
    ...((page.props.errors as Errors | undefined) ?? {}),
    ...local.value,
  }))

  async function submit(
    url: string,
    build: () => Promise<Record<string, unknown> | Errors | null>,
    options: { onSuccess?: () => void; check?: () => Partial<Errors> | null } = {}
  ) {
    if (processing.value) return
    local.value = (options.check?.() ?? {}) as Errors
    if (Object.keys(local.value).length) return
    processing.value = true
    try {
      const data = await build()
      if (!data) return
      router.post(url, data as Record<string, any>, {
        preserveScroll: true,
        onSuccess: () => options.onSuccess?.(),
        onFinish: () => {
          processing.value = false
        },
      })
    } catch (error) {
      local.value = { password: error instanceof Error ? error.message : 'Something went wrong' }
      processing.value = false
    }
  }

  return { processing, errors, submit }
}

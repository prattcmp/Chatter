import { computed, ref } from 'vue'
import { send } from '~/components/navigation'
import { refreshPageProps } from '~/router'

type Errors = Record<string, string>

/**
 * Submits a form whose request body has to be computed first (Argon2id key
 * derivation and a signature take a moment), with the same error display as
 * `<Form>`: server field errors and checks done in the browser (length,
 * confirmation) show the same way. `build` has to read the page's challenge
 * each time, since a refused try gets a new one.
 */
export function usePasswordForm() {
  const processing = ref(false)
  const server = ref<Errors>({})
  const local = ref<Errors>({})
  const errors = computed<Errors>(() => ({ ...server.value, ...local.value }))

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
      server.value = {}
      const result = await send('POST', url, data)
      if (result.ok) {
        options.onSuccess?.()
      } else {
        server.value = result.errors
        // Any try uses up the page's challenge, a wrong password's too.
        await refreshPageProps()
      }
    } catch (error) {
      local.value = { password: error instanceof Error ? error.message : 'Something went wrong' }
    } finally {
      processing.value = false
    }
  }

  return { processing, errors, submit }
}

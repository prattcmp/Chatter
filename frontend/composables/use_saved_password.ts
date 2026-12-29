/**
 * The password saved in the iPhone's Keychain, for forms that ask for it.
 * In a browser `offered` and `saved` stay false, so nothing shows.
 */
import { onMounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import { savedPassword } from '~/lib/secure_store'

export function useSavedPassword(passwordId: () => string | undefined) {
  /** Whether this iPhone can save a password (it needs a passcode). */
  const offered = ref(false)
  const saved = ref(false)
  /** The "Save password on this iPhone" checkbox. */
  const wanted = ref(false)

  async function check() {
    const id = passwordId()
    if (!id) {
      offered.value = saved.value = false
      return
    }
    const status = await savedPassword(id).status()
    // Asked about another one meanwhile (the sign-in page, while typing it).
    if (passwordId() !== id) return
    offered.value = status.available
    saved.value = status.saved
  }
  onMounted(check)

  async function save(password: string) {
    try {
      await savedPassword(passwordId()!).save(password)
      saved.value = true
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  /** Call once the password is known to be right. */
  async function saveIfWanted(password: string) {
    if (offered.value && wanted.value) await save(password)
  }

  /** Null if Face ID was dismissed or the Keychain failed. */
  async function read() {
    try {
      return await savedPassword(passwordId()!).read()
    } catch (error) {
      toast.error((error as Error).message)
      return null
    }
  }

  async function remove() {
    await savedPassword(passwordId()!).remove()
    saved.value = false
  }

  return { offered, saved, wanted, check, save, saveIfWanted, read, remove }
}

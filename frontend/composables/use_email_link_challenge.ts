import { onMounted, ref } from 'vue'
import { emailLinkChallenge, emailLinkPort } from '~/lib/desktop'

/**
 * For forms that email a sign-in link: in the desktop app, the challenge
 * that lets the link, opened in the browser, sign this app in too (sent as
 * a hidden app_challenge field), and the port it comes back on if it needs
 * one (app_handback). Empty elsewhere, and then not sent.
 */
export function useEmailLinkChallenge() {
  const appChallenge = ref('')
  const appHandback = ref<number | null>(null)
  onMounted(async () => {
    appHandback.value = await emailLinkPort()
    appChallenge.value = await emailLinkChallenge()
  })
  return { appChallenge, appHandback }
}

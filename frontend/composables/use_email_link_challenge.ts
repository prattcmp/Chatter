import { onMounted, ref } from 'vue'
import { emailLinkChallenge } from '~/lib/desktop'

/**
 * For forms that email a sign-in link: in the desktop app, the challenge
 * that lets the link, opened in the browser, sign this app in too (sent as
 * a hidden app_challenge field). Empty elsewhere, and then not sent.
 */
export function useEmailLinkChallenge() {
  const challenge = ref('')
  onMounted(async () => {
    challenge.value = await emailLinkChallenge()
  })
  return challenge
}

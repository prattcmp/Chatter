/**
 * What the Email and Calendar tabs keep on this device about an account,
 * deleted when it signs out here, and the number on the iPhone app's icon.
 * (The chats' keys and copies are use_e2ee.ts's.)
 */
import { clearIconBadge } from '~/lib/native'

export async function forgetAreaData() {
  const { forgetSearch } = await import('~/mail/lib/local_search')
  await forgetSearch()
  const { forgetReadyMail } = await import('~/mail/lib/ready_mail')
  await forgetReadyMail()
  clearIconBadge()
  const { forgetStore } = await import('~/calendar/lib/store')
  await forgetStore()
}

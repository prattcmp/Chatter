/**
 * What the Email and Calendar tabs keep on this device about an account,
 * deleted when it signs out here. (The chats' keys and copies are
 * use_e2ee.ts's.)
 */
export async function forgetAreaData() {
  const { clearLocalSearch } = await import('~/mail/lib/local_search')
  await clearLocalSearch()
  const { forgetReadyMail } = await import('~/mail/lib/ready_mail')
  await forgetReadyMail()
  const { forgetStore } = await import('~/calendar/lib/store')
  await forgetStore()
}

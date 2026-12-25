/**
 * What the Email tab keeps on this device about an account, deleted
 * when it signs out here. (The chats' keys and copies are use_e2ee.ts's.)
 */
export async function forgetAreaData() {
  const { clearLocalSearch } = await import('~/mail/lib/local_search')
  await clearLocalSearch()
}

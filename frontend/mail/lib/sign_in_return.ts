/**
 * The website, back from Gmail's or Microsoft's sign-in page after the whole
 * tab went there, because its window was blocked (lib/website_mail.ts). The
 * page started over: what the sign-in was for is done now, as it would have
 * been where it was asked.
 */
import { toast } from 'vue-sonner'
import { type Resume, type SignedIn, allowVacationHere, sentence } from '~/mail/lib/device_mail'
import { takeSignInReturn } from '~/mail/lib/website_mail'

/** Once the Email tab knows the website's apps and the person's mailboxes. Never throws. */
export async function finishSignInReturn(after: () => Promise<unknown>) {
  const back = await takeSignInReturn().catch(() => null)
  if (!back) return
  try {
    if (back.problem) throw new Error(sentence(back.problem))
    // The person said no on the provider's page.
    if (!back.ticket) return
    const how: SignedIn = { provider: back.provider, ticket: back.ticket, address: back.address }
    const resume = JSON.parse(back.resume) as Resume
    const { accounts } = await import('~/mail/lib/mail')
    const who = back.address ?? 'The mailbox'
    if (resume.kind === 'add') {
      if ((await accounts.addHere(how, resume.form)) !== null) toast.success(`${who} is added.`)
    } else if (resume.kind === 'again') {
      if (await accounts.signInHere(resume.account, how)) toast.success(`${who} is signed in here.`)
    } else if (await allowVacationHere(resume.id, back.provider, resume.address, how)) {
      toast.success('Chatter can change your vacation reply now.')
    }
    await after()
  } catch (error) {
    toast.error((error as Error).message)
  }
}

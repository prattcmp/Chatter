/**
 * What the server does for other mail by reading it, done on the device for a
 * mailbox that only devices fetch (the server refuses to open its mail, even
 * with keys): answering an invite, unsubscribing, the .eml file.
 */
import { inviteReply, type InviteAnswer } from '@shared/mail/ical'
import type { OutgoingDraft } from '@shared/mail/device/jobs'
import { writeMessage } from '@shared/mail/device/write_message'
import { inviteIn, shownInside } from '@shared/mail/present'
import { parseListUnsubscribe } from '@shared/mail/unsubscribe'
import { randomBytes, toB64, utf8 } from '@shared/e2ee/bytes'
import { appState as app } from '~/lib/app_state'
import { appState } from '~/mail/lib/app_state'
import { sendHere, signedInHere } from '~/mail/lib/device_mail'
import { api } from '~/mail/lib/http'
import { openedFileContent, openedParts } from '~/mail/lib/sealed'

const ANSWERED: Record<InviteAnswer, string> = {
  accepted: 'Accepted',
  tentative: 'Tentatively accepted',
  declined: 'Declined',
}

/** Sends something Chatter writes itself, from the mailbox a message came to. No copy is kept. */
async function sendFrom(
  id: number | null,
  message: Pick<OutgoingDraft, 'to' | 'subject' | 'text' | 'inReplyTo' | 'files'>
) {
  const account = appState.mail?.accounts.find((one) => one.id === id)
  if (!account?.emailAddress || !signedInHere(account.id)) {
    throw new Error(
      `${account?.label ?? 'That mailbox'} isn’t signed in on this device. Sign in to it in Settings → Email → Accounts.`
    )
  }
  const { textToHtml } = await import('@shared/mail/message_html')
  const outcome = await sendHere(
    account.id,
    {
      from: {
        name: account.displayName || app.user?.fullName || '',
        address: account.emailAddress,
      },
      cc: [],
      bcc: [],
      references: message.inReplyTo,
      html: textToHtml(message.text),
      ...message,
    },
    null
  )
  if ('problem' in outcome) throw new Error(outcome.problem)
}

const me = () =>
  new Set(appState.mail?.accounts.flatMap((one) => one.emailAddress?.toLowerCase() ?? []))

export async function answerInvite(id: number, answer: InviteAnswer) {
  const message = await openedParts(id)
  const files = await Promise.all(
    message.files.map(async (file) => ({
      ...file,
      content: shownInside(message.files).includes(file) ? await openedFileContent(file) : null,
    }))
  )
  const invite = inviteIn(message.folder, files, null)
  if (!invite || invite.method !== 'REQUEST' || !invite.organizer) {
    throw new Error('This message has no invite to answer.')
  }
  const mine = me()
  const account = appState.mail?.accounts.find((one) => one.id === message.mailAccountId)
  const attendee = invite.attendees.find((one) => mine.has(one.address)) ?? {
    name: account?.displayName || app.user?.fullName || '',
    address: account?.emailAddress?.toLowerCase() ?? '',
  }
  const verb = ANSWERED[answer]
  const reply = inviteReply(invite, attendee, answer)
  await sendFrom(message.mailAccountId, {
    to: [invite.organizer],
    subject: `${verb}: ${invite.summary || message.head.subject}`,
    text: `${attendee.name || attendee.address} ${verb.toLowerCase()} this invitation.`,
    inReplyTo: message.body.messageId,
    files: [
      {
        filename: 'invite.ics',
        contentType: 'text/calendar; charset=utf-8; method=REPLY',
        contentId: null,
        content: btoa(String.fromCharCode(...utf8(reply))),
      },
    ],
  })
  return api.put<{ response: string }>(`/api/mail/messages/${id}/invite-response`, {
    response: answer,
  })
}

/** By mail: a list's website is opened instead (it's what the message offers here). */
export async function leaveList(id: number) {
  const message = await openedParts(id)
  const { email } = parseListUnsubscribe(message.body.listUnsubscribe)
  if (!email) throw new Error('This message has no way to unsubscribe by mail.')
  await sendFrom(message.mailAccountId, {
    to: [{ name: '', address: email.address }],
    subject: email.subject,
    text: email.body || 'unsubscribe',
    inReplyTo: null,
    files: [],
  })
  return { method: 'email' as const, done: true, to: email.address }
}

/** A message as a file other mail apps open, made from its parts. */
export async function emlFile(id: number) {
  const { head, text, body, files, date } = await openedParts(id)
  const { textToHtml } = await import('@shared/mail/message_html')
  const raw = writeMessage(
    {
      from: head.from ?? { name: '', address: '' },
      to: head.to,
      cc: head.cc,
      replyTo: body.replyTo,
      subject: head.subject,
      text: text.text,
      html: body.html ?? textToHtml(text.text),
      messageId: body.messageId ?? '',
      inReplyTo: body.inReplyTo,
      references: body.references,
      date: new Date(date),
      files: await Promise.all(
        files.map(async ({ item, id: fileId, size: _size, ...file }) => ({
          ...file,
          content: await openedFileContent({ id: fileId, item }),
        }))
      ),
    },
    () => toB64(randomBytes(18))
  )
  return new Blob([raw as Uint8Array<ArrayBuffer>], { type: 'message/rfc822' })
}

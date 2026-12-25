/**
 * After Send: the message waits a few seconds in Scheduled (Settings → Undo
 * send), with a notice whose Undo button calls it back into Drafts. Once
 * it should have gone, the app checks: a send that failed is back in
 * Drafts with the reason, and says so.
 */
import { toast } from 'vue-sonner'
import { ApiError } from '~/mail/lib/http'
import { mail, type FullMessage } from '~/mail/lib/mail'
import { announceChange } from '~/mail/lib/windows'
import { whenLabel } from '~/mail/lib/when'

/** Shows the Undo notice for `seconds`; `onUndone` gets the draft back. */
export function offerUndo(id: number, seconds: number, onUndone: (draft: FullMessage) => void) {
  let undone = false
  // A notice of its own each time (a message can be undone and sent again).
  const notice = `send-${id}-${Date.now()}`
  toast('Sending…', {
    id: notice,
    duration: seconds * 1000,
    action: {
      label: 'Undo',
      onClick: async () => {
        try {
          const draft = await mail.cancelSend(id)
          undone = true
          announceChange({ draftId: id })
          toast.success('Not sent. It’s back in Drafts.', { id: notice })
          onUndone(draft)
        } catch (error) {
          const late = error instanceof ApiError && error.status === 409
          toast.error(late ? 'Too late: it has already gone.' : (error as Error).message, {
            id: notice,
          })
        }
      },
    },
  })
  setTimeout(
    () => {
      if (!undone) void checkSent(id, 0, notice)
    },
    seconds * 1000 + 2500
  )
}

/** Says whether a scheduled send went out, once it should have. */
export async function checkSent(id: number, attempt: number, notice = `send-${id}`) {
  try {
    const message = await mail.show(id)
    if (message.folder === 'sent') {
      toast.dismiss(notice)
      toast.success('Sent')
      announceChange()
    } else if (message.folder === 'drafts' && message.sendError) {
      toast.dismiss(notice)
      toast.error('Not sent', { description: message.sendError })
      announceChange()
    } else if (message.folder === 'scheduled' && attempt < 5) {
      setTimeout(() => void checkSent(id, attempt + 1, notice), 3000)
    }
  } catch {
    // Can't tell from here; the folders show where it is.
  }
}

export function scheduledNotice(at: Date) {
  toast.success(`Scheduled for ${whenLabel(at)}`, {
    description: 'It waits in Scheduled until then.',
  })
}

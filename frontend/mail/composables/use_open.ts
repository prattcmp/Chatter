/**
 * Opening a message or the composer, in the main window's pane or a window
 * of its own, following Settings → "Open messages in" unless told where.
 */
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import type { Folder } from '@shared/mail/folders'
import { mail, type MessageSummary, type ReplyMode } from '~/mail/lib/mail'
import {
  announceChange,
  mainPaths,
  openSeparateWindow,
  prefersSeparateWindow,
  windowKeys,
  windowPaths,
} from '~/mail/lib/windows'
import { listWith } from '~/mail/lib/app_state'
import { loadCounts, patchListed } from '~/mail/lib/mailbox_store'

export type Where = 'main' | 'window'

export function useOpen() {
  const router = useRouter()
  const route = useRoute()
  const inWindow = () => Boolean(route.meta.window)
  const currentFolder = (): Folder => (route.params.folder as Folder | undefined) ?? 'inbox'

  function separate(where?: Where) {
    return where ? where === 'window' : prefersSeparateWindow()
  }

  async function openMessage(message: MessageSummary, where?: Where) {
    if (message.folder === 'drafts') return openDraft(message.id, where)
    if (separate(where)) {
      const opened = await openSeparateWindow(
        windowPaths.message(message.id),
        windowKeys.message(message.id)
      )
      if (opened) {
        // The window marks it read on the server; show that here too.
        if (!message.isRead) {
          patchListed({ ...message, isRead: true })
          setTimeout(() => void loadCounts(), 1500)
        }
        return
      }
      if (where === 'window') toast.error('Your browser blocked the new window, so it opened here.')
    }
    // In a label's or a mailbox's list, the message opens beside that list.
    const list = String(route.params.folder ?? '')
    await router.push(
      mainPaths.message(
        /^(label|folder|account)-/.test(list) ? list : listWith(message),
        message.id
      )
    )
  }

  /** The composer for a draft (or a new message when `draftId` is null). */
  async function openDraft(draftId: number | null, where?: Where) {
    if (inWindow() && !where) {
      await router.replace(windowPaths.compose(draftId))
      return
    }
    if (separate(where)) {
      const opened = await openSeparateWindow(
        windowPaths.compose(draftId),
        windowKeys.compose(draftId)
      )
      if (opened) return
      if (where === 'window') toast.error('Your browser blocked the new window, so it opened here.')
    }
    const folder = currentFolder()
    await router.push(
      mainPaths.compose(draftId ? 'drafts' : folder === 'drafts' ? 'drafts' : folder, draftId)
    )
  }

  /** Starts a reply or forward as a draft, then opens it to write. */
  async function reply(messageId: number, mode: ReplyMode) {
    try {
      const draft = await mail.createDraft({ replyTo: messageId, mode })
      announceChange()
      await openDraft(draft.id)
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  return { openMessage, openDraft, reply, inWindow }
}

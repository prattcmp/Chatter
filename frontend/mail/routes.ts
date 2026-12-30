/**
 * The Email tab's pages. The mail view is one page (folders, list, pane)
 * whose pane shows a message or the composer; the same two panes also open
 * on their own under /mail/window, for separate windows (lib/windows.ts).
 *
 * They load their own data (`own`, see router.ts), so moving between
 * messages never waits on the page or draws the list again.
 */
import type { RouteRecordRaw } from 'vue-router'
import { LIST_PATTERN, MESSAGE_ID_PATTERN, listAt } from '@shared/mail/folders'
import { lastPlaceOf } from '~/lib/areas'
import { ensureAppState } from '~/mail/lib/app_state'
import { mainPaths } from '~/mail/lib/windows'

declare module 'vue-router' {
  interface RouteMeta {
    /** A separate message window: no header, no folders, no list. */
    window?: boolean
  }
}

const MessagePane = () => import('~/mail/pages/message.vue')
const ComposePane = () => import('~/mail/pages/compose.vue')

export const mailRoutes: RouteRecordRaw[] = [
  { path: '/mail', redirect: '/mail/inbox' },
  {
    // The composer beside whichever folder is open (or was last), so sending
    // or closing what's written leaves that folder as it was.
    path: `/mail/compose/:draftId(${MESSAGE_ID_PATTERN})?`,
    redirect: ({ params }) => {
      const folder = listAt(lastPlaceOf('email') ?? '') ?? 'inbox'
      return mainPaths.compose(Number(params.draftId) || null, folder)
    },
  },
  {
    // A folder, one of your own, a label's messages (/mail/label-12), or a mailbox's own Inbox.
    path: `/mail/:folder(${LIST_PATTERN})`,
    component: () => import('~/mail/layouts/mail.vue'),
    meta: { own: true },
    beforeEnter: ensureAppState,
    children: [
      { path: '', name: 'folder', component: () => import('~/mail/pages/empty.vue') },
      { path: `compose/:draftId(${MESSAGE_ID_PATTERN})?`, name: 'compose', component: ComposePane },
      { path: `:id(${MESSAGE_ID_PATTERN})`, name: 'message', component: MessagePane },
    ],
  },
  {
    path: '/mail/window',
    component: () => import('~/mail/layouts/window.vue'),
    meta: { own: true, window: true },
    beforeEnter: ensureAppState,
    children: [
      {
        path: `compose/:draftId(${MESSAGE_ID_PATTERN})?`,
        name: 'window-compose',
        component: ComposePane,
      },
      {
        path: `messages/:id(${MESSAGE_ID_PATTERN})`,
        name: 'window-message',
        component: MessagePane,
      },
    ],
  },
  {
    path: '/settings/email/:tab(accounts|rules|labels|templates|ai)?',
    component: () => import('~/mail/pages/settings.vue'),
    meta: { own: true },
    beforeEnter: ensureAppState,
  },
]

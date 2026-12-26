/*
|--------------------------------------------------------------------------
| Routes of the Email tab
|--------------------------------------------------------------------------
|
| Its data is JSON under /api/mail, for the website and the apps alike. The
| pages are the app's own (frontend/mail/routes.ts): the server is only
| asked for one while signed out, so signing in can come back to it.
|
*/

import { middleware } from '#start/kernel'
import {
  mailAccountThrottle,
  mailCourierThrottle,
  mailReadyThrottle,
  mailSyncThrottle,
  mailTunnelThrottle,
} from '#start/limiter'
import { controllers } from '#generated/controllers'
import router from '@adonisjs/core/services/router'

// What an iPhone fetches while the app is closed: by the phone's own key, not the session.
router
  .get('api/mail/ready', [controllers.mail.Ready, 'show'])
  .as('mail.ready')
  .use(mailReadyThrottle)

/*
| Mailboxes people's own devices fetch: what the device brings in, sealed, and
| the changes it's to make on the mail server. By the device's key too.
*/
// Sending from a device, too. Before the group below, which would take these paths.
router
  .group(() => {
    router.post('claim', [controllers.mail.Outbox, 'claim']).as('claim')
    router.post('release', [controllers.mail.Outbox, 'release']).as('release')
    router.post('unsure', [controllers.mail.Outbox, 'unsure']).as('unsure')
    router.post('sent', [controllers.mail.Outbox, 'sent']).as('sent')
  })
  .prefix('api/mail/courier/outbox/:id')
  .as('mail.courier.outbox')
  .use(mailCourierThrottle)

// The website's way to mail servers, for mailboxes it fetches itself (TunnelController).
router
  .group(() => {
    router.post('', [controllers.mail.Tunnel, 'open']).as('open').use(mailTunnelThrottle)
    router.get(':id', [controllers.mail.Tunnel, 'hear']).as('hear')
    router.post(':id', [controllers.mail.Tunnel, 'say']).as('say')
    router.delete(':id', [controllers.mail.Tunnel, 'close']).as('close')
  })
  .prefix('api/mail/courier/tunnel')
  .as('mail.courier.tunnel')

router
  .group(() => {
    const at = 'folders/:folder'
    router.post('begin', [controllers.mail.Courier, 'begin']).as('begin')
    router.post('begin-website', [controllers.mail.Courier, 'beginWebsite']).as('begin_website')
    router.post('inbox/known', [controllers.mail.Courier, 'inInbox']).as('in_inbox')
    router.post('inbox/marks', [controllers.mail.Courier, 'marked']).as('marked')
    router.post('inbox/messages', [controllers.mail.Courier, 'storeFound']).as('store_found')
    router.post('end', [controllers.mail.Courier, 'end']).as('end')
    router.put('folders', [controllers.mail.Courier, 'folders']).as('folders')
    router.put(`${at}/cursor`, [controllers.mail.Courier, 'cursor']).as('cursor')
    router.get(`${at}/known`, [controllers.mail.Courier, 'known']).as('known')
    router.post(`${at}/seen`, [controllers.mail.Courier, 'seen']).as('seen')
    router.post(`${at}/messages`, [controllers.mail.Courier, 'store']).as('store')
    router.post('files/:file', [controllers.mail.Courier, 'storeFile']).as('file')
    router.post('changes/:change', [controllers.mail.Courier, 'done']).as('done')
  })
  .prefix('api/mail/courier/:account')
  .as('mail.courier')
  .use(mailCourierThrottle)

/*
| The browser's half of connecting Gmail or Microsoft 365. Not behind
| sign-in: the iOS sign-in sheet and the desktop's browser have no Chatter
| session. The ticket says whose account it is (MailOAuthController).
| Before the mail/* pages below, which would otherwise take these paths.
*/
router
  .get('mail/oauth/:provider/go', [controllers.mail.MailOauth, 'go'])
  .as('mail.oauth.go')
  .use(mailAccountThrottle)
router
  .get('mail/oauth/:provider/callback', [controllers.mail.MailOauth, 'callback'])
  .as('mail.oauth.callback')

router
  .group(() => {
    router.get('mail', () => ({})).as('mail')
    router.get('mail/*', () => ({})).as('mail.page')
    router.get('settings/email', () => ({})).as('mail.settings')
    router.get('settings/email/:tab', () => ({})).as('mail.settings.tab')

    router
      .group(() => {
        // Your accounts, and what this server offers, for the tab to start with.
        router.get('state', [controllers.mail.State, 'show']).as('mail.state')

        // Keeping mail so that only its owner's devices can read it.
        router.get('encryption', [controllers.mail.Encryption, 'show']).as('mail.encryption.show')
        router
          .put('encryption', [controllers.mail.Encryption, 'update'])
          .as('mail.encryption.update')
          .use(mailAccountThrottle)
        router.post('images', [controllers.mail.Messages, 'images']).as('mail.messages.images')

        // An iPhone asks for its key when the app opens.
        router.post('device', [controllers.mail.Ready, 'keep']).as('mail.device')

        router.get('folders', [controllers.mail.Messages, 'folders']).as('mail.messages.folders')
        router.get('messages', [controllers.mail.Messages, 'index']).as('mail.messages.index')
        router.get('messages/:id', [controllers.mail.Messages, 'show']).as('mail.messages.show')
        router
          .patch('messages/:id', [controllers.mail.Messages, 'update'])
          .as('mail.messages.update')
        router
          .delete('messages/:id', [controllers.mail.Messages, 'destroy'])
          .as('mail.messages.destroy')
        router
          .post('messages/:id/restore', [controllers.mail.Messages, 'restore'])
          .as('mail.messages.restore')
        router
          .post('messages/:id/edit-as-new', [controllers.mail.Drafts, 'editAsNew'])
          .as('mail.drafts.edit_as_new')
        router
          .delete('trash', [controllers.mail.Messages, 'emptyTrash'])
          .as('mail.messages.empty_trash')
        router
          .post('folders/:folder/read', [controllers.mail.Messages, 'markAllRead'])
          .as('mail.messages.mark_all_read')
        router
          .post('messages/:id/snooze', [controllers.mail.Messages, 'snooze'])
          .as('mail.messages.snooze')
        router
          .post('messages/:id/unsnooze', [controllers.mail.Messages, 'unsnooze'])
          .as('mail.messages.unsnooze')
        router
          .post('messages/:id/mute', [controllers.mail.Messages, 'mute'])
          .as('mail.messages.mute')
        router.get('messages/:id/eml', [controllers.mail.Messages, 'eml']).as('mail.messages.eml')
        router
          .post('messages/:id/eml', [controllers.mail.Messages, 'eml'])
          .as('mail.messages.open_eml')
        router
          .post('messages/:id/unsubscribe', [controllers.mail.Messages, 'unsubscribe'])
          .as('mail.messages.unsubscribe')
          .use(mailAccountThrottle)
        router
          .post('messages/:id/block', [controllers.mail.Messages, 'block'])
          .as('mail.messages.block')
        router
          .put('messages/:id/labels', [controllers.mail.Messages, 'labels'])
          .as('mail.messages.labels')
        router
          .get('messages/:id/invite.ics', [controllers.mail.Invites, 'ics'])
          .as('mail.invites.ics')
        router.post('messages/:id/rsvp', [controllers.mail.Invites, 'rsvp']).as('mail.invites.rsvp')

        // The vacation auto-reply.
        router.get('vacation', [controllers.mail.Vacation, 'show']).as('mail.vacation.show')
        router.put('vacation', [controllers.mail.Vacation, 'update']).as('mail.vacation.update')

        // The desktop app's mail engine only: copies of the settings kept on the Chatter server.
        router.put('mirror', [controllers.mail.Mirror, 'update']).as('mail.mirror.update')

        // Folders of your own.
        router
          .get('custom-folders', [controllers.mail.CustomFolders, 'index'])
          .as('mail.custom_folders.index')
        router
          .post('custom-folders', [controllers.mail.CustomFolders, 'store'])
          .as('mail.custom_folders.store')
        router
          .put('custom-folders/:id', [controllers.mail.CustomFolders, 'update'])
          .as('mail.custom_folders.update')
        router
          .delete('custom-folders/:id', [controllers.mail.CustomFolders, 'destroy'])
          .as('mail.custom_folders.destroy')

        // Labels (tags) of your own.
        router.get('labels', [controllers.mail.Labels, 'index']).as('mail.labels.index')
        router.post('labels', [controllers.mail.Labels, 'store']).as('mail.labels.store')
        router.put('labels/:id', [controllers.mail.Labels, 'update']).as('mail.labels.update')
        router.delete('labels/:id', [controllers.mail.Labels, 'destroy']).as('mail.labels.destroy')
        router
          .post('messages/:id/cancel-send', [controllers.mail.Drafts, 'cancelSend'])
          .as('mail.drafts.cancel_send')
        router.post('messages/bulk', [controllers.mail.Messages, 'bulk']).as('mail.messages.bulk')

        // The feed the desktop and phone apps search on the device from.
        router.get('search/changes', [controllers.mail.Search, 'changes']).as('mail.search.changes')
        router.get('search/ids', [controllers.mail.Search, 'ids']).as('mail.search.ids')

        // Drafts a device seals itself, and sends itself (fetchedBy: 'devices').
        router
          .post('sealed-drafts', [controllers.mail.SealedDrafts, 'store'])
          .as('mail.sealed_drafts.store')
        router
          .put('sealed-drafts/:id', [controllers.mail.SealedDrafts, 'update'])
          .as('mail.sealed_drafts.update')
        router
          .post('sealed-drafts/:id/files', [controllers.mail.SealedDrafts, 'attach'])
          .as('mail.sealed_drafts.attach')
        // One of the devices sends each (SealedOutbox).
        router
          .post('sealed-drafts/:id/schedule', [controllers.mail.Outbox, 'schedule'])
          .as('mail.outbox.schedule')
        router.get('outbox', [controllers.mail.Outbox, 'index']).as('mail.outbox.index')
        router.post('outbox/:id/went', [controllers.mail.Outbox, 'went']).as('mail.outbox.went')
        router.post('outbox/:id/again', [controllers.mail.Outbox, 'again']).as('mail.outbox.again')
        router
          .put('messages/:id/invite-response', [controllers.mail.SealedDrafts, 'answered'])
          .as('mail.sealed_drafts.answered')

        router.post('drafts', [controllers.mail.Drafts, 'store']).as('mail.drafts.store')
        router.put('drafts/:id', [controllers.mail.Drafts, 'update']).as('mail.drafts.update')
        router.post('drafts/:id/send', [controllers.mail.Drafts, 'send']).as('mail.drafts.send')
        router
          .post('drafts/:id/attachments', [controllers.mail.Attachments, 'store'])
          .as('mail.attachments.store')

        router
          .get('attachments/:id', [controllers.mail.Attachments, 'show'])
          .as('mail.attachments.show')
        router
          .delete('attachments/:id', [controllers.mail.Attachments, 'destroy'])
          .as('mail.attachments.destroy')

        router.get('contacts', [controllers.mail.Contacts, 'index']).as('mail.contacts.index')

        // Saved templates to start a message from.
        router.get('templates', [controllers.mail.Templates, 'index']).as('mail.templates.index')
        router.post('templates', [controllers.mail.Templates, 'store']).as('mail.templates.store')
        router
          .put('templates/:id', [controllers.mail.Templates, 'update'])
          .as('mail.templates.update')
        router
          .delete('templates/:id', [controllers.mail.Templates, 'destroy'])
          .as('mail.templates.destroy')

        // Senders whose pictures from elsewhere are always shown.
        router
          .get('trusted-senders', [controllers.mail.TrustedSenders, 'index'])
          .as('mail.trusted_senders.index')
        router
          .post('trusted-senders', [controllers.mail.TrustedSenders, 'store'])
          .as('mail.trusted_senders.store')
        router
          .delete('trusted-senders', [controllers.mail.TrustedSenders, 'destroy'])
          .as('mail.trusted_senders.destroy')

        // Mail accounts synced through this server (IMAP and SMTP).
        router.get('accounts', [controllers.mail.Accounts, 'index']).as('mail.accounts.index')
        router
          .post('accounts', [controllers.mail.Accounts, 'store'])
          .as('mail.accounts.store')
          .use(mailAccountThrottle)
        router
          .put('accounts/:id', [controllers.mail.Accounts, 'update'])
          .as('mail.accounts.update')
          .use(mailAccountThrottle)
        router
          .delete('accounts/:id', [controllers.mail.Accounts, 'destroy'])
          .as('mail.accounts.destroy')
        router
          .post('accounts/:id/sync', [controllers.mail.Accounts, 'sync'])
          .as('mail.accounts.sync')
          .use(mailSyncThrottle)
        router
          .post('sync', [controllers.mail.Accounts, 'syncAll'])
          .as('mail.accounts.sync_all')
          .use(mailSyncThrottle)

        // Gmail and Microsoft 365 by OAuth: a ticket for the browser to start with.
        router
          .post('oauth/:provider/start', [controllers.mail.MailOauth, 'start'])
          .as('mail.oauth.start')
          .use(mailAccountThrottle)
        // The iOS and desktop apps pick up what the browser signed in to.
        router
          .post('oauth/claim', [controllers.mail.MailOauth, 'claim'])
          .as('mail.oauth.claim')
          .use(mailAccountThrottle)

        // Proton Mail through the bridge in this server, signed in a step at a time.
        router
          .post('proton/login', [controllers.mail.Proton, 'begin'])
          .as('mail.proton.begin')
          .use(mailAccountThrottle)
        router
          .post('proton/login/:loginId', [controllers.mail.Proton, 'continue'])
          .as('mail.proton.continue')
          .use(mailAccountThrottle)
        router
          .delete('proton/login/:loginId', [controllers.mail.Proton, 'cancel'])
          .as('mail.proton.cancel')
        router
          .get('accounts/:id/mail-apps', [controllers.mail.Proton, 'mailApps'])
          .as('mail.proton.mail_apps')
        // The desktop app's mail engine only: accounts from its earlier bridge.
        router.post('proton/adopt', [controllers.mail.Proton, 'adopt']).as('mail.proton.adopt')

        // Mail rules.
        router.get('rules', [controllers.mail.Rules, 'index']).as('mail.rules.index')
        router.post('rules', [controllers.mail.Rules, 'store']).as('mail.rules.store')
        router.post('rules/preview', [controllers.mail.Rules, 'preview']).as('mail.rules.preview')
        // For mail kept encrypted, which only a device can match a rule to.
        router.get('rules/inbox', [controllers.mail.Rules, 'inbox']).as('mail.rules.inbox')
        router.get('rules/waiting', [controllers.mail.Rules, 'waiting']).as('mail.rules.waiting')
        router.post('rules/waiting/:id', [controllers.mail.Rules, 'settle']).as('mail.rules.settle')
        router.post('rules/:id/apply', [controllers.mail.Rules, 'apply']).as('mail.rules.apply')
        router.post('rules/reorder', [controllers.mail.Rules, 'reorder']).as('mail.rules.reorder')
        router.put('rules/:id', [controllers.mail.Rules, 'update']).as('mail.rules.update')
        router.delete('rules/:id', [controllers.mail.Rules, 'destroy']).as('mail.rules.destroy')
        router.post('rules/:id/run', [controllers.mail.Rules, 'run']).as('mail.rules.run')

        // Local AI models for rules.
        router.get('ai/models', [controllers.mail.Ai, 'index']).as('mail.ai.index')
        router
          .post('ai/models/:key/download', [controllers.mail.Ai, 'download'])
          .as('mail.ai.download')
        router.delete('ai/models/:key', [controllers.mail.Ai, 'destroy']).as('mail.ai.destroy')
        router
          .post('ai/models/:key/try', [controllers.mail.Ai, 'try'])
          .as('mail.ai.try')
          .use(mailSyncThrottle)
        // The desktop app's mail engine only: mail that no server can read.
        router.post('ai/models/:key/ask', [controllers.mail.Ai, 'ask']).as('mail.ai.ask')
      })
      .prefix('api/mail')
  })
  .use(middleware.auth())

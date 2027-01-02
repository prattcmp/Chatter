/* eslint-disable prettier/prettier */
import type { routes } from './index.ts'

export interface ApiDefinition {
  health: typeof routes['health']
  wellKnown: {
    aasa: typeof routes['well_known.aasa']
  }
  appState: {
    show: typeof routes['app_state.show']
  }
  start: {
    create: typeof routes['start.create']
    store: typeof routes['start.store']
  }
  authEntry: {
    create: typeof routes['auth_entry.create']
    store: typeof routes['auth_entry.store']
    storePhone: typeof routes['auth_entry.store_phone']
    checkPhone: typeof routes['auth_entry.check_phone']
    storeCode: typeof routes['auth_entry.store_code']
    verify: typeof routes['auth_entry.verify']
    storeVerify: typeof routes['auth_entry.store_verify']
    sendText: typeof routes['auth_entry.send_text']
    checkEmail: typeof routes['auth_entry.check_email']
  }
  session: {
    create: typeof routes['session.create']
    store: typeof routes['session.store']
    sendLink: typeof routes['session.send_link']
    destroy: typeof routes['session.destroy']
  }
  social: {
    redirect: typeof routes['social.redirect']
    callback: typeof routes['social.callback']
    appRedirect: typeof routes['social.app_redirect']
  }
  appSignIn: {
    handoff: typeof routes['app_sign_in.handoff']
    callback: typeof routes['app_sign_in.callback']
  }
  invites: {
    show: typeof routes['invites.show']
    stop: typeof routes['invites.stop']
    resume: typeof routes['invites.resume']
    oneClick: typeof routes['invites.one_click']
  }
  magicLink: {
    show: typeof routes['magic_link.show']
    store: typeof routes['magic_link.store']
  }
  legal: {
    terms: typeof routes['legal.terms']
    privacy: typeof routes['legal.privacy']
  }
  chats: typeof routes['chats']
  e2Ee: {
    identity: typeof routes['e2ee.identity']
    setIdentity: typeof routes['e2ee.set_identity']
    passwordChallenge: typeof routes['e2ee.password_challenge']
    confirmCheck: typeof routes['e2ee.confirm_check']
    addUnlockMethod: typeof routes['e2ee.add_unlock_method']
    deleteUnlockMethod: typeof routes['e2ee.delete_unlock_method']
    replaceRecoveryKey: typeof routes['e2ee.replace_recovery_key']
    devices: typeof routes['e2ee.devices']
    registerDevice: typeof routes['e2ee.register_device']
    currentDevice: typeof routes['e2ee.current_device']
    renewKeys: typeof routes['e2ee.renew_keys']
    revokeDevice: typeof routes['e2ee.revoke_device']
  }
  door: {
    passKey: typeof routes['door.pass_key']
    passes: typeof routes['door.passes']
    card: typeof routes['door.card']
    cardsOff: typeof routes['door.cards_off']
    proof: typeof routes['door.proof']
    invitations: typeof routes['door.invitations']
    ack: typeof routes['door.ack']
  }
  push: {
    store: typeof routes['push.store']
    destroy: typeof routes['push.destroy']
  }
  accountSetup: {
    create: typeof routes['account_setup.create']
  }
  security: {
    show: typeof routes['security.show']
    confirm: typeof routes['security.confirm']
    storeConfirm: typeof routes['security.store_confirm']
    sendConfirmLink: typeof routes['security.send_confirm_link']
    confirmLinkSent: typeof routes['security.confirm_link_sent']
    sendConfirmText: typeof routes['security.send_confirm_text']
    updatePassword: typeof routes['security.update_password']
    setupTwoFactor: typeof routes['security.setup_two_factor']
    enableTwoFactor: typeof routes['security.enable_two_factor']
    disableTwoFactor: typeof routes['security.disable_two_factor']
    regenerateRecoveryCodes: typeof routes['security.regenerate_recovery_codes']
    recoveryKey: typeof routes['security.recovery_key']
  }
  appearance: {
    show: typeof routes['appearance.show']
  }
  messages: {
    show: typeof routes['messages.show']
    updateRequests: typeof routes['messages.update_requests']
    updateUsername: typeof routes['messages.update_username']
    removeUsername: typeof routes['messages.remove_username']
  }
  account: {
    delete: typeof routes['account.delete']
    destroy: typeof routes['account.destroy']
  }
  signInEmail: {
    showConfirm: typeof routes['sign_in_email.show_confirm']
    confirm: typeof routes['sign_in_email.confirm']
    show: typeof routes['sign_in_email.show']
    sendLink: typeof routes['sign_in_email.send_link']
    cancel: typeof routes['sign_in_email.cancel']
  }
  phone: {
    show: typeof routes['phone.show']
    sendCode: typeof routes['phone.send_code']
    verify: typeof routes['phone.verify']
    cancel: typeof routes['phone.cancel']
    destroy: typeof routes['phone.destroy']
  }
  twoFactorSms: {
    show: typeof routes['two_factor_sms.show']
    sendCode: typeof routes['two_factor_sms.send_code']
    verify: typeof routes['two_factor_sms.verify']
    cancel: typeof routes['two_factor_sms.cancel']
    sendDisableCode: typeof routes['two_factor_sms.send_disable_code']
    disable: typeof routes['two_factor_sms.disable']
  }
  eventStream: typeof routes['event_stream']
  subscribe: typeof routes['subscribe']
  unsubscribe: typeof routes['unsubscribe']
  mail: typeof routes['mail'] & {
    ready: typeof routes['mail.ready']
    oauth: {
      go: typeof routes['mail.oauth.go']
      callback: typeof routes['mail.oauth.callback']
      start: typeof routes['mail.oauth.start']
      claim: typeof routes['mail.oauth.claim']
    }
    page: typeof routes['mail.page']
    settings: typeof routes['mail.settings'] & {
      tab: typeof routes['mail.settings.tab']
    }
    state: typeof routes['mail.state']
    encryption: {
      show: typeof routes['mail.encryption.show']
      update: typeof routes['mail.encryption.update']
    }
    messages: {
      images: typeof routes['mail.messages.images']
      folders: typeof routes['mail.messages.folders']
      index: typeof routes['mail.messages.index']
      show: typeof routes['mail.messages.show']
      update: typeof routes['mail.messages.update']
      destroy: typeof routes['mail.messages.destroy']
      restore: typeof routes['mail.messages.restore']
      emptyTrash: typeof routes['mail.messages.empty_trash']
      markAllRead: typeof routes['mail.messages.mark_all_read']
      snooze: typeof routes['mail.messages.snooze']
      unsnooze: typeof routes['mail.messages.unsnooze']
      mute: typeof routes['mail.messages.mute']
      eml: typeof routes['mail.messages.eml']
      openEml: typeof routes['mail.messages.open_eml']
      unsubscribe: typeof routes['mail.messages.unsubscribe']
      block: typeof routes['mail.messages.block']
      labels: typeof routes['mail.messages.labels']
      bulk: typeof routes['mail.messages.bulk']
    }
    device: typeof routes['mail.device']
    tunnel: {
      open: typeof routes['mail.tunnel.open']
      hear: typeof routes['mail.tunnel.hear']
      say: typeof routes['mail.tunnel.say']
      close: typeof routes['mail.tunnel.close']
    }
    drafts: {
      editAsNew: typeof routes['mail.drafts.edit_as_new']
      cancelSend: typeof routes['mail.drafts.cancel_send']
      store: typeof routes['mail.drafts.store']
      update: typeof routes['mail.drafts.update']
      send: typeof routes['mail.drafts.send']
    }
    invites: {
      ics: typeof routes['mail.invites.ics']
      rsvp: typeof routes['mail.invites.rsvp']
    }
    vacation: {
      show: typeof routes['mail.vacation.show']
      update: typeof routes['mail.vacation.update']
      showMailbox: typeof routes['mail.vacation.show_mailbox']
      updateMailbox: typeof routes['mail.vacation.update_mailbox']
    }
    responders: {
      index: typeof routes['mail.responders.index']
      store: typeof routes['mail.responders.store']
      destroy: typeof routes['mail.responders.destroy']
    }
    mirror: {
      update: typeof routes['mail.mirror.update']
    }
    settingsHome: {
      show: typeof routes['mail.settings_home.show']
      store: typeof routes['mail.settings_home.store']
      destroy: typeof routes['mail.settings_home.destroy']
    }
    customFolders: {
      index: typeof routes['mail.custom_folders.index']
      store: typeof routes['mail.custom_folders.store']
      update: typeof routes['mail.custom_folders.update']
      destroy: typeof routes['mail.custom_folders.destroy']
    }
    labels: {
      index: typeof routes['mail.labels.index']
      store: typeof routes['mail.labels.store']
      update: typeof routes['mail.labels.update']
      destroy: typeof routes['mail.labels.destroy']
    }
    search: {
      changes: typeof routes['mail.search.changes']
      ids: typeof routes['mail.search.ids']
    }
    wakes: {
      store: typeof routes['mail.wakes.store']
    }
    attachments: {
      store: typeof routes['mail.attachments.store']
      show: typeof routes['mail.attachments.show']
      destroy: typeof routes['mail.attachments.destroy']
    }
    contacts: {
      index: typeof routes['mail.contacts.index']
    }
    templates: {
      index: typeof routes['mail.templates.index']
      store: typeof routes['mail.templates.store']
      update: typeof routes['mail.templates.update']
      destroy: typeof routes['mail.templates.destroy']
    }
    trustedSenders: {
      index: typeof routes['mail.trusted_senders.index']
      store: typeof routes['mail.trusted_senders.store']
      destroy: typeof routes['mail.trusted_senders.destroy']
    }
    accounts: {
      index: typeof routes['mail.accounts.index']
      store: typeof routes['mail.accounts.store']
      update: typeof routes['mail.accounts.update']
      destroy: typeof routes['mail.accounts.destroy']
      sync: typeof routes['mail.accounts.sync']
      syncAll: typeof routes['mail.accounts.sync_all']
      syncing: typeof routes['mail.accounts.syncing']
    }
    yahoo: {
      signIn: typeof routes['mail.yahoo.sign_in']
    }
    gmail: {
      signIn: typeof routes['mail.gmail.sign_in']
    }
    protonMail: {
      begin: typeof routes['mail.proton_mail.begin']
      continue: typeof routes['mail.proton_mail.continue']
      cancel: typeof routes['mail.proton_mail.cancel']
    }
    proton: {
      begin: typeof routes['mail.proton.begin']
      continue: typeof routes['mail.proton.continue']
      cancel: typeof routes['mail.proton.cancel']
      mailApps: typeof routes['mail.proton.mail_apps']
      adopt: typeof routes['mail.proton.adopt']
    }
    rules: {
      index: typeof routes['mail.rules.index']
      store: typeof routes['mail.rules.store']
      preview: typeof routes['mail.rules.preview']
      inbox: typeof routes['mail.rules.inbox']
      apply: typeof routes['mail.rules.apply']
      reorder: typeof routes['mail.rules.reorder']
      update: typeof routes['mail.rules.update']
      destroy: typeof routes['mail.rules.destroy']
      run: typeof routes['mail.rules.run']
    }
    ai: {
      index: typeof routes['mail.ai.index']
      download: typeof routes['mail.ai.download']
      destroy: typeof routes['mail.ai.destroy']
      try: typeof routes['mail.ai.try']
      ask: typeof routes['mail.ai.ask']
    }
  }
  calendar: typeof routes['calendar'] & {
    page: typeof routes['calendar.page']
    settings: typeof routes['calendar.settings'] & {
      tab: typeof routes['calendar.settings.tab']
      update: typeof routes['calendar.settings.update']
    }
    sync: typeof routes['calendar.sync']
    calendars: {
      index: typeof routes['calendar.calendars.index']
      store: typeof routes['calendar.calendars.store']
      update: typeof routes['calendar.calendars.update']
      destroy: typeof routes['calendar.calendars.destroy']
      shares: typeof routes['calendar.calendars.shares']
      share: typeof routes['calendar.calendars.share']
      updateShare: typeof routes['calendar.calendars.update_share']
      unshare: typeof routes['calendar.calendars.unshare']
      createFeed: typeof routes['calendar.calendars.create_feed']
      deleteFeed: typeof routes['calendar.calendars.delete_feed']
      refresh: typeof routes['calendar.calendars.refresh']
    }
    invitations: {
      accept: typeof routes['calendar.invitations.accept']
      decline: typeof routes['calendar.invitations.decline']
    }
    alarmSettings: {
      upsert: typeof routes['calendar.alarm_settings.upsert']
      destroy: typeof routes['calendar.alarm_settings.destroy']
    }
    events: {
      search: typeof routes['calendar.events.search']
      index: typeof routes['calendar.events.index']
      store: typeof routes['calendar.events.store']
      import: typeof routes['calendar.events.import']
      show: typeof routes['calendar.events.show']
      update: typeof routes['calendar.events.update']
      destroy: typeof routes['calendar.events.destroy']
    }
    feeds: {
      show: typeof routes['calendar.feeds.show']
    }
  }
}

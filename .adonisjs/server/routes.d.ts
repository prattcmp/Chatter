import '@adonisjs/core/types/http'

type ParamValue = string | number | bigint | boolean

export type ScannedRoutes = {
  ALL: {
    'health': { paramsTuple?: []; params?: {} }
    'well_known.aasa': { paramsTuple?: []; params?: {} }
    'app_state.show': { paramsTuple?: []; params?: {} }
    'start.create': { paramsTuple?: []; params?: {} }
    'start.store': { paramsTuple?: []; params?: {} }
    'auth_entry.create': { paramsTuple?: []; params?: {} }
    'auth_entry.store': { paramsTuple?: []; params?: {} }
    'session.create': { paramsTuple?: []; params?: {} }
    'session.store': { paramsTuple?: []; params?: {} }
    'session.send_link': { paramsTuple?: []; params?: {} }
    'auth_entry.store_phone': { paramsTuple?: []; params?: {} }
    'auth_entry.check_phone': { paramsTuple?: []; params?: {} }
    'auth_entry.store_code': { paramsTuple?: []; params?: {} }
    'auth_entry.verify': { paramsTuple?: []; params?: {} }
    'auth_entry.store_verify': { paramsTuple?: []; params?: {} }
    'auth_entry.send_text': { paramsTuple?: []; params?: {} }
    'auth_entry.check_email': { paramsTuple?: []; params?: {} }
    'social.redirect': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'social.callback': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'social.app_redirect': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'app_sign_in.handoff': { paramsTuple?: []; params?: {} }
    'app_sign_in.callback': { paramsTuple?: []; params?: {} }
    'invites.show': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'invites.stop': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'invites.resume': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'invites.one_click': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'magic_link.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'magic_link.store': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'legal.terms': { paramsTuple?: []; params?: {} }
    'legal.privacy': { paramsTuple?: []; params?: {} }
    'chats': { paramsTuple?: []; params?: {} }
    'e2ee.identity': { paramsTuple?: []; params?: {} }
    'e2ee.set_identity': { paramsTuple?: []; params?: {} }
    'e2ee.password_challenge': { paramsTuple?: []; params?: {} }
    'e2ee.confirm_check': { paramsTuple?: []; params?: {} }
    'e2ee.add_unlock_method': { paramsTuple?: []; params?: {} }
    'e2ee.delete_unlock_method': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'e2ee.replace_recovery_key': { paramsTuple?: []; params?: {} }
    'e2ee.devices': { paramsTuple?: []; params?: {} }
    'e2ee.register_device': { paramsTuple?: []; params?: {} }
    'e2ee.current_device': { paramsTuple?: []; params?: {} }
    'e2ee.renew_keys': { paramsTuple?: []; params?: {} }
    'e2ee.revoke_device': { paramsTuple: [ParamValue]; params: {'deviceId': ParamValue} }
    'door.pass_key': { paramsTuple?: []; params?: {} }
    'door.passes': { paramsTuple?: []; params?: {} }
    'door.card': { paramsTuple?: []; params?: {} }
    'door.cards_off': { paramsTuple?: []; params?: {} }
    'door.proof': { paramsTuple?: []; params?: {} }
    'door.invitations': { paramsTuple?: []; params?: {} }
    'door.ack': { paramsTuple?: []; params?: {} }
    'push.store': { paramsTuple?: []; params?: {} }
    'push.destroy': { paramsTuple?: []; params?: {} }
    'account_setup.create': { paramsTuple?: []; params?: {} }
    'security.show': { paramsTuple?: []; params?: {} }
    'appearance.show': { paramsTuple?: []; params?: {} }
    'messages.show': { paramsTuple?: []; params?: {} }
    'messages.update_requests': { paramsTuple?: []; params?: {} }
    'messages.update_username': { paramsTuple?: []; params?: {} }
    'messages.remove_username': { paramsTuple?: []; params?: {} }
    'account.delete': { paramsTuple?: []; params?: {} }
    'account.destroy': { paramsTuple?: []; params?: {} }
    'security.confirm': { paramsTuple?: []; params?: {} }
    'security.store_confirm': { paramsTuple?: []; params?: {} }
    'security.send_confirm_link': { paramsTuple?: []; params?: {} }
    'security.confirm_link_sent': { paramsTuple?: []; params?: {} }
    'security.send_confirm_text': { paramsTuple?: []; params?: {} }
    'sign_in_email.show_confirm': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'sign_in_email.confirm': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'sign_in_email.show': { paramsTuple?: []; params?: {} }
    'sign_in_email.send_link': { paramsTuple?: []; params?: {} }
    'sign_in_email.cancel': { paramsTuple?: []; params?: {} }
    'phone.show': { paramsTuple?: []; params?: {} }
    'phone.send_code': { paramsTuple?: []; params?: {} }
    'phone.verify': { paramsTuple?: []; params?: {} }
    'phone.cancel': { paramsTuple?: []; params?: {} }
    'phone.destroy': { paramsTuple?: []; params?: {} }
    'security.update_password': { paramsTuple?: []; params?: {} }
    'security.setup_two_factor': { paramsTuple?: []; params?: {} }
    'security.enable_two_factor': { paramsTuple?: []; params?: {} }
    'security.disable_two_factor': { paramsTuple?: []; params?: {} }
    'security.regenerate_recovery_codes': { paramsTuple?: []; params?: {} }
    'security.recovery_key': { paramsTuple?: []; params?: {} }
    'two_factor_sms.show': { paramsTuple?: []; params?: {} }
    'two_factor_sms.send_code': { paramsTuple?: []; params?: {} }
    'two_factor_sms.verify': { paramsTuple?: []; params?: {} }
    'two_factor_sms.cancel': { paramsTuple?: []; params?: {} }
    'two_factor_sms.send_disable_code': { paramsTuple?: []; params?: {} }
    'two_factor_sms.disable': { paramsTuple?: []; params?: {} }
    'session.destroy': { paramsTuple?: []; params?: {} }
    'event_stream': { paramsTuple?: []; params?: {} }
    'subscribe': { paramsTuple?: []; params?: {} }
    'unsubscribe': { paramsTuple?: []; params?: {} }
    'mail.ready': { paramsTuple?: []; params?: {} }
    'mail.oauth.go': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'mail.oauth.callback': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'mail': { paramsTuple?: []; params?: {} }
    'mail.page': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
    'mail.settings': { paramsTuple?: []; params?: {} }
    'mail.settings.tab': { paramsTuple: [ParamValue]; params: {'tab': ParamValue} }
    'mail.state': { paramsTuple?: []; params?: {} }
    'mail.encryption.show': { paramsTuple?: []; params?: {} }
    'mail.encryption.update': { paramsTuple?: []; params?: {} }
    'mail.messages.images': { paramsTuple?: []; params?: {} }
    'mail.device': { paramsTuple?: []; params?: {} }
    'mail.tunnel.open': { paramsTuple?: []; params?: {} }
    'mail.tunnel.hear': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.tunnel.say': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.tunnel.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.folders': { paramsTuple?: []; params?: {} }
    'mail.messages.index': { paramsTuple?: []; params?: {} }
    'mail.messages.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.restore': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.drafts.edit_as_new': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.empty_trash': { paramsTuple?: []; params?: {} }
    'mail.messages.mark_all_read': { paramsTuple: [ParamValue]; params: {'folder': ParamValue} }
    'mail.messages.snooze': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.unsnooze': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.mute': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.eml': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.open_eml': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.unsubscribe': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.block': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.labels': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.invites.ics': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.invites.rsvp': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.vacation.show': { paramsTuple?: []; params?: {} }
    'mail.vacation.update': { paramsTuple?: []; params?: {} }
    'mail.vacation.show_mailbox': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.vacation.update_mailbox': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.responders.index': { paramsTuple?: []; params?: {} }
    'mail.responders.store': { paramsTuple?: []; params?: {} }
    'mail.responders.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.mirror.update': { paramsTuple?: []; params?: {} }
    'mail.settings_home.show': { paramsTuple?: []; params?: {} }
    'mail.settings_home.store': { paramsTuple?: []; params?: {} }
    'mail.settings_home.destroy': { paramsTuple?: []; params?: {} }
    'mail.custom_folders.index': { paramsTuple?: []; params?: {} }
    'mail.custom_folders.store': { paramsTuple?: []; params?: {} }
    'mail.custom_folders.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.custom_folders.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.labels.index': { paramsTuple?: []; params?: {} }
    'mail.labels.store': { paramsTuple?: []; params?: {} }
    'mail.labels.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.labels.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.drafts.cancel_send': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.bulk': { paramsTuple?: []; params?: {} }
    'mail.search.changes': { paramsTuple?: []; params?: {} }
    'mail.search.ids': { paramsTuple?: []; params?: {} }
    'mail.wakes.store': { paramsTuple?: []; params?: {} }
    'mail.drafts.store': { paramsTuple?: []; params?: {} }
    'mail.drafts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.drafts.send': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.attachments.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.attachments.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.attachments.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.contacts.index': { paramsTuple?: []; params?: {} }
    'mail.templates.index': { paramsTuple?: []; params?: {} }
    'mail.templates.store': { paramsTuple?: []; params?: {} }
    'mail.templates.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.templates.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.trusted_senders.index': { paramsTuple?: []; params?: {} }
    'mail.trusted_senders.store': { paramsTuple?: []; params?: {} }
    'mail.trusted_senders.destroy': { paramsTuple?: []; params?: {} }
    'mail.accounts.index': { paramsTuple?: []; params?: {} }
    'mail.accounts.store': { paramsTuple?: []; params?: {} }
    'mail.accounts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.accounts.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.accounts.sync': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.accounts.sync_all': { paramsTuple?: []; params?: {} }
    'mail.accounts.syncing': { paramsTuple?: []; params?: {} }
    'mail.oauth.start': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'mail.oauth.claim': { paramsTuple?: []; params?: {} }
    'mail.yahoo.sign_in': { paramsTuple?: []; params?: {} }
    'mail.gmail.sign_in': { paramsTuple?: []; params?: {} }
    'mail.proton_mail.begin': { paramsTuple?: []; params?: {} }
    'mail.proton_mail.continue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.proton_mail.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.proton.begin': { paramsTuple?: []; params?: {} }
    'mail.proton.continue': { paramsTuple: [ParamValue]; params: {'loginId': ParamValue} }
    'mail.proton.cancel': { paramsTuple: [ParamValue]; params: {'loginId': ParamValue} }
    'mail.proton.mail_apps': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.proton.adopt': { paramsTuple?: []; params?: {} }
    'mail.rules.index': { paramsTuple?: []; params?: {} }
    'mail.rules.store': { paramsTuple?: []; params?: {} }
    'mail.rules.preview': { paramsTuple?: []; params?: {} }
    'mail.rules.inbox': { paramsTuple?: []; params?: {} }
    'mail.rules.apply': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.rules.reorder': { paramsTuple?: []; params?: {} }
    'mail.rules.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.rules.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.rules.run': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.ai.index': { paramsTuple?: []; params?: {} }
    'mail.ai.download': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'mail.ai.destroy': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'mail.ai.try': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'mail.ai.ask': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'calendar': { paramsTuple?: []; params?: {} }
    'calendar.page': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
    'calendar.settings': { paramsTuple?: []; params?: {} }
    'calendar.settings.tab': { paramsTuple: [ParamValue]; params: {'tab': ParamValue} }
    'calendar.sync': { paramsTuple?: []; params?: {} }
    'calendar.settings.update': { paramsTuple?: []; params?: {} }
    'calendar.calendars.index': { paramsTuple?: []; params?: {} }
    'calendar.calendars.store': { paramsTuple?: []; params?: {} }
    'calendar.calendars.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.calendars.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.calendars.shares': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.calendars.share': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.calendars.update_share': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'shareId': ParamValue} }
    'calendar.calendars.unshare': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'shareId': ParamValue} }
    'calendar.calendars.create_feed': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.calendars.delete_feed': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.calendars.refresh': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.invitations.accept': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.invitations.decline': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.alarm_settings.upsert': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.alarm_settings.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.events.search': { paramsTuple?: []; params?: {} }
    'calendar.events.index': { paramsTuple?: []; params?: {} }
    'calendar.events.store': { paramsTuple?: []; params?: {} }
    'calendar.events.import': { paramsTuple?: []; params?: {} }
    'calendar.events.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.events.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.events.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.feeds.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
  }
  GET: {
    'health': { paramsTuple?: []; params?: {} }
    'well_known.aasa': { paramsTuple?: []; params?: {} }
    'app_state.show': { paramsTuple?: []; params?: {} }
    'start.create': { paramsTuple?: []; params?: {} }
    'auth_entry.create': { paramsTuple?: []; params?: {} }
    'session.create': { paramsTuple?: []; params?: {} }
    'auth_entry.check_phone': { paramsTuple?: []; params?: {} }
    'auth_entry.verify': { paramsTuple?: []; params?: {} }
    'auth_entry.check_email': { paramsTuple?: []; params?: {} }
    'social.redirect': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'social.callback': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'social.app_redirect': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'app_sign_in.callback': { paramsTuple?: []; params?: {} }
    'invites.show': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'magic_link.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'legal.terms': { paramsTuple?: []; params?: {} }
    'legal.privacy': { paramsTuple?: []; params?: {} }
    'chats': { paramsTuple?: []; params?: {} }
    'e2ee.identity': { paramsTuple?: []; params?: {} }
    'e2ee.devices': { paramsTuple?: []; params?: {} }
    'e2ee.current_device': { paramsTuple?: []; params?: {} }
    'door.pass_key': { paramsTuple?: []; params?: {} }
    'door.card': { paramsTuple?: []; params?: {} }
    'door.invitations': { paramsTuple?: []; params?: {} }
    'account_setup.create': { paramsTuple?: []; params?: {} }
    'security.show': { paramsTuple?: []; params?: {} }
    'appearance.show': { paramsTuple?: []; params?: {} }
    'messages.show': { paramsTuple?: []; params?: {} }
    'account.delete': { paramsTuple?: []; params?: {} }
    'security.confirm': { paramsTuple?: []; params?: {} }
    'security.confirm_link_sent': { paramsTuple?: []; params?: {} }
    'sign_in_email.show_confirm': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'sign_in_email.show': { paramsTuple?: []; params?: {} }
    'phone.show': { paramsTuple?: []; params?: {} }
    'security.setup_two_factor': { paramsTuple?: []; params?: {} }
    'security.recovery_key': { paramsTuple?: []; params?: {} }
    'two_factor_sms.show': { paramsTuple?: []; params?: {} }
    'event_stream': { paramsTuple?: []; params?: {} }
    'mail.ready': { paramsTuple?: []; params?: {} }
    'mail.oauth.go': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'mail.oauth.callback': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'mail': { paramsTuple?: []; params?: {} }
    'mail.page': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
    'mail.settings': { paramsTuple?: []; params?: {} }
    'mail.settings.tab': { paramsTuple: [ParamValue]; params: {'tab': ParamValue} }
    'mail.state': { paramsTuple?: []; params?: {} }
    'mail.encryption.show': { paramsTuple?: []; params?: {} }
    'mail.tunnel.hear': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.folders': { paramsTuple?: []; params?: {} }
    'mail.messages.index': { paramsTuple?: []; params?: {} }
    'mail.messages.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.eml': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.invites.ics': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.vacation.show': { paramsTuple?: []; params?: {} }
    'mail.vacation.show_mailbox': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.responders.index': { paramsTuple?: []; params?: {} }
    'mail.settings_home.show': { paramsTuple?: []; params?: {} }
    'mail.custom_folders.index': { paramsTuple?: []; params?: {} }
    'mail.labels.index': { paramsTuple?: []; params?: {} }
    'mail.search.changes': { paramsTuple?: []; params?: {} }
    'mail.search.ids': { paramsTuple?: []; params?: {} }
    'mail.attachments.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.contacts.index': { paramsTuple?: []; params?: {} }
    'mail.templates.index': { paramsTuple?: []; params?: {} }
    'mail.trusted_senders.index': { paramsTuple?: []; params?: {} }
    'mail.accounts.index': { paramsTuple?: []; params?: {} }
    'mail.accounts.syncing': { paramsTuple?: []; params?: {} }
    'mail.proton.mail_apps': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.rules.index': { paramsTuple?: []; params?: {} }
    'mail.rules.inbox': { paramsTuple?: []; params?: {} }
    'mail.ai.index': { paramsTuple?: []; params?: {} }
    'calendar': { paramsTuple?: []; params?: {} }
    'calendar.page': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
    'calendar.settings': { paramsTuple?: []; params?: {} }
    'calendar.settings.tab': { paramsTuple: [ParamValue]; params: {'tab': ParamValue} }
    'calendar.sync': { paramsTuple?: []; params?: {} }
    'calendar.calendars.index': { paramsTuple?: []; params?: {} }
    'calendar.calendars.shares': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.events.search': { paramsTuple?: []; params?: {} }
    'calendar.events.index': { paramsTuple?: []; params?: {} }
    'calendar.events.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.feeds.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
  }
  HEAD: {
    'health': { paramsTuple?: []; params?: {} }
    'well_known.aasa': { paramsTuple?: []; params?: {} }
    'app_state.show': { paramsTuple?: []; params?: {} }
    'start.create': { paramsTuple?: []; params?: {} }
    'auth_entry.create': { paramsTuple?: []; params?: {} }
    'session.create': { paramsTuple?: []; params?: {} }
    'auth_entry.check_phone': { paramsTuple?: []; params?: {} }
    'auth_entry.verify': { paramsTuple?: []; params?: {} }
    'auth_entry.check_email': { paramsTuple?: []; params?: {} }
    'social.redirect': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'social.callback': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'social.app_redirect': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'app_sign_in.callback': { paramsTuple?: []; params?: {} }
    'invites.show': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'magic_link.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'legal.terms': { paramsTuple?: []; params?: {} }
    'legal.privacy': { paramsTuple?: []; params?: {} }
    'chats': { paramsTuple?: []; params?: {} }
    'e2ee.identity': { paramsTuple?: []; params?: {} }
    'e2ee.devices': { paramsTuple?: []; params?: {} }
    'e2ee.current_device': { paramsTuple?: []; params?: {} }
    'door.pass_key': { paramsTuple?: []; params?: {} }
    'door.card': { paramsTuple?: []; params?: {} }
    'door.invitations': { paramsTuple?: []; params?: {} }
    'account_setup.create': { paramsTuple?: []; params?: {} }
    'security.show': { paramsTuple?: []; params?: {} }
    'appearance.show': { paramsTuple?: []; params?: {} }
    'messages.show': { paramsTuple?: []; params?: {} }
    'account.delete': { paramsTuple?: []; params?: {} }
    'security.confirm': { paramsTuple?: []; params?: {} }
    'security.confirm_link_sent': { paramsTuple?: []; params?: {} }
    'sign_in_email.show_confirm': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'sign_in_email.show': { paramsTuple?: []; params?: {} }
    'phone.show': { paramsTuple?: []; params?: {} }
    'security.setup_two_factor': { paramsTuple?: []; params?: {} }
    'security.recovery_key': { paramsTuple?: []; params?: {} }
    'two_factor_sms.show': { paramsTuple?: []; params?: {} }
    'event_stream': { paramsTuple?: []; params?: {} }
    'mail.ready': { paramsTuple?: []; params?: {} }
    'mail.oauth.go': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'mail.oauth.callback': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'mail': { paramsTuple?: []; params?: {} }
    'mail.page': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
    'mail.settings': { paramsTuple?: []; params?: {} }
    'mail.settings.tab': { paramsTuple: [ParamValue]; params: {'tab': ParamValue} }
    'mail.state': { paramsTuple?: []; params?: {} }
    'mail.encryption.show': { paramsTuple?: []; params?: {} }
    'mail.tunnel.hear': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.folders': { paramsTuple?: []; params?: {} }
    'mail.messages.index': { paramsTuple?: []; params?: {} }
    'mail.messages.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.eml': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.invites.ics': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.vacation.show': { paramsTuple?: []; params?: {} }
    'mail.vacation.show_mailbox': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.responders.index': { paramsTuple?: []; params?: {} }
    'mail.settings_home.show': { paramsTuple?: []; params?: {} }
    'mail.custom_folders.index': { paramsTuple?: []; params?: {} }
    'mail.labels.index': { paramsTuple?: []; params?: {} }
    'mail.search.changes': { paramsTuple?: []; params?: {} }
    'mail.search.ids': { paramsTuple?: []; params?: {} }
    'mail.attachments.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.contacts.index': { paramsTuple?: []; params?: {} }
    'mail.templates.index': { paramsTuple?: []; params?: {} }
    'mail.trusted_senders.index': { paramsTuple?: []; params?: {} }
    'mail.accounts.index': { paramsTuple?: []; params?: {} }
    'mail.accounts.syncing': { paramsTuple?: []; params?: {} }
    'mail.proton.mail_apps': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.rules.index': { paramsTuple?: []; params?: {} }
    'mail.rules.inbox': { paramsTuple?: []; params?: {} }
    'mail.ai.index': { paramsTuple?: []; params?: {} }
    'calendar': { paramsTuple?: []; params?: {} }
    'calendar.page': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
    'calendar.settings': { paramsTuple?: []; params?: {} }
    'calendar.settings.tab': { paramsTuple: [ParamValue]; params: {'tab': ParamValue} }
    'calendar.sync': { paramsTuple?: []; params?: {} }
    'calendar.calendars.index': { paramsTuple?: []; params?: {} }
    'calendar.calendars.shares': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.events.search': { paramsTuple?: []; params?: {} }
    'calendar.events.index': { paramsTuple?: []; params?: {} }
    'calendar.events.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.feeds.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
  }
  POST: {
    'start.store': { paramsTuple?: []; params?: {} }
    'auth_entry.store': { paramsTuple?: []; params?: {} }
    'session.store': { paramsTuple?: []; params?: {} }
    'session.send_link': { paramsTuple?: []; params?: {} }
    'auth_entry.store_phone': { paramsTuple?: []; params?: {} }
    'auth_entry.store_code': { paramsTuple?: []; params?: {} }
    'auth_entry.store_verify': { paramsTuple?: []; params?: {} }
    'auth_entry.send_text': { paramsTuple?: []; params?: {} }
    'app_sign_in.handoff': { paramsTuple?: []; params?: {} }
    'invites.stop': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'invites.resume': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'invites.one_click': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'magic_link.store': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'e2ee.password_challenge': { paramsTuple?: []; params?: {} }
    'e2ee.confirm_check': { paramsTuple?: []; params?: {} }
    'e2ee.add_unlock_method': { paramsTuple?: []; params?: {} }
    'e2ee.register_device': { paramsTuple?: []; params?: {} }
    'e2ee.renew_keys': { paramsTuple?: []; params?: {} }
    'door.passes': { paramsTuple?: []; params?: {} }
    'door.cards_off': { paramsTuple?: []; params?: {} }
    'door.proof': { paramsTuple?: []; params?: {} }
    'door.ack': { paramsTuple?: []; params?: {} }
    'push.store': { paramsTuple?: []; params?: {} }
    'messages.update_requests': { paramsTuple?: []; params?: {} }
    'messages.update_username': { paramsTuple?: []; params?: {} }
    'messages.remove_username': { paramsTuple?: []; params?: {} }
    'security.store_confirm': { paramsTuple?: []; params?: {} }
    'security.send_confirm_link': { paramsTuple?: []; params?: {} }
    'security.send_confirm_text': { paramsTuple?: []; params?: {} }
    'sign_in_email.confirm': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'sign_in_email.send_link': { paramsTuple?: []; params?: {} }
    'sign_in_email.cancel': { paramsTuple?: []; params?: {} }
    'phone.send_code': { paramsTuple?: []; params?: {} }
    'phone.verify': { paramsTuple?: []; params?: {} }
    'phone.cancel': { paramsTuple?: []; params?: {} }
    'phone.destroy': { paramsTuple?: []; params?: {} }
    'security.update_password': { paramsTuple?: []; params?: {} }
    'security.enable_two_factor': { paramsTuple?: []; params?: {} }
    'security.disable_two_factor': { paramsTuple?: []; params?: {} }
    'security.regenerate_recovery_codes': { paramsTuple?: []; params?: {} }
    'two_factor_sms.send_code': { paramsTuple?: []; params?: {} }
    'two_factor_sms.verify': { paramsTuple?: []; params?: {} }
    'two_factor_sms.cancel': { paramsTuple?: []; params?: {} }
    'two_factor_sms.send_disable_code': { paramsTuple?: []; params?: {} }
    'two_factor_sms.disable': { paramsTuple?: []; params?: {} }
    'session.destroy': { paramsTuple?: []; params?: {} }
    'subscribe': { paramsTuple?: []; params?: {} }
    'unsubscribe': { paramsTuple?: []; params?: {} }
    'mail.messages.images': { paramsTuple?: []; params?: {} }
    'mail.device': { paramsTuple?: []; params?: {} }
    'mail.tunnel.open': { paramsTuple?: []; params?: {} }
    'mail.tunnel.say': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.restore': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.drafts.edit_as_new': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.mark_all_read': { paramsTuple: [ParamValue]; params: {'folder': ParamValue} }
    'mail.messages.snooze': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.unsnooze': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.mute': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.open_eml': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.unsubscribe': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.block': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.invites.rsvp': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.responders.store': { paramsTuple?: []; params?: {} }
    'mail.settings_home.store': { paramsTuple?: []; params?: {} }
    'mail.custom_folders.store': { paramsTuple?: []; params?: {} }
    'mail.labels.store': { paramsTuple?: []; params?: {} }
    'mail.drafts.cancel_send': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.bulk': { paramsTuple?: []; params?: {} }
    'mail.wakes.store': { paramsTuple?: []; params?: {} }
    'mail.drafts.store': { paramsTuple?: []; params?: {} }
    'mail.drafts.send': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.attachments.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.templates.store': { paramsTuple?: []; params?: {} }
    'mail.trusted_senders.store': { paramsTuple?: []; params?: {} }
    'mail.accounts.store': { paramsTuple?: []; params?: {} }
    'mail.accounts.sync': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.accounts.sync_all': { paramsTuple?: []; params?: {} }
    'mail.oauth.start': { paramsTuple: [ParamValue]; params: {'provider': ParamValue} }
    'mail.oauth.claim': { paramsTuple?: []; params?: {} }
    'mail.yahoo.sign_in': { paramsTuple?: []; params?: {} }
    'mail.gmail.sign_in': { paramsTuple?: []; params?: {} }
    'mail.proton_mail.begin': { paramsTuple?: []; params?: {} }
    'mail.proton_mail.continue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.proton.begin': { paramsTuple?: []; params?: {} }
    'mail.proton.continue': { paramsTuple: [ParamValue]; params: {'loginId': ParamValue} }
    'mail.proton.adopt': { paramsTuple?: []; params?: {} }
    'mail.rules.store': { paramsTuple?: []; params?: {} }
    'mail.rules.preview': { paramsTuple?: []; params?: {} }
    'mail.rules.apply': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.rules.reorder': { paramsTuple?: []; params?: {} }
    'mail.rules.run': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.ai.download': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'mail.ai.try': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'mail.ai.ask': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'calendar.calendars.store': { paramsTuple?: []; params?: {} }
    'calendar.calendars.share': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.calendars.create_feed': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.calendars.refresh': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.invitations.accept': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.events.store': { paramsTuple?: []; params?: {} }
    'calendar.events.import': { paramsTuple?: []; params?: {} }
  }
  PUT: {
    'e2ee.set_identity': { paramsTuple?: []; params?: {} }
    'e2ee.replace_recovery_key': { paramsTuple?: []; params?: {} }
    'mail.encryption.update': { paramsTuple?: []; params?: {} }
    'mail.messages.labels': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.vacation.update': { paramsTuple?: []; params?: {} }
    'mail.vacation.update_mailbox': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.mirror.update': { paramsTuple?: []; params?: {} }
    'mail.custom_folders.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.labels.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.drafts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.templates.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.accounts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.rules.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.alarm_settings.upsert': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.events.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  DELETE: {
    'e2ee.delete_unlock_method': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'e2ee.revoke_device': { paramsTuple: [ParamValue]; params: {'deviceId': ParamValue} }
    'push.destroy': { paramsTuple?: []; params?: {} }
    'account.destroy': { paramsTuple?: []; params?: {} }
    'mail.tunnel.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.messages.empty_trash': { paramsTuple?: []; params?: {} }
    'mail.responders.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.settings_home.destroy': { paramsTuple?: []; params?: {} }
    'mail.custom_folders.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.labels.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.attachments.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.templates.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.trusted_senders.destroy': { paramsTuple?: []; params?: {} }
    'mail.accounts.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.proton_mail.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.proton.cancel': { paramsTuple: [ParamValue]; params: {'loginId': ParamValue} }
    'mail.rules.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mail.ai.destroy': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'calendar.calendars.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.calendars.unshare': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'shareId': ParamValue} }
    'calendar.calendars.delete_feed': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.invitations.decline': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.alarm_settings.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.events.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  PATCH: {
    'mail.messages.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.settings.update': { paramsTuple?: []; params?: {} }
    'calendar.calendars.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendar.calendars.update_share': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'shareId': ParamValue} }
  }
}
declare module '@adonisjs/core/types/http' {
  export interface RoutesList extends ScannedRoutes {}
}
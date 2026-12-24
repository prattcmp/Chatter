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
    'app_sign_in.callback': { paramsTuple?: []; params?: {} }
    'app_sign_in.handoff': { paramsTuple?: []; params?: {} }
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
    'security.confirm': { paramsTuple?: []; params?: {} }
    'security.store_confirm': { paramsTuple?: []; params?: {} }
    'security.send_confirm_link': { paramsTuple?: []; params?: {} }
    'security.confirm_link_sent': { paramsTuple?: []; params?: {} }
    'security.send_confirm_text': { paramsTuple?: []; params?: {} }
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
    'security.confirm': { paramsTuple?: []; params?: {} }
    'security.confirm_link_sent': { paramsTuple?: []; params?: {} }
    'phone.show': { paramsTuple?: []; params?: {} }
    'security.setup_two_factor': { paramsTuple?: []; params?: {} }
    'security.recovery_key': { paramsTuple?: []; params?: {} }
    'two_factor_sms.show': { paramsTuple?: []; params?: {} }
    'event_stream': { paramsTuple?: []; params?: {} }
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
    'security.confirm': { paramsTuple?: []; params?: {} }
    'security.confirm_link_sent': { paramsTuple?: []; params?: {} }
    'phone.show': { paramsTuple?: []; params?: {} }
    'security.setup_two_factor': { paramsTuple?: []; params?: {} }
    'security.recovery_key': { paramsTuple?: []; params?: {} }
    'two_factor_sms.show': { paramsTuple?: []; params?: {} }
    'event_stream': { paramsTuple?: []; params?: {} }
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
  }
  PUT: {
    'e2ee.set_identity': { paramsTuple?: []; params?: {} }
    'e2ee.replace_recovery_key': { paramsTuple?: []; params?: {} }
  }
  DELETE: {
    'e2ee.delete_unlock_method': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'e2ee.revoke_device': { paramsTuple: [ParamValue]; params: {'deviceId': ParamValue} }
    'push.destroy': { paramsTuple?: []; params?: {} }
  }
}
declare module '@adonisjs/core/types/http' {
  export interface RoutesList extends ScannedRoutes {}
}
/* eslint-disable prettier/prettier */
import type { AdonisEndpoint } from '@tuyau/core/types'
import type { Registry } from './schema.d.ts'
import type { ApiDefinition } from './tree.d.ts'

export type { Route, Path } from './schema.d.ts'

const placeholder: any = {}

const routes = {
  'health': {
    methods: ["GET","HEAD"],
    pattern: '/health',
    tokens: [[0,"health"]],
    types: placeholder as Registry['health']['types'],
  },
  'well_known.aasa': {
    methods: ["GET","HEAD"],
    pattern: '/.well-known/apple-app-site-association',
    tokens: [[0,".well-known"],[0,"apple-app-site-association"]],
    types: placeholder as Registry['well_known.aasa']['types'],
  },
  'app_state.show': {
    methods: ["GET","HEAD"],
    pattern: '/app-state',
    tokens: [[0,"app-state"]],
    types: placeholder as Registry['app_state.show']['types'],
  },
  'start.create': {
    methods: ["GET","HEAD"],
    pattern: '/start',
    tokens: [[0,"start"]],
    types: placeholder as Registry['start.create']['types'],
  },
  'start.store': {
    methods: ["POST"],
    pattern: '/start',
    tokens: [[0,"start"]],
    types: placeholder as Registry['start.store']['types'],
  },
  'auth_entry.create': {
    methods: ["GET","HEAD"],
    pattern: '/login',
    tokens: [[0,"login"]],
    types: placeholder as Registry['auth_entry.create']['types'],
  },
  'auth_entry.store': {
    methods: ["POST"],
    pattern: '/login',
    tokens: [[0,"login"]],
    types: placeholder as Registry['auth_entry.store']['types'],
  },
  'session.create': {
    methods: ["GET","HEAD"],
    pattern: '/login/password',
    tokens: [[0,"login"],[0,"password"]],
    types: placeholder as Registry['session.create']['types'],
  },
  'session.store': {
    methods: ["POST"],
    pattern: '/login/password',
    tokens: [[0,"login"],[0,"password"]],
    types: placeholder as Registry['session.store']['types'],
  },
  'session.send_link': {
    methods: ["POST"],
    pattern: '/login/link',
    tokens: [[0,"login"],[0,"link"]],
    types: placeholder as Registry['session.send_link']['types'],
  },
  'auth_entry.store_phone': {
    methods: ["POST"],
    pattern: '/login/phone',
    tokens: [[0,"login"],[0,"phone"]],
    types: placeholder as Registry['auth_entry.store_phone']['types'],
  },
  'auth_entry.check_phone': {
    methods: ["GET","HEAD"],
    pattern: '/login/code',
    tokens: [[0,"login"],[0,"code"]],
    types: placeholder as Registry['auth_entry.check_phone']['types'],
  },
  'auth_entry.store_code': {
    methods: ["POST"],
    pattern: '/login/code',
    tokens: [[0,"login"],[0,"code"]],
    types: placeholder as Registry['auth_entry.store_code']['types'],
  },
  'auth_entry.verify': {
    methods: ["GET","HEAD"],
    pattern: '/login/verify',
    tokens: [[0,"login"],[0,"verify"]],
    types: placeholder as Registry['auth_entry.verify']['types'],
  },
  'auth_entry.store_verify': {
    methods: ["POST"],
    pattern: '/login/verify',
    tokens: [[0,"login"],[0,"verify"]],
    types: placeholder as Registry['auth_entry.store_verify']['types'],
  },
  'auth_entry.send_text': {
    methods: ["POST"],
    pattern: '/login/verify/text',
    tokens: [[0,"login"],[0,"verify"],[0,"text"]],
    types: placeholder as Registry['auth_entry.send_text']['types'],
  },
  'auth_entry.check_email': {
    methods: ["GET","HEAD"],
    pattern: '/auth/check-email',
    tokens: [[0,"auth"],[0,"check-email"]],
    types: placeholder as Registry['auth_entry.check_email']['types'],
  },
  'social.redirect': {
    methods: ["GET","HEAD"],
    pattern: '/auth/:provider/redirect',
    tokens: [[0,"auth"],[1,"provider"],[0,"redirect"]],
    types: placeholder as Registry['social.redirect']['types'],
  },
  'social.callback': {
    methods: ["GET","HEAD"],
    pattern: '/auth/:provider/callback',
    tokens: [[0,"auth"],[1,"provider"],[0,"callback"]],
    types: placeholder as Registry['social.callback']['types'],
  },
  'social.app_redirect': {
    methods: ["GET","HEAD"],
    pattern: '/auth/:provider/app',
    tokens: [[0,"auth"],[1,"provider"],[0,"app"]],
    types: placeholder as Registry['social.app_redirect']['types'],
  },
  'app_sign_in.callback': {
    methods: ["GET","HEAD"],
    pattern: '/auth/app-callback',
    tokens: [[0,"auth"],[0,"app-callback"]],
    types: placeholder as Registry['app_sign_in.callback']['types'],
  },
  'app_sign_in.handoff': {
    methods: ["POST"],
    pattern: '/auth/app-handoff',
    tokens: [[0,"auth"],[0,"app-handoff"]],
    types: placeholder as Registry['app_sign_in.handoff']['types'],
  },
  'invites.show': {
    methods: ["GET","HEAD"],
    pattern: '/invites/stop/:key',
    tokens: [[0,"invites"],[0,"stop"],[1,"key"]],
    types: placeholder as Registry['invites.show']['types'],
  },
  'invites.stop': {
    methods: ["POST"],
    pattern: '/invites/stop/:key',
    tokens: [[0,"invites"],[0,"stop"],[1,"key"]],
    types: placeholder as Registry['invites.stop']['types'],
  },
  'invites.resume': {
    methods: ["POST"],
    pattern: '/invites/stop/:key/resume',
    tokens: [[0,"invites"],[0,"stop"],[1,"key"],[0,"resume"]],
    types: placeholder as Registry['invites.resume']['types'],
  },
  'invites.one_click': {
    methods: ["POST"],
    pattern: '/invites/stop/:key/one-click',
    tokens: [[0,"invites"],[0,"stop"],[1,"key"],[0,"one-click"]],
    types: placeholder as Registry['invites.one_click']['types'],
  },
  'magic_link.show': {
    methods: ["GET","HEAD"],
    pattern: '/auth/magic/:token',
    tokens: [[0,"auth"],[0,"magic"],[1,"token"]],
    types: placeholder as Registry['magic_link.show']['types'],
  },
  'magic_link.store': {
    methods: ["POST"],
    pattern: '/auth/magic/:token',
    tokens: [[0,"auth"],[0,"magic"],[1,"token"]],
    types: placeholder as Registry['magic_link.store']['types'],
  },
  'legal.terms': {
    methods: ["GET","HEAD"],
    pattern: '/terms',
    tokens: [[0,"terms"]],
    types: placeholder as Registry['legal.terms']['types'],
  },
  'legal.privacy': {
    methods: ["GET","HEAD"],
    pattern: '/privacy',
    tokens: [[0,"privacy"]],
    types: placeholder as Registry['legal.privacy']['types'],
  },
  'chats': {
    methods: ["GET","HEAD"],
    pattern: '/chats',
    tokens: [[0,"chats"]],
    types: placeholder as Registry['chats']['types'],
  },
  'e2ee.identity': {
    methods: ["GET","HEAD"],
    pattern: '/e2ee/identity',
    tokens: [[0,"e2ee"],[0,"identity"]],
    types: placeholder as Registry['e2ee.identity']['types'],
  },
  'e2ee.set_identity': {
    methods: ["PUT"],
    pattern: '/e2ee/identity',
    tokens: [[0,"e2ee"],[0,"identity"]],
    types: placeholder as Registry['e2ee.set_identity']['types'],
  },
  'e2ee.password_challenge': {
    methods: ["POST"],
    pattern: '/e2ee/password-challenge',
    tokens: [[0,"e2ee"],[0,"password-challenge"]],
    types: placeholder as Registry['e2ee.password_challenge']['types'],
  },
  'e2ee.add_unlock_method': {
    methods: ["POST"],
    pattern: '/e2ee/unlock-methods',
    tokens: [[0,"e2ee"],[0,"unlock-methods"]],
    types: placeholder as Registry['e2ee.add_unlock_method']['types'],
  },
  'e2ee.delete_unlock_method': {
    methods: ["DELETE"],
    pattern: '/e2ee/unlock-methods/:id',
    tokens: [[0,"e2ee"],[0,"unlock-methods"],[1,"id"]],
    types: placeholder as Registry['e2ee.delete_unlock_method']['types'],
  },
  'e2ee.replace_recovery_key': {
    methods: ["PUT"],
    pattern: '/e2ee/recovery-key',
    tokens: [[0,"e2ee"],[0,"recovery-key"]],
    types: placeholder as Registry['e2ee.replace_recovery_key']['types'],
  },
  'e2ee.devices': {
    methods: ["GET","HEAD"],
    pattern: '/e2ee/devices',
    tokens: [[0,"e2ee"],[0,"devices"]],
    types: placeholder as Registry['e2ee.devices']['types'],
  },
  'e2ee.register_device': {
    methods: ["POST"],
    pattern: '/e2ee/devices',
    tokens: [[0,"e2ee"],[0,"devices"]],
    types: placeholder as Registry['e2ee.register_device']['types'],
  },
  'e2ee.current_device': {
    methods: ["GET","HEAD"],
    pattern: '/e2ee/devices/current',
    tokens: [[0,"e2ee"],[0,"devices"],[0,"current"]],
    types: placeholder as Registry['e2ee.current_device']['types'],
  },
  'e2ee.renew_keys': {
    methods: ["POST"],
    pattern: '/e2ee/devices/current/prekeys',
    tokens: [[0,"e2ee"],[0,"devices"],[0,"current"],[0,"prekeys"]],
    types: placeholder as Registry['e2ee.renew_keys']['types'],
  },
  'e2ee.revoke_device': {
    methods: ["DELETE"],
    pattern: '/e2ee/devices/:deviceId',
    tokens: [[0,"e2ee"],[0,"devices"],[1,"deviceId"]],
    types: placeholder as Registry['e2ee.revoke_device']['types'],
  },
  'door.pass_key': {
    methods: ["GET","HEAD"],
    pattern: '/door/pass-key',
    tokens: [[0,"door"],[0,"pass-key"]],
    types: placeholder as Registry['door.pass_key']['types'],
  },
  'door.passes': {
    methods: ["POST"],
    pattern: '/door/passes',
    tokens: [[0,"door"],[0,"passes"]],
    types: placeholder as Registry['door.passes']['types'],
  },
  'door.card': {
    methods: ["GET","HEAD"],
    pattern: '/door/card',
    tokens: [[0,"door"],[0,"card"]],
    types: placeholder as Registry['door.card']['types'],
  },
  'door.cards_off': {
    methods: ["POST"],
    pattern: '/door/cards/off',
    tokens: [[0,"door"],[0,"cards"],[0,"off"]],
    types: placeholder as Registry['door.cards_off']['types'],
  },
  'door.proof': {
    methods: ["POST"],
    pattern: '/door/proof',
    tokens: [[0,"door"],[0,"proof"]],
    types: placeholder as Registry['door.proof']['types'],
  },
  'door.invitations': {
    methods: ["GET","HEAD"],
    pattern: '/door/invitations',
    tokens: [[0,"door"],[0,"invitations"]],
    types: placeholder as Registry['door.invitations']['types'],
  },
  'door.ack': {
    methods: ["POST"],
    pattern: '/door/invitations/ack',
    tokens: [[0,"door"],[0,"invitations"],[0,"ack"]],
    types: placeholder as Registry['door.ack']['types'],
  },
  'push.store': {
    methods: ["POST"],
    pattern: '/push/registration',
    tokens: [[0,"push"],[0,"registration"]],
    types: placeholder as Registry['push.store']['types'],
  },
  'push.destroy': {
    methods: ["DELETE"],
    pattern: '/push/registration',
    tokens: [[0,"push"],[0,"registration"]],
    types: placeholder as Registry['push.destroy']['types'],
  },
  'account_setup.create': {
    methods: ["GET","HEAD"],
    pattern: '/account/setup',
    tokens: [[0,"account"],[0,"setup"]],
    types: placeholder as Registry['account_setup.create']['types'],
  },
  'security.show': {
    methods: ["GET","HEAD"],
    pattern: '/settings/security',
    tokens: [[0,"settings"],[0,"security"]],
    types: placeholder as Registry['security.show']['types'],
  },
  'appearance.show': {
    methods: ["GET","HEAD"],
    pattern: '/settings/appearance',
    tokens: [[0,"settings"],[0,"appearance"]],
    types: placeholder as Registry['appearance.show']['types'],
  },
  'messages.show': {
    methods: ["GET","HEAD"],
    pattern: '/settings/messages',
    tokens: [[0,"settings"],[0,"messages"]],
    types: placeholder as Registry['messages.show']['types'],
  },
  'messages.update_requests': {
    methods: ["POST"],
    pattern: '/settings/messages/requests',
    tokens: [[0,"settings"],[0,"messages"],[0,"requests"]],
    types: placeholder as Registry['messages.update_requests']['types'],
  },
  'messages.update_username': {
    methods: ["POST"],
    pattern: '/settings/messages/username',
    tokens: [[0,"settings"],[0,"messages"],[0,"username"]],
    types: placeholder as Registry['messages.update_username']['types'],
  },
  'messages.remove_username': {
    methods: ["POST"],
    pattern: '/settings/messages/username/remove',
    tokens: [[0,"settings"],[0,"messages"],[0,"username"],[0,"remove"]],
    types: placeholder as Registry['messages.remove_username']['types'],
  },
  'security.confirm': {
    methods: ["GET","HEAD"],
    pattern: '/settings/security/confirm',
    tokens: [[0,"settings"],[0,"security"],[0,"confirm"]],
    types: placeholder as Registry['security.confirm']['types'],
  },
  'security.store_confirm': {
    methods: ["POST"],
    pattern: '/settings/security/confirm',
    tokens: [[0,"settings"],[0,"security"],[0,"confirm"]],
    types: placeholder as Registry['security.store_confirm']['types'],
  },
  'security.send_confirm_link': {
    methods: ["POST"],
    pattern: '/settings/security/confirm/link',
    tokens: [[0,"settings"],[0,"security"],[0,"confirm"],[0,"link"]],
    types: placeholder as Registry['security.send_confirm_link']['types'],
  },
  'security.confirm_link_sent': {
    methods: ["GET","HEAD"],
    pattern: '/settings/security/confirm/link',
    tokens: [[0,"settings"],[0,"security"],[0,"confirm"],[0,"link"]],
    types: placeholder as Registry['security.confirm_link_sent']['types'],
  },
  'security.send_confirm_text': {
    methods: ["POST"],
    pattern: '/settings/security/confirm/text',
    tokens: [[0,"settings"],[0,"security"],[0,"confirm"],[0,"text"]],
    types: placeholder as Registry['security.send_confirm_text']['types'],
  },
  'phone.show': {
    methods: ["GET","HEAD"],
    pattern: '/settings/phone',
    tokens: [[0,"settings"],[0,"phone"]],
    types: placeholder as Registry['phone.show']['types'],
  },
  'phone.send_code': {
    methods: ["POST"],
    pattern: '/settings/phone',
    tokens: [[0,"settings"],[0,"phone"]],
    types: placeholder as Registry['phone.send_code']['types'],
  },
  'phone.verify': {
    methods: ["POST"],
    pattern: '/settings/phone/verify',
    tokens: [[0,"settings"],[0,"phone"],[0,"verify"]],
    types: placeholder as Registry['phone.verify']['types'],
  },
  'phone.cancel': {
    methods: ["POST"],
    pattern: '/settings/phone/cancel',
    tokens: [[0,"settings"],[0,"phone"],[0,"cancel"]],
    types: placeholder as Registry['phone.cancel']['types'],
  },
  'phone.destroy': {
    methods: ["POST"],
    pattern: '/settings/phone/remove',
    tokens: [[0,"settings"],[0,"phone"],[0,"remove"]],
    types: placeholder as Registry['phone.destroy']['types'],
  },
  'security.update_password': {
    methods: ["POST"],
    pattern: '/settings/security/password',
    tokens: [[0,"settings"],[0,"security"],[0,"password"]],
    types: placeholder as Registry['security.update_password']['types'],
  },
  'security.setup_two_factor': {
    methods: ["GET","HEAD"],
    pattern: '/settings/security/two-factor',
    tokens: [[0,"settings"],[0,"security"],[0,"two-factor"]],
    types: placeholder as Registry['security.setup_two_factor']['types'],
  },
  'security.enable_two_factor': {
    methods: ["POST"],
    pattern: '/settings/security/two-factor',
    tokens: [[0,"settings"],[0,"security"],[0,"two-factor"]],
    types: placeholder as Registry['security.enable_two_factor']['types'],
  },
  'security.disable_two_factor': {
    methods: ["POST"],
    pattern: '/settings/security/two-factor/disable',
    tokens: [[0,"settings"],[0,"security"],[0,"two-factor"],[0,"disable"]],
    types: placeholder as Registry['security.disable_two_factor']['types'],
  },
  'security.regenerate_recovery_codes': {
    methods: ["POST"],
    pattern: '/settings/security/two-factor/recovery-codes',
    tokens: [[0,"settings"],[0,"security"],[0,"two-factor"],[0,"recovery-codes"]],
    types: placeholder as Registry['security.regenerate_recovery_codes']['types'],
  },
  'security.recovery_key': {
    methods: ["GET","HEAD"],
    pattern: '/settings/security/recovery-key',
    tokens: [[0,"settings"],[0,"security"],[0,"recovery-key"]],
    types: placeholder as Registry['security.recovery_key']['types'],
  },
  'two_factor_sms.show': {
    methods: ["GET","HEAD"],
    pattern: '/settings/security/two-factor/sms',
    tokens: [[0,"settings"],[0,"security"],[0,"two-factor"],[0,"sms"]],
    types: placeholder as Registry['two_factor_sms.show']['types'],
  },
  'two_factor_sms.send_code': {
    methods: ["POST"],
    pattern: '/settings/security/two-factor/sms',
    tokens: [[0,"settings"],[0,"security"],[0,"two-factor"],[0,"sms"]],
    types: placeholder as Registry['two_factor_sms.send_code']['types'],
  },
  'two_factor_sms.verify': {
    methods: ["POST"],
    pattern: '/settings/security/two-factor/sms/verify',
    tokens: [[0,"settings"],[0,"security"],[0,"two-factor"],[0,"sms"],[0,"verify"]],
    types: placeholder as Registry['two_factor_sms.verify']['types'],
  },
  'two_factor_sms.cancel': {
    methods: ["POST"],
    pattern: '/settings/security/two-factor/sms/cancel',
    tokens: [[0,"settings"],[0,"security"],[0,"two-factor"],[0,"sms"],[0,"cancel"]],
    types: placeholder as Registry['two_factor_sms.cancel']['types'],
  },
  'two_factor_sms.send_disable_code': {
    methods: ["POST"],
    pattern: '/settings/security/two-factor/sms/code',
    tokens: [[0,"settings"],[0,"security"],[0,"two-factor"],[0,"sms"],[0,"code"]],
    types: placeholder as Registry['two_factor_sms.send_disable_code']['types'],
  },
  'two_factor_sms.disable': {
    methods: ["POST"],
    pattern: '/settings/security/two-factor/sms/disable',
    tokens: [[0,"settings"],[0,"security"],[0,"two-factor"],[0,"sms"],[0,"disable"]],
    types: placeholder as Registry['two_factor_sms.disable']['types'],
  },
  'session.destroy': {
    methods: ["POST"],
    pattern: '/logout',
    tokens: [[0,"logout"]],
    types: placeholder as Registry['session.destroy']['types'],
  },
  'event_stream': {
    methods: ["GET","HEAD"],
    pattern: '/__transmit/events',
    tokens: [[0,"__transmit"],[0,"events"]],
    types: placeholder as Registry['event_stream']['types'],
  },
  'subscribe': {
    methods: ["POST"],
    pattern: '/__transmit/subscribe',
    tokens: [[0,"__transmit"],[0,"subscribe"]],
    types: placeholder as Registry['subscribe']['types'],
  },
  'unsubscribe': {
    methods: ["POST"],
    pattern: '/__transmit/unsubscribe',
    tokens: [[0,"__transmit"],[0,"unsubscribe"]],
    types: placeholder as Registry['unsubscribe']['types'],
  },
} as const satisfies Record<string, AdonisEndpoint>

export { routes }

export const registry = {
  routes,
  $tree: {} as ApiDefinition,
}

declare module '@tuyau/core/types' {
  export interface UserRegistry {
    routes: typeof routes
    $tree: ApiDefinition
  }
}

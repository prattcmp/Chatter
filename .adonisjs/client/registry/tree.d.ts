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
    callback: typeof routes['app_sign_in.callback']
    handoff: typeof routes['app_sign_in.handoff']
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
}

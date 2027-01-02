/* eslint-disable prettier/prettier */
/// <reference path="../manifest.d.ts" />

import type { ExtractBody, ExtractErrorResponse, ExtractQuery, ExtractQueryForGet, ExtractRawResponse, ExtractResponse, Method, PathWithRegistry, PatternsByMethod, RouteWithRegistry } from '@tuyau/core/types'
import type { InferInput, SimpleError } from '@vinejs/vine/types'
import type { routes } from './index.ts'

export type ParamValue = string | number | bigint | boolean

export interface Registry {
  'health': {
    methods: ["GET","HEAD"]
    pattern: '/health'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
      rawResponse: ExtractRawResponse<unknown>
    }
  }
  'well_known.aasa': {
    methods: ["GET","HEAD"]
    pattern: '/.well-known/apple-app-site-association'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/well_known_controller').default['appleAppSiteAssociation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/well_known_controller').default['appleAppSiteAssociation']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/well_known_controller').default['appleAppSiteAssociation']>>>
    }
  }
  'app_state.show': {
    methods: ["GET","HEAD"]
    pattern: '/app-state'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/app_state_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/app_state_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/app_state_controller').default['show']>>>
    }
  }
  'start.create': {
    methods: ["GET","HEAD"]
    pattern: '/start'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/start_controller').default['create']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/start_controller').default['create']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/start_controller').default['create']>>>
    }
  }
  'start.store': {
    methods: ["POST"]
    pattern: '/start'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').nameValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').nameValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/start_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/start_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/start_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'auth_entry.create': {
    methods: ["GET","HEAD"]
    pattern: '/login'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['create']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['create']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['create']>>>
    }
  }
  'auth_entry.store': {
    methods: ["POST"]
    pattern: '/login'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').emailValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').emailValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'session.create': {
    methods: ["GET","HEAD"]
    pattern: '/login/password'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/session_controller').default['create']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/session_controller').default['create']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/session_controller').default['create']>>>
    }
  }
  'session.store': {
    methods: ["POST"]
    pattern: '/login/password'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').loginValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').loginValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/session_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/session_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/session_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'session.send_link': {
    methods: ["POST"]
    pattern: '/login/link'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/session_controller').default['sendLink']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/session_controller').default['sendLink']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/session_controller').default['sendLink']>>>
    }
  }
  'auth_entry.store_phone': {
    methods: ["POST"]
    pattern: '/login/phone'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').phoneValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').phoneValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['storePhone']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['storePhone']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['storePhone']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'auth_entry.check_phone': {
    methods: ["GET","HEAD"]
    pattern: '/login/code'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['checkPhone']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['checkPhone']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['checkPhone']>>>
    }
  }
  'auth_entry.store_code': {
    methods: ["POST"]
    pattern: '/login/code'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').phoneCodeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').phoneCodeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['storeCode']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['storeCode']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['storeCode']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'auth_entry.verify': {
    methods: ["GET","HEAD"]
    pattern: '/login/verify'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['verify']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['verify']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['verify']>>>
    }
  }
  'auth_entry.store_verify': {
    methods: ["POST"]
    pattern: '/login/verify'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').twoFactorCodeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').twoFactorCodeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['storeVerify']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['storeVerify']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['storeVerify']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'auth_entry.send_text': {
    methods: ["POST"]
    pattern: '/login/verify/text'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['sendText']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['sendText']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['sendText']>>>
    }
  }
  'auth_entry.check_email': {
    methods: ["GET","HEAD"]
    pattern: '/auth/check-email'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['checkEmail']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['checkEmail']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth_entry_controller').default['checkEmail']>>>
    }
  }
  'social.redirect': {
    methods: ["GET","HEAD"]
    pattern: '/auth/:provider/redirect'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { provider: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/social_controller').default['redirect']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/social_controller').default['redirect']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/social_controller').default['redirect']>>>
    }
  }
  'social.callback': {
    methods: ["GET","HEAD"]
    pattern: '/auth/:provider/callback'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { provider: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/social_controller').default['callback']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/social_controller').default['callback']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/social_controller').default['callback']>>>
    }
  }
  'social.app_redirect': {
    methods: ["GET","HEAD"]
    pattern: '/auth/:provider/app'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { provider: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/social_controller').default['appRedirect']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/social_controller').default['appRedirect']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/social_controller').default['appRedirect']>>>
    }
  }
  'app_sign_in.handoff': {
    methods: ["POST"]
    pattern: '/auth/app-handoff'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/app_sign_in_controller').default['handoff']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/app_sign_in_controller').default['handoff']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/app_sign_in_controller').default['handoff']>>>
    }
  }
  'app_sign_in.callback': {
    methods: ["GET","HEAD"]
    pattern: '/auth/app-callback'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/app_sign_in_controller').default['callback']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/app_sign_in_controller').default['callback']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/app_sign_in_controller').default['callback']>>>
    }
  }
  'invites.show': {
    methods: ["GET","HEAD"]
    pattern: '/invites/stop/:key'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { key: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['show']>>>
    }
  }
  'invites.stop': {
    methods: ["POST"]
    pattern: '/invites/stop/:key'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { key: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['stop']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['stop']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['stop']>>>
    }
  }
  'invites.resume': {
    methods: ["POST"]
    pattern: '/invites/stop/:key/resume'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { key: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['resume']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['resume']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['resume']>>>
    }
  }
  'invites.one_click': {
    methods: ["POST"]
    pattern: '/invites/stop/:key/one-click'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { key: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['oneClick']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['oneClick']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['oneClick']>>>
    }
  }
  'magic_link.show': {
    methods: ["GET","HEAD"]
    pattern: '/auth/magic/:token'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/magic_link_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/magic_link_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/magic_link_controller').default['show']>>>
    }
  }
  'magic_link.store': {
    methods: ["POST"]
    pattern: '/auth/magic/:token'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/magic_link_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/magic_link_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/magic_link_controller').default['store']>>>
    }
  }
  'legal.terms': {
    methods: ["GET","HEAD"]
    pattern: '/terms'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/legal_pages_controller').default['terms']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/legal_pages_controller').default['terms']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/legal_pages_controller').default['terms']>>>
    }
  }
  'legal.privacy': {
    methods: ["GET","HEAD"]
    pattern: '/privacy'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/legal_pages_controller').default['privacy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/legal_pages_controller').default['privacy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/legal_pages_controller').default['privacy']>>>
    }
  }
  'chats': {
    methods: ["GET","HEAD"]
    pattern: '/chats'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/chats_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/chats_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/chats_controller').default['index']>>>
    }
  }
  'e2ee.identity': {
    methods: ["GET","HEAD"]
    pattern: '/e2ee/identity'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['identity']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['identity']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['identity']>>>
    }
  }
  'e2ee.set_identity': {
    methods: ["PUT"]
    pattern: '/e2ee/identity'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/e2ee').identityValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/e2ee').identityValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['setIdentity']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['setIdentity']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['setIdentity']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'e2ee.password_challenge': {
    methods: ["POST"]
    pattern: '/e2ee/password-challenge'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['passwordChallenge']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['passwordChallenge']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['passwordChallenge']>>>
    }
  }
  'e2ee.confirm_check': {
    methods: ["POST"]
    pattern: '/e2ee/confirm-check'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['confirmCheck']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['confirmCheck']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['confirmCheck']>>>
    }
  }
  'e2ee.add_unlock_method': {
    methods: ["POST"]
    pattern: '/e2ee/unlock-methods'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/e2ee').unlockMethodValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/e2ee').unlockMethodValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['addUnlockMethod']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['addUnlockMethod']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['addUnlockMethod']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'e2ee.delete_unlock_method': {
    methods: ["DELETE"]
    pattern: '/e2ee/unlock-methods/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['deleteUnlockMethod']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['deleteUnlockMethod']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['deleteUnlockMethod']>>>
    }
  }
  'e2ee.replace_recovery_key': {
    methods: ["PUT"]
    pattern: '/e2ee/recovery-key'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/e2ee').unlockMethodValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/e2ee').unlockMethodValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['replaceRecoveryKey']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['replaceRecoveryKey']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['replaceRecoveryKey']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'e2ee.devices': {
    methods: ["GET","HEAD"]
    pattern: '/e2ee/devices'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['devices']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['devices']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['devices']>>>
    }
  }
  'e2ee.register_device': {
    methods: ["POST"]
    pattern: '/e2ee/devices'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/e2ee').deviceValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/e2ee').deviceValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['registerDevice']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['registerDevice']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['registerDevice']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'e2ee.current_device': {
    methods: ["GET","HEAD"]
    pattern: '/e2ee/devices/current'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['currentDevice']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['currentDevice']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['currentDevice']>>>
    }
  }
  'e2ee.renew_keys': {
    methods: ["POST"]
    pattern: '/e2ee/devices/current/prekeys'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/e2ee').prekeysValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/e2ee').prekeysValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['renewKeys']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['renewKeys']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['renewKeys']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'e2ee.revoke_device': {
    methods: ["DELETE"]
    pattern: '/e2ee/devices/:deviceId'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { deviceId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['revokeDevice']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['revokeDevice']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/encryption_controller').default['revokeDevice']>>>
    }
  }
  'door.pass_key': {
    methods: ["GET","HEAD"]
    pattern: '/door/pass-key'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['passKey']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['passKey']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['passKey']>>>
    }
  }
  'door.passes': {
    methods: ["POST"]
    pattern: '/door/passes'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/anonymous').passesValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/anonymous').passesValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['passes']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['passes']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['passes']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'door.card': {
    methods: ["GET","HEAD"]
    pattern: '/door/card'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['card']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['card']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['card']>>>
    }
  }
  'door.cards_off': {
    methods: ["POST"]
    pattern: '/door/cards/off'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['turnOffCards']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['turnOffCards']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['turnOffCards']>>>
    }
  }
  'door.proof': {
    methods: ["POST"]
    pattern: '/door/proof'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/anonymous').proofValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/anonymous').proofValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['proof']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['proof']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['proof']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'door.invitations': {
    methods: ["GET","HEAD"]
    pattern: '/door/invitations'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['invitations']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['invitations']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['invitations']>>>
    }
  }
  'door.ack': {
    methods: ["POST"]
    pattern: '/door/invitations/ack'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/chat').ackValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/chat').ackValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['ack']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['ack']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/front_door_controller').default['ack']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'push.store': {
    methods: ["POST"]
    pattern: '/push/registration'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/push').pushRegistrationValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/push').pushRegistrationValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/push_registrations_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/push_registrations_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/push_registrations_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'push.destroy': {
    methods: ["DELETE"]
    pattern: '/push/registration'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/push_registrations_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/push_registrations_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/push_registrations_controller').default['destroy']>>>
    }
  }
  'account_setup.create': {
    methods: ["GET","HEAD"]
    pattern: '/account/setup'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/account_setup_controller').default['create']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/account_setup_controller').default['create']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/account_setup_controller').default['create']>>>
    }
  }
  'security.show': {
    methods: ["GET","HEAD"]
    pattern: '/settings/security'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['show']>>>
    }
  }
  'appearance.show': {
    methods: ["GET","HEAD"]
    pattern: '/settings/appearance'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/appearance_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/appearance_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/appearance_controller').default['show']>>>
    }
  }
  'messages.show': {
    methods: ["GET","HEAD"]
    pattern: '/settings/messages'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/messages_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/messages_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/messages_controller').default['show']>>>
    }
  }
  'messages.update_requests': {
    methods: ["POST"]
    pattern: '/settings/messages/requests'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').messageRequestsValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').messageRequestsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/messages_controller').default['updateRequests']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/messages_controller').default['updateRequests']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/messages_controller').default['updateRequests']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'messages.update_username': {
    methods: ["POST"]
    pattern: '/settings/messages/username'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').usernameValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').usernameValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/messages_controller').default['updateUsername']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/messages_controller').default['updateUsername']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/messages_controller').default['updateUsername']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'messages.remove_username': {
    methods: ["POST"]
    pattern: '/settings/messages/username/remove'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/messages_controller').default['removeUsername']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/messages_controller').default['removeUsername']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/messages_controller').default['removeUsername']>>>
    }
  }
  'account.delete': {
    methods: ["GET","HEAD"]
    pattern: '/settings/account/delete'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/account_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/account_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/account_controller').default['show']>>>
    }
  }
  'account.destroy': {
    methods: ["DELETE"]
    pattern: '/settings/account'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/account_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/account_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/account_controller').default['destroy']>>>
    }
  }
  'security.confirm': {
    methods: ["GET","HEAD"]
    pattern: '/settings/security/confirm'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['confirm']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['confirm']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['confirm']>>>
    }
  }
  'security.store_confirm': {
    methods: ["POST"]
    pattern: '/settings/security/confirm'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').confirmValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').confirmValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['storeConfirm']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['storeConfirm']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['storeConfirm']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'security.send_confirm_link': {
    methods: ["POST"]
    pattern: '/settings/security/confirm/link'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['sendConfirmLink']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['sendConfirmLink']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['sendConfirmLink']>>>
    }
  }
  'security.confirm_link_sent': {
    methods: ["GET","HEAD"]
    pattern: '/settings/security/confirm/link'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['confirmLinkSent']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['confirmLinkSent']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['confirmLinkSent']>>>
    }
  }
  'security.send_confirm_text': {
    methods: ["POST"]
    pattern: '/settings/security/confirm/text'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['sendConfirmText']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['sendConfirmText']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['sendConfirmText']>>>
    }
  }
  'sign_in_email.show_confirm': {
    methods: ["GET","HEAD"]
    pattern: '/settings/sign-in-email/confirm/:token'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['showConfirm']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['showConfirm']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['showConfirm']>>>
    }
  }
  'sign_in_email.confirm': {
    methods: ["POST"]
    pattern: '/settings/sign-in-email/confirm/:token'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['confirm']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['confirm']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['confirm']>>>
    }
  }
  'sign_in_email.show': {
    methods: ["GET","HEAD"]
    pattern: '/settings/sign-in-email'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['show']>>>
    }
  }
  'sign_in_email.send_link': {
    methods: ["POST"]
    pattern: '/settings/sign-in-email'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').emailValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').emailValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['sendLink']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['sendLink']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['sendLink']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'sign_in_email.cancel': {
    methods: ["POST"]
    pattern: '/settings/sign-in-email/cancel'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['cancel']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['cancel']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/sign_in_email_controller').default['cancel']>>>
    }
  }
  'phone.show': {
    methods: ["GET","HEAD"]
    pattern: '/settings/phone'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['show']>>>
    }
  }
  'phone.send_code': {
    methods: ["POST"]
    pattern: '/settings/phone'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').phoneValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').phoneValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['sendCode']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['sendCode']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['sendCode']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'phone.verify': {
    methods: ["POST"]
    pattern: '/settings/phone/verify'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').phoneCodeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').phoneCodeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['verify']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['verify']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['verify']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'phone.cancel': {
    methods: ["POST"]
    pattern: '/settings/phone/cancel'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['cancel']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['cancel']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['cancel']>>>
    }
  }
  'phone.destroy': {
    methods: ["POST"]
    pattern: '/settings/phone/remove'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/phone_controller').default['destroy']>>>
    }
  }
  'security.update_password': {
    methods: ["POST"]
    pattern: '/settings/security/password'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').changePasswordValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').changePasswordValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['updatePassword']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['updatePassword']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['updatePassword']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'security.setup_two_factor': {
    methods: ["GET","HEAD"]
    pattern: '/settings/security/two-factor'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['setupTwoFactor']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['setupTwoFactor']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['setupTwoFactor']>>>
    }
  }
  'security.enable_two_factor': {
    methods: ["POST"]
    pattern: '/settings/security/two-factor'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').twoFactorCodeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').twoFactorCodeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['enableTwoFactor']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['enableTwoFactor']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['enableTwoFactor']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'security.disable_two_factor': {
    methods: ["POST"]
    pattern: '/settings/security/two-factor/disable'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').twoFactorCodeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').twoFactorCodeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['disableTwoFactor']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['disableTwoFactor']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['disableTwoFactor']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'security.regenerate_recovery_codes': {
    methods: ["POST"]
    pattern: '/settings/security/two-factor/recovery-codes'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').twoFactorCodeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').twoFactorCodeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['regenerateRecoveryCodes']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['regenerateRecoveryCodes']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['regenerateRecoveryCodes']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'security.recovery_key': {
    methods: ["GET","HEAD"]
    pattern: '/settings/security/recovery-key'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['recoveryKey']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['recoveryKey']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['recoveryKey']>>>
    }
  }
  'two_factor_sms.show': {
    methods: ["GET","HEAD"]
    pattern: '/settings/security/two-factor/sms'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['show']>>>
    }
  }
  'two_factor_sms.send_code': {
    methods: ["POST"]
    pattern: '/settings/security/two-factor/sms'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').smsTwoFactorValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').smsTwoFactorValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['sendCode']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['sendCode']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['sendCode']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'two_factor_sms.verify': {
    methods: ["POST"]
    pattern: '/settings/security/two-factor/sms/verify'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').phoneCodeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').phoneCodeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['verify']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['verify']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['verify']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'two_factor_sms.cancel': {
    methods: ["POST"]
    pattern: '/settings/security/two-factor/sms/cancel'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['cancel']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['cancel']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['cancel']>>>
    }
  }
  'two_factor_sms.send_disable_code': {
    methods: ["POST"]
    pattern: '/settings/security/two-factor/sms/code'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['sendDisableCode']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['sendDisableCode']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['sendDisableCode']>>>
    }
  }
  'two_factor_sms.disable': {
    methods: ["POST"]
    pattern: '/settings/security/two-factor/sms/disable'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').smsTwoFactorOffValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').smsTwoFactorOffValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['disable']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['disable']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/two_factor_sms_controller').default['disable']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'session.destroy': {
    methods: ["POST"]
    pattern: '/logout'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/session_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/session_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/session_controller').default['destroy']>>>
    }
  }
  'event_stream': {
    methods: ["GET","HEAD"]
    pattern: '/__transmit/events'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
      rawResponse: ExtractRawResponse<unknown>
    }
  }
  'subscribe': {
    methods: ["POST"]
    pattern: '/__transmit/subscribe'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
      rawResponse: ExtractRawResponse<unknown>
    }
  }
  'unsubscribe': {
    methods: ["POST"]
    pattern: '/__transmit/unsubscribe'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
      rawResponse: ExtractRawResponse<unknown>
    }
  }
  'mail.ready': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/ready'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/ready_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/ready_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/ready_controller').default['show']>>>
    }
  }
  'mail.oauth.go': {
    methods: ["GET","HEAD"]
    pattern: '/mail/oauth/:provider/go'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { provider: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/mail_oauth_controller').default['go']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/mail_oauth_controller').default['go']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/mail_oauth_controller').default['go']>>>
    }
  }
  'mail.oauth.callback': {
    methods: ["GET","HEAD"]
    pattern: '/mail/oauth/:provider/callback'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { provider: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/mail_oauth_controller').default['callback']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/mail_oauth_controller').default['callback']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/mail_oauth_controller').default['callback']>>>
    }
  }
  'mail': {
    methods: ["GET","HEAD"]
    pattern: '/mail'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
      rawResponse: ExtractRawResponse<unknown>
    }
  }
  'mail.page': {
    methods: ["GET","HEAD"]
    pattern: '/mail/*'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { '*': ParamValue[] }
      query: {}
      response: unknown
      errorResponse: unknown
      rawResponse: ExtractRawResponse<unknown>
    }
  }
  'mail.settings': {
    methods: ["GET","HEAD"]
    pattern: '/settings/email'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
      rawResponse: ExtractRawResponse<unknown>
    }
  }
  'mail.settings.tab': {
    methods: ["GET","HEAD"]
    pattern: '/settings/email/:tab'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { tab: ParamValue }
      query: {}
      response: unknown
      errorResponse: unknown
      rawResponse: ExtractRawResponse<unknown>
    }
  }
  'mail.state': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/state'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/state_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/state_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/state_controller').default['show']>>>
    }
  }
  'mail.encryption.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/encryption'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/encryption_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/encryption_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/encryption_controller').default['show']>>>
    }
  }
  'mail.encryption.update': {
    methods: ["PUT"]
    pattern: '/api/mail/encryption'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/encryption_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/encryption_controller').default['update']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/encryption_controller').default['update']>>>
    }
  }
  'mail.messages.images': {
    methods: ["POST"]
    pattern: '/api/mail/images'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').imagesValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').imagesValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['images']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['images']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['images']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.device': {
    methods: ["POST"]
    pattern: '/api/mail/device'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').mailDeviceValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').mailDeviceValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/ready_controller').default['keep']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/ready_controller').default['keep']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/ready_controller').default['keep']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.tunnel.open': {
    methods: ["POST"]
    pattern: '/api/mail/tunnel'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/tunnel_controller').default['open']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/tunnel_controller').default['open']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/tunnel_controller').default['open']>>>
    }
  }
  'mail.tunnel.hear': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/tunnel/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/tunnel_controller').default['hear']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/tunnel_controller').default['hear']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/tunnel_controller').default['hear']>>>
    }
  }
  'mail.tunnel.say': {
    methods: ["POST"]
    pattern: '/api/mail/tunnel/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/tunnel_controller').default['say']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/tunnel_controller').default['say']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/tunnel_controller').default['say']>>>
    }
  }
  'mail.tunnel.close': {
    methods: ["DELETE"]
    pattern: '/api/mail/tunnel/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/tunnel_controller').default['close']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/tunnel_controller').default['close']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/tunnel_controller').default['close']>>>
    }
  }
  'mail.messages.folders': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/folders'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['folders']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['folders']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['folders']>>>
    }
  }
  'mail.messages.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/messages'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/mail/message').listValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.messages.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/messages/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/mail/message').showValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.messages.update': {
    methods: ["PATCH"]
    pattern: '/api/mail/messages/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').updateMessageValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').updateMessageValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.messages.destroy': {
    methods: ["DELETE"]
    pattern: '/api/mail/messages/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['destroy']>>>
    }
  }
  'mail.messages.restore': {
    methods: ["POST"]
    pattern: '/api/mail/messages/:id/restore'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['restore']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['restore']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['restore']>>>
    }
  }
  'mail.drafts.edit_as_new': {
    methods: ["POST"]
    pattern: '/api/mail/messages/:id/edit-as-new'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').itemKeysValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').itemKeysValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['editAsNew']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['editAsNew']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['editAsNew']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.messages.empty_trash': {
    methods: ["DELETE"]
    pattern: '/api/mail/trash'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['emptyTrash']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['emptyTrash']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['emptyTrash']>>>
    }
  }
  'mail.messages.mark_all_read': {
    methods: ["POST"]
    pattern: '/api/mail/folders/:folder/read'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').folderValidator)>>
      paramsTuple: [ParamValue]
      params: { folder: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').folderValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['markAllRead']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['markAllRead']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['markAllRead']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.messages.snooze': {
    methods: ["POST"]
    pattern: '/api/mail/messages/:id/snooze'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').snoozeValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').snoozeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['snooze']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['snooze']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['snooze']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.messages.unsnooze': {
    methods: ["POST"]
    pattern: '/api/mail/messages/:id/unsnooze'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['unsnooze']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['unsnooze']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['unsnooze']>>>
    }
  }
  'mail.messages.mute': {
    methods: ["POST"]
    pattern: '/api/mail/messages/:id/mute'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').muteValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').muteValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['mute']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['mute']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['mute']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.messages.eml': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/messages/:id/eml'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/mail/message').itemKeysValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['eml']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['eml']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['eml']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.messages.open_eml': {
    methods: ["POST"]
    pattern: '/api/mail/messages/:id/eml'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').itemKeysValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').itemKeysValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['eml']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['eml']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['eml']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.messages.unsubscribe': {
    methods: ["POST"]
    pattern: '/api/mail/messages/:id/unsubscribe'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').itemKeysValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').itemKeysValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['unsubscribe']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['unsubscribe']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['unsubscribe']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.messages.block': {
    methods: ["POST"]
    pattern: '/api/mail/messages/:id/block'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').blockValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').blockValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['block']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['block']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['block']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.messages.labels': {
    methods: ["PUT"]
    pattern: '/api/mail/messages/:id/labels'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').messageLabelsValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').messageLabelsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['labels']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['labels']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['labels']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.invites.ics': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/messages/:id/invite.ics'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/invites_controller').default['ics']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/invites_controller').default['ics']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/invites_controller').default['ics']>>>
    }
  }
  'mail.invites.rsvp': {
    methods: ["POST"]
    pattern: '/api/mail/messages/:id/rsvp'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').itemKeysValidator)>|InferInput<(typeof import('#validators/mail/message').rsvpValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').itemKeysValidator)>|InferInput<(typeof import('#validators/mail/message').rsvpValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/invites_controller').default['rsvp']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/invites_controller').default['rsvp']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/invites_controller').default['rsvp']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.vacation.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/vacation'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/vacation_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/vacation_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/vacation_controller').default['show']>>>
    }
  }
  'mail.vacation.update': {
    methods: ["PUT"]
    pattern: '/api/mail/vacation'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/vacation_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/vacation_controller').default['update']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/vacation_controller').default['update']>>>
    }
  }
  'mail.vacation.show_mailbox': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/accounts/:id/vacation'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/vacation_controller').default['showMailbox']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/vacation_controller').default['showMailbox']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/vacation_controller').default['showMailbox']>>>
    }
  }
  'mail.vacation.update_mailbox': {
    methods: ["PUT"]
    pattern: '/api/mail/accounts/:id/vacation'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/vacation_controller').default['updateMailbox']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/vacation_controller').default['updateMailbox']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/vacation_controller').default['updateMailbox']>>>
    }
  }
  'mail.responders.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/responders'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/responders_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/responders_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/responders_controller').default['index']>>>
    }
  }
  'mail.responders.store': {
    methods: ["POST"]
    pattern: '/api/mail/responders'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/responders_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/responders_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/responders_controller').default['store']>>>
    }
  }
  'mail.responders.destroy': {
    methods: ["DELETE"]
    pattern: '/api/mail/responders/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/responders_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/responders_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/responders_controller').default['destroy']>>>
    }
  }
  'mail.mirror.update': {
    methods: ["PUT"]
    pattern: '/api/mail/mirror'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/mirror_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/mirror_controller').default['update']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/mirror_controller').default['update']>>>
    }
  }
  'mail.settings_home.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/settings'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/settings_home_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/settings_home_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/settings_home_controller').default['show']>>>
    }
  }
  'mail.settings_home.store': {
    methods: ["POST"]
    pattern: '/api/mail/settings'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/settings_home_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/settings_home_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/settings_home_controller').default['store']>>>
    }
  }
  'mail.settings_home.destroy': {
    methods: ["DELETE"]
    pattern: '/api/mail/settings'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/settings_home_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/settings_home_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/settings_home_controller').default['destroy']>>>
    }
  }
  'mail.custom_folders.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/custom-folders'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/custom_folders_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/custom_folders_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/custom_folders_controller').default['index']>>>
    }
  }
  'mail.custom_folders.store': {
    methods: ["POST"]
    pattern: '/api/mail/custom-folders'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').customFolderValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').customFolderValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/custom_folders_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/custom_folders_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/custom_folders_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.custom_folders.update': {
    methods: ["PUT"]
    pattern: '/api/mail/custom-folders/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').customFolderValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').customFolderValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/custom_folders_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/custom_folders_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/custom_folders_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.custom_folders.destroy': {
    methods: ["DELETE"]
    pattern: '/api/mail/custom-folders/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/custom_folders_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/custom_folders_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/custom_folders_controller').default['destroy']>>>
    }
  }
  'mail.labels.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/labels'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/labels_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/labels_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/labels_controller').default['index']>>>
    }
  }
  'mail.labels.store': {
    methods: ["POST"]
    pattern: '/api/mail/labels'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').labelValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').labelValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/labels_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/labels_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/labels_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.labels.update': {
    methods: ["PUT"]
    pattern: '/api/mail/labels/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').labelValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').labelValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/labels_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/labels_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/labels_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.labels.destroy': {
    methods: ["DELETE"]
    pattern: '/api/mail/labels/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/labels_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/labels_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/labels_controller').default['destroy']>>>
    }
  }
  'mail.drafts.cancel_send': {
    methods: ["POST"]
    pattern: '/api/mail/messages/:id/cancel-send'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['cancelSend']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['cancelSend']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['cancelSend']>>>
    }
  }
  'mail.messages.bulk': {
    methods: ["POST"]
    pattern: '/api/mail/messages/bulk'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').bulkValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').bulkValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['bulk']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['bulk']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/messages_controller').default['bulk']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.search.changes': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/search/changes'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/search_controller').default['changes']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/search_controller').default['changes']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/search_controller').default['changes']>>>
    }
  }
  'mail.search.ids': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/search/ids'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/search_controller').default['ids']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/search_controller').default['ids']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/search_controller').default['ids']>>>
    }
  }
  'mail.wakes.store': {
    methods: ["POST"]
    pattern: '/api/mail/wakes'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/wakes_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/wakes_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/wakes_controller').default['store']>>>
    }
  }
  'mail.drafts.store': {
    methods: ["POST"]
    pattern: '/api/mail/drafts'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').newDraftValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').newDraftValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.drafts.update': {
    methods: ["PUT"]
    pattern: '/api/mail/drafts/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').draftValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').draftValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.drafts.send': {
    methods: ["POST"]
    pattern: '/api/mail/drafts/:id/send'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').sendValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').sendValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['send']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['send']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/drafts_controller').default['send']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.attachments.store': {
    methods: ["POST"]
    pattern: '/api/mail/drafts/:id/attachments'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/attachments_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/attachments_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/attachments_controller').default['store']>>>
    }
  }
  'mail.attachments.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/attachments/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/attachments_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/attachments_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/attachments_controller').default['show']>>>
    }
  }
  'mail.attachments.destroy': {
    methods: ["DELETE"]
    pattern: '/api/mail/attachments/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/attachments_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/attachments_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/attachments_controller').default['destroy']>>>
    }
  }
  'mail.contacts.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/contacts'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/contacts_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/contacts_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/contacts_controller').default['index']>>>
    }
  }
  'mail.templates.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/templates'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/templates_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/templates_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/templates_controller').default['index']>>>
    }
  }
  'mail.templates.store': {
    methods: ["POST"]
    pattern: '/api/mail/templates'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').templateValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').templateValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/templates_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/templates_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/templates_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.templates.update': {
    methods: ["PUT"]
    pattern: '/api/mail/templates/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').templateValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').templateValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/templates_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/templates_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/templates_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.templates.destroy': {
    methods: ["DELETE"]
    pattern: '/api/mail/templates/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/templates_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/templates_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/templates_controller').default['destroy']>>>
    }
  }
  'mail.trusted_senders.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/trusted-senders'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/trusted_senders_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/trusted_senders_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/trusted_senders_controller').default['index']>>>
    }
  }
  'mail.trusted_senders.store': {
    methods: ["POST"]
    pattern: '/api/mail/trusted-senders'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').trustedSenderValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').trustedSenderValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/trusted_senders_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/trusted_senders_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/trusted_senders_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.trusted_senders.destroy': {
    methods: ["DELETE"]
    pattern: '/api/mail/trusted-senders'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').trustedSenderValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').trustedSenderValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/trusted_senders_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/trusted_senders_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/trusted_senders_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.accounts.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/accounts'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['index']>>>
    }
  }
  'mail.accounts.store': {
    methods: ["POST"]
    pattern: '/api/mail/accounts'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['store']>>>
    }
  }
  'mail.accounts.update': {
    methods: ["PUT"]
    pattern: '/api/mail/accounts/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['update']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['update']>>>
    }
  }
  'mail.accounts.destroy': {
    methods: ["DELETE"]
    pattern: '/api/mail/accounts/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['destroy']>>>
    }
  }
  'mail.accounts.sync': {
    methods: ["POST"]
    pattern: '/api/mail/accounts/:id/sync'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['sync']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['sync']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['sync']>>>
    }
  }
  'mail.accounts.sync_all': {
    methods: ["POST"]
    pattern: '/api/mail/sync'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['syncAll']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['syncAll']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['syncAll']>>>
    }
  }
  'mail.accounts.syncing': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/sync'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['syncing']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['syncing']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/accounts_controller').default['syncing']>>>
    }
  }
  'mail.oauth.start': {
    methods: ["POST"]
    pattern: '/api/mail/oauth/:provider/start'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { provider: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/mail_oauth_controller').default['start']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/mail_oauth_controller').default['start']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/mail_oauth_controller').default['start']>>>
    }
  }
  'mail.oauth.claim': {
    methods: ["POST"]
    pattern: '/api/mail/oauth/claim'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/mail_oauth_controller').default['claim']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/mail_oauth_controller').default['claim']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/mail_oauth_controller').default['claim']>>>
    }
  }
  'mail.yahoo.sign_in': {
    methods: ["POST"]
    pattern: '/api/mail/yahoo/sign-in'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/yahoo_controller').default['signIn']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/yahoo_controller').default['signIn']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/yahoo_controller').default['signIn']>>>
    }
  }
  'mail.gmail.sign_in': {
    methods: ["POST"]
    pattern: '/api/mail/gmail/sign-in'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/gmail_controller').default['signIn']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/gmail_controller').default['signIn']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/gmail_controller').default['signIn']>>>
    }
  }
  'mail.proton_mail.begin': {
    methods: ["POST"]
    pattern: '/api/mail/proton-mail/sign-in'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/proton_mail_controller').default['begin']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/proton_mail_controller').default['begin']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/proton_mail_controller').default['begin']>>>
    }
  }
  'mail.proton_mail.continue': {
    methods: ["POST"]
    pattern: '/api/mail/proton-mail/sign-in/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/proton_mail_controller').default['continue']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/proton_mail_controller').default['continue']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/proton_mail_controller').default['continue']>>>
    }
  }
  'mail.proton_mail.cancel': {
    methods: ["DELETE"]
    pattern: '/api/mail/proton-mail/sign-in/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/proton_mail_controller').default['cancel']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/proton_mail_controller').default['cancel']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/proton_mail_controller').default['cancel']>>>
    }
  }
  'mail.proton.begin': {
    methods: ["POST"]
    pattern: '/api/mail/proton/login'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['begin']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['begin']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['begin']>>>
    }
  }
  'mail.proton.continue': {
    methods: ["POST"]
    pattern: '/api/mail/proton/login/:loginId'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { loginId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['continue']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['continue']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['continue']>>>
    }
  }
  'mail.proton.cancel': {
    methods: ["DELETE"]
    pattern: '/api/mail/proton/login/:loginId'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { loginId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['cancel']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['cancel']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['cancel']>>>
    }
  }
  'mail.proton.mail_apps': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/accounts/:id/mail-apps'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['mailApps']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['mailApps']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['mailApps']>>>
    }
  }
  'mail.proton.adopt': {
    methods: ["POST"]
    pattern: '/api/mail/proton/adopt'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['adopt']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['adopt']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/proton_controller').default['adopt']>>>
    }
  }
  'mail.rules.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/rules'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['index']>>>
    }
  }
  'mail.rules.store': {
    methods: ["POST"]
    pattern: '/api/mail/rules'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['store']>>>
    }
  }
  'mail.rules.preview': {
    methods: ["POST"]
    pattern: '/api/mail/rules/preview'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['preview']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['preview']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['preview']>>>
    }
  }
  'mail.rules.inbox': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/rules/inbox'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['inbox']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['inbox']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['inbox']>>>
    }
  }
  'mail.rules.apply': {
    methods: ["POST"]
    pattern: '/api/mail/rules/:id/apply'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').applyRuleValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').applyRuleValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['apply']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['apply']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['apply']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.rules.reorder': {
    methods: ["POST"]
    pattern: '/api/mail/rules/reorder'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').reorderValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').reorderValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['reorder']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['reorder']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['reorder']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.rules.update': {
    methods: ["PUT"]
    pattern: '/api/mail/rules/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['update']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['update']>>>
    }
  }
  'mail.rules.destroy': {
    methods: ["DELETE"]
    pattern: '/api/mail/rules/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['destroy']>>>
    }
  }
  'mail.rules.run': {
    methods: ["POST"]
    pattern: '/api/mail/rules/:id/run'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['run']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['run']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/rules_controller').default['run']>>>
    }
  }
  'mail.ai.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/mail/ai/models'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['index']>>>
    }
  }
  'mail.ai.download': {
    methods: ["POST"]
    pattern: '/api/mail/ai/models/:key/download'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { key: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['download']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['download']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['download']>>>
    }
  }
  'mail.ai.destroy': {
    methods: ["DELETE"]
    pattern: '/api/mail/ai/models/:key'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { key: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['destroy']>>>
    }
  }
  'mail.ai.try': {
    methods: ["POST"]
    pattern: '/api/mail/ai/models/:key/try'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').aiTryValidator)>>
      paramsTuple: [ParamValue]
      params: { key: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').aiTryValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['try']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['try']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['try']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'mail.ai.ask': {
    methods: ["POST"]
    pattern: '/api/mail/ai/models/:key/ask'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/mail/message').aiAskValidator)>>
      paramsTuple: [ParamValue]
      params: { key: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/mail/message').aiAskValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['ask']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['ask']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mail/ai_controller').default['ask']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar': {
    methods: ["GET","HEAD"]
    pattern: '/calendar'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
      rawResponse: ExtractRawResponse<unknown>
    }
  }
  'calendar.page': {
    methods: ["GET","HEAD"]
    pattern: '/calendar/*'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { '*': ParamValue[] }
      query: {}
      response: unknown
      errorResponse: unknown
      rawResponse: ExtractRawResponse<unknown>
    }
  }
  'calendar.settings': {
    methods: ["GET","HEAD"]
    pattern: '/settings/calendar'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
      rawResponse: ExtractRawResponse<unknown>
    }
  }
  'calendar.settings.tab': {
    methods: ["GET","HEAD"]
    pattern: '/settings/calendar/:tab'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { tab: ParamValue }
      query: {}
      response: unknown
      errorResponse: unknown
      rawResponse: ExtractRawResponse<unknown>
    }
  }
  'calendar.sync': {
    methods: ["GET","HEAD"]
    pattern: '/api/calendar/sync'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/calendar/event').syncValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/sync_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/sync_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/sync_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.settings.update': {
    methods: ["PATCH"]
    pattern: '/api/calendar/settings'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/calendar/calendar').updateSettingsValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/calendar/calendar').updateSettingsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/settings_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/settings_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/settings_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.calendars.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/calendar/calendars'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['index']>>>
    }
  }
  'calendar.calendars.store': {
    methods: ["POST"]
    pattern: '/api/calendar/calendars'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/calendar/calendar').createCalendarValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/calendar/calendar').createCalendarValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.calendars.update': {
    methods: ["PATCH"]
    pattern: '/api/calendar/calendars/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/calendar/calendar').updateCalendarValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/calendar/calendar').updateCalendarValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.calendars.destroy': {
    methods: ["DELETE"]
    pattern: '/api/calendar/calendars/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['destroy']>>>
    }
  }
  'calendar.calendars.shares': {
    methods: ["GET","HEAD"]
    pattern: '/api/calendar/calendars/:id/shares'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['shares']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['shares']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['shares']>>>
    }
  }
  'calendar.calendars.share': {
    methods: ["POST"]
    pattern: '/api/calendar/calendars/:id/shares'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/calendar/calendar').shareValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/calendar/calendar').shareValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['share']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['share']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['share']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.calendars.update_share': {
    methods: ["PATCH"]
    pattern: '/api/calendar/calendars/:id/shares/:shareId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/calendar/calendar').updateShareValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { id: ParamValue; shareId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/calendar/calendar').updateShareValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['updateShare']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['updateShare']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['updateShare']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.calendars.unshare': {
    methods: ["DELETE"]
    pattern: '/api/calendar/calendars/:id/shares/:shareId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { id: ParamValue; shareId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['unshare']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['unshare']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['unshare']>>>
    }
  }
  'calendar.calendars.create_feed': {
    methods: ["POST"]
    pattern: '/api/calendar/calendars/:id/feed'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['createFeed']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['createFeed']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['createFeed']>>>
    }
  }
  'calendar.calendars.delete_feed': {
    methods: ["DELETE"]
    pattern: '/api/calendar/calendars/:id/feed'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['deleteFeed']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['deleteFeed']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['deleteFeed']>>>
    }
  }
  'calendar.calendars.refresh': {
    methods: ["POST"]
    pattern: '/api/calendar/calendars/:id/refresh'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['refresh']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['refresh']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/calendars_controller').default['refresh']>>>
    }
  }
  'calendar.invitations.accept': {
    methods: ["POST"]
    pattern: '/api/calendar/invitations/:id/accept'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/invitations_controller').default['accept']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/invitations_controller').default['accept']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/invitations_controller').default['accept']>>>
    }
  }
  'calendar.invitations.decline': {
    methods: ["DELETE"]
    pattern: '/api/calendar/invitations/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/invitations_controller').default['decline']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/invitations_controller').default['decline']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/invitations_controller').default['decline']>>>
    }
  }
  'calendar.alarm_settings.upsert': {
    methods: ["PUT"]
    pattern: '/api/calendar/alarm-settings/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/calendar/calendar').alarmSettingValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/calendar/calendar').alarmSettingValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/alarm_settings_controller').default['upsert']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/alarm_settings_controller').default['upsert']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/alarm_settings_controller').default['upsert']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.alarm_settings.destroy': {
    methods: ["DELETE"]
    pattern: '/api/calendar/alarm-settings/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/alarm_settings_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/alarm_settings_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/alarm_settings_controller').default['destroy']>>>
    }
  }
  'calendar.events.search': {
    methods: ["GET","HEAD"]
    pattern: '/api/calendar/events/search'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/calendar/event').searchValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['search']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['search']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['search']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.events.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/calendar/events'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/calendar/event').rangeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.events.store': {
    methods: ["POST"]
    pattern: '/api/calendar/events'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/calendar/event').createEventValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/calendar/event').createEventValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.events.import': {
    methods: ["POST"]
    pattern: '/api/calendar/events/import'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/calendar/event').importEventsValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/calendar/event').importEventsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['import']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['import']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['import']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.events.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/calendar/events/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['show']>>>
    }
  }
  'calendar.events.update': {
    methods: ["PUT"]
    pattern: '/api/calendar/events/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/calendar/event').updateEventValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/calendar/event').updateEventValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.events.destroy': {
    methods: ["DELETE"]
    pattern: '/api/calendar/events/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/calendar/event').deleteEventValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/calendar/event').deleteEventValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/events_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'calendar.feeds.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/calendar/feeds/:token'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/calendar/feeds_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/calendar/feeds_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/calendar/feeds_controller').default['show']>>>
    }
  }
}

export namespace Route {
  export type Request<Name extends keyof typeof routes> = RouteWithRegistry.Request<typeof routes, Name>
  export type Response<Name extends keyof typeof routes> = RouteWithRegistry.Response<typeof routes, Name>
  export type Params<Name extends keyof typeof routes> = RouteWithRegistry.Params<typeof routes, Name>
  export type Body<Name extends keyof typeof routes> = RouteWithRegistry.Body<typeof routes, Name>
  export type Query<Name extends keyof typeof routes> = RouteWithRegistry.Query<typeof routes, Name>
  export type Error<Name extends keyof typeof routes> = RouteWithRegistry.Error<typeof routes, Name>
}

export namespace Path {
  export type Request<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Request<typeof routes, M, P>
  export type Response<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Response<typeof routes, M, P>
  export type Params<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Params<typeof routes, M, P>
  export type Body<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Body<typeof routes, M, P>
  export type Query<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Query<typeof routes, M, P>
  export type Error<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Error<typeof routes, M, P>
}

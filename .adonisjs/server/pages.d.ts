import '@adonisjs/inertia/types'

import type { VNodeProps, AllowedComponentProps, ComponentInstance } from 'vue'

type ExtractProps<T> = Omit<
  ComponentInstance<T>['$props'],
  keyof VNodeProps | keyof AllowedComponentProps
>

declare module '@adonisjs/inertia/types' {
  export interface InertiaPages {
    'auth/check_email': ExtractProps<(typeof import('../../frontend/pages/auth/check_email.vue'))['default']>
    'auth/check_phone': ExtractProps<(typeof import('../../frontend/pages/auth/check_phone.vue'))['default']>
    'auth/login': ExtractProps<(typeof import('../../frontend/pages/auth/login.vue'))['default']>
    'auth/magic': ExtractProps<(typeof import('../../frontend/pages/auth/magic.vue'))['default']>
    'auth/name': ExtractProps<(typeof import('../../frontend/pages/auth/name.vue'))['default']>
    'auth/password': ExtractProps<(typeof import('../../frontend/pages/auth/password.vue'))['default']>
    'auth/setup': ExtractProps<(typeof import('../../frontend/pages/auth/setup.vue'))['default']>
    'auth/verify': ExtractProps<(typeof import('../../frontend/pages/auth/verify.vue'))['default']>
    'chats/show': ExtractProps<(typeof import('../../frontend/pages/chats/show.vue'))['default']>
    'errors/not_found': ExtractProps<(typeof import('../../frontend/pages/errors/not_found.vue'))['default']>
    'errors/server_error': ExtractProps<(typeof import('../../frontend/pages/errors/server_error.vue'))['default']>
    'invites/stop': ExtractProps<(typeof import('../../frontend/pages/invites/stop.vue'))['default']>
    'settings/confirm_link_sent': ExtractProps<(typeof import('../../frontend/pages/settings/confirm_link_sent.vue'))['default']>
    'settings/confirm': ExtractProps<(typeof import('../../frontend/pages/settings/confirm.vue'))['default']>
    'settings/messages': ExtractProps<(typeof import('../../frontend/pages/settings/messages.vue'))['default']>
    'settings/phone': ExtractProps<(typeof import('../../frontend/pages/settings/phone.vue'))['default']>
    'settings/recovery_codes': ExtractProps<(typeof import('../../frontend/pages/settings/recovery_codes.vue'))['default']>
    'settings/recovery_key': ExtractProps<(typeof import('../../frontend/pages/settings/recovery_key.vue'))['default']>
    'settings/security': ExtractProps<(typeof import('../../frontend/pages/settings/security.vue'))['default']>
    'settings/two_factor_sms': ExtractProps<(typeof import('../../frontend/pages/settings/two_factor_sms.vue'))['default']>
    'settings/two_factor': ExtractProps<(typeof import('../../frontend/pages/settings/two_factor.vue'))['default']>
  }
}

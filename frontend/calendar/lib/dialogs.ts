/**
 * Questions the app asks before a change: which occurrences of a repeating
 * event it's for, or "are you sure". Each returns a promise of the answer
 * (null when the dialog is closed); components/dialogs.vue draws them.
 */
import { shallowRef } from 'vue'
import type { Scope } from '~/calendar/lib/types'

export type Question =
  | {
      kind: 'scope'
      action: 'save' | 'delete'
      /** "This event" isn't offered when the repeat rule itself changed. */
      allowThis: boolean
      resolve: (scope: Scope | null) => void
    }
  | {
      kind: 'confirm'
      title: string
      message: string
      confirmLabel: string
      danger: boolean
      resolve: (ok: boolean) => void
    }

export const question = shallowRef<Question | null>(null)

export function askScope(action: 'save' | 'delete', allowThis = true) {
  return new Promise<Scope | null>((resolve) => {
    question.value = {
      kind: 'scope',
      action,
      allowThis,
      resolve: (scope) => {
        question.value = null
        resolve(scope)
      },
    }
  })
}

export function confirm(options: {
  title: string
  message: string
  confirmLabel: string
  danger?: boolean
}) {
  return new Promise<boolean>((resolve) => {
    question.value = {
      kind: 'confirm',
      danger: false,
      ...options,
      resolve: (ok) => {
        question.value = null
        resolve(ok)
      },
    }
  })
}

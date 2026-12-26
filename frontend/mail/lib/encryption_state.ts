/**
 * Whether this account's mail is kept encrypted on the server, and whether
 * this device can open it (lib/sealed.ts does). On its own, importing nothing
 * of the app, so anything may read it as it loads.
 */
import { computed, reactive, shallowRef } from 'vue'
import type { MailKeys } from '@shared/e2ee/mail'

/** From GET /api/mail/state. */
export type EncryptionStatus = {
  /** The server can: sign-in is on, so there are keys. */
  available: boolean
  /** Which key mail is sealed to. Null: it's kept as it is. */
  keyId: string | null
  /** Older messages still to be sealed. */
  left: number
}

const none: EncryptionStatus = { available: false, keyId: null, left: 0 }

/** What the server last said (an older one says nothing: its mail isn't encrypted). */
export const encryption = reactive<EncryptionStatus>({ ...none })

export function setEncryption(status: EncryptionStatus | undefined) {
  Object.assign(encryption, status ?? none)
}

/** Mailboxes that only their owner's devices fetch and send from (lib/device_mail.ts). */
export const deviceMailboxes = shallowRef<ReadonlySet<number>>(new Set())

/** This device's keys to it, while they're unlocked. */
export const mailKeys = shallowRef<MailKeys | null>(null)

/**
 * 'off': mail isn't encrypted. 'locked': this device hasn't its keys (or
 * needs its PIN). 'changed': encryption was reset since, so what's stored
 * can't be opened by anyone. 'ready': it opens.
 */
export const mailLock = computed(() => {
  if (!encryption.keyId) return 'off'
  if (!mailKeys.value) return 'locked'
  return mailKeys.value.id === encryption.keyId ? 'ready' : 'changed'
})

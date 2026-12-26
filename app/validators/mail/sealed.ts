import vine from '@vinejs/vine'
import { b64 } from '#validators/e2ee'

/**
 * Mail that a device sealed (shared/e2ee/mail.ts). Shapes only: this server
 * can't tell what's in it, or whether it opens.
 */

/** A batch key as sealed (key id, X25519, ML-KEM ciphertext) and the item's salt. */
export const seal = () =>
  vine.object({
    key: vine
      .string()
      .maxLength(2400)
      .regex(/^[\w-]+\.[\w-]+\.[\w-]+$/),
    salt: b64(32),
  })

/** Hashes the device made (deviceHash). */
export const HASH = /^h:[\w-]{43}$/
export const hash = () => vine.string().regex(HASH).nullable()

export const instant = () =>
  vine
    .string()
    .maxLength(40)
    .regex(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/)

/** A message's parts. */
export const parts = () => ({
  seal: seal(),
  head: b64(1_000_000),
  text: b64(1_000_000),
  body: b64(3_500_000),
})

/** A file's name and kind. */
export const fileMeta = () => b64(20_000)

/**
 * Mail kept encrypted, as the server hands it to the app: everything it knows
 * about a message, and the sealed parts for the device to open (shared/e2ee/mail.ts).
 */
import type { Seal } from '../e2ee/mail.js'

/** Shown for a sealed message by apps from before there were any. */
export const SEALED_SUBJECT = 'Encrypted: update Chatter to read this'

/** On a message in a list. */
export type SealedSummary = Seal & {
  head: string
  /** With the text, where the app needs it (search on the device, trying a rule). */
  text?: string
}

/** On a file. */
export type SealedFile = { id: number; size: number; sealed: Seal & { meta: string } }

/** On a whole message: its other parts and its files. */
export type SealedMessage = SealedSummary & { text: string; body: string; files: SealedFile[] }

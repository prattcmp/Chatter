import vine from '@vinejs/vine'

/** An APNs device token: hex (64 characters today; Apple says not to rely on the length). */
export const apnsToken = () =>
  vine
    .string()
    .trim()
    .regex(/^[0-9a-fA-F]{32,200}$/)
    .toLowerCase()

export const pushRegistrationValidator = vine.create({ token: apnsToken() })

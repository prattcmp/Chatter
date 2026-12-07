import vine from '@vinejs/vine'

export const ackValidator = vine.create({
  ids: vine.array(vine.number().withoutDecimals().positive()).maxLength(500),
})

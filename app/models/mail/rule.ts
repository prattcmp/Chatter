import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'
import type { RuleAction, RuleCondition } from '#shared/mail/rules'

const json = <T>() => ({
  prepare: (value: T[]) => JSON.stringify(value ?? []),
  consume: (value: string | T[] | null): T[] => {
    if (Array.isArray(value)) return value
    try {
      const parsed = JSON.parse(value ?? '[]')
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  },
})

export default class Rule extends BaseModel {
  static table = 'mail_rules'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  @column()
  declare name: string

  @column({ consume: Boolean })
  declare enabled: boolean

  @column()
  declare position: number

  @column()
  declare match: 'all' | 'any'

  @column(json<RuleCondition>())
  declare conditions: RuleCondition[]

  @column(json<RuleAction>())
  declare actions: RuleAction[]

  @column({ consume: Boolean })
  declare stopProcessing: boolean

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}

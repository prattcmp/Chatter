import { test } from '@japa/runner'
import {
  DEFAULT_FOLLOW_UPS,
  FOLLOW_UPS,
  enabledFollowUps,
  followUpSettings,
} from '#shared/chat/follow_ups'

test.group('Reminders about unread messages', () => {
  test('six of them, only the first for every message', ({ assert }) => {
    assert.deepEqual(
      FOLLOW_UPS.map((f) => f.id),
      ['10m', '1h', '24h', '3d', '7d', '1mo']
    )
    assert.deepEqual(
      FOLLOW_UPS.filter((f) => f.each).map((f) => f.id),
      ['10m']
    )
  })

  test('the first three are on until turned off', ({ assert }) => {
    assert.deepEqual(enabledFollowUps(DEFAULT_FOLLOW_UPS), ['10m', '1h', '24h'])
    assert.deepEqual(followUpSettings(null), DEFAULT_FOLLOW_UPS)
    assert.deepEqual(followUpSettings('nonsense'), DEFAULT_FOLLOW_UPS)
  })

  test('any or all can be turned on or off, and nothing else is kept', ({ assert }) => {
    const none = followUpSettings(Object.fromEntries(FOLLOW_UPS.map((f) => [f.id, false])))
    assert.deepEqual(enabledFollowUps(none), [])
    const all = followUpSettings(Object.fromEntries(FOLLOW_UPS.map((f) => [f.id, true])))
    assert.deepEqual(enabledFollowUps(all), ['10m', '1h', '24h', '3d', '7d', '1mo'])

    const some = followUpSettings({ '10m': false, '1mo': true, '2y': true, '1h': 'yes' })
    assert.deepEqual(enabledFollowUps(some), ['1h', '24h', '1mo'])
    assert.notProperty(some, '2y')
  })
})

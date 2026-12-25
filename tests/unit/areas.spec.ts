import { test } from '@japa/runner'
import { areaAt, badgeLabel, type AreaPaths } from '#shared/areas'

const areas: AreaPaths[] = [
  { id: 'messages', root: '/chats' },
  { id: 'email', root: '/mail' },
  { id: 'calendar', root: '/calendar' },
]

test.group('Areas', () => {
  test('{0} belongs to {1}')
    .with([
      ['/chats', 'messages'],
      ['/chats#abcdefghijklmnopqrstuv', 'messages'],
      ['/mail', 'email'],
      ['/mail/inbox/42?label=3', 'email'],
      ['/calendar/week/2026-12-25', 'calendar'],
      ['/settings/security', null],
      // Only whole path segments count.
      ['/mailing-lists', null],
    ] as const)
    .run(({ assert }, [path, id]) => assert.equal(areaAt(areas, path)?.id ?? null, id))

  test('a badge shows up to 99, and nothing for none', ({ assert }) => {
    assert.isNull(badgeLabel(0))
    assert.equal(badgeLabel(3), '3')
    assert.equal(badgeLabel(99), '99')
    assert.equal(badgeLabel(100), '99+')
  })
})

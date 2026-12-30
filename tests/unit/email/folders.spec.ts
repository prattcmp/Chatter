import { test } from '@japa/runner'
import {
  accountOfList,
  customFolderOfList,
  labelOfList,
  listAt,
  listOf,
  LIST_PATTERN,
  MESSAGE_ID_PATTERN,
} from '#shared/mail/folders'

/** An address in the main window, as frontend/mail/routes.ts takes it. */
const opens = (path: string) =>
  new RegExp(
    `^/mail/(${LIST_PATTERN})(/(compose(/${MESSAGE_ID_PATTERN})?|${MESSAGE_ID_PATTERN}))?$`
  ).test(path)

test.group('Mail folders and addresses', () => {
  test('{0} opens')
    .with([
      '/mail/inbox',
      '/mail/inbox/44',
      '/mail/label-12/44',
      '/mail/folder-3/44',
      '/mail/account-5/44',
      '/mail/drafts/compose/7',
      // Mail kept on this computer (the desktop app) has negative ids.
      '/mail/inbox/-44',
      '/mail/label-12/-44',
      '/mail/folder-3/-44',
      '/mail/folder--3',
      '/mail/folder--3/-44',
      '/mail/account--5/-44',
      '/mail/drafts/compose/-7',
    ])
    .run(({ assert }, path) => assert.isTrue(opens(path)))

  test('{0} does not')
    .with(['/mail/custom', '/mail/custom/44', '/mail/folder-', '/mail/folder---3', '/mail/inbox/x'])
    .run(({ assert }, path) => assert.isFalse(opens(path)))

  test('reads what a list shows', ({ assert }) => {
    assert.equal(customFolderOfList('folder-3'), 3)
    assert.equal(customFolderOfList('folder--3'), -3)
    assert.isNull(customFolderOfList('inbox'))
    assert.equal(accountOfList('account--5'), -5)
    assert.equal(labelOfList('label-12'), 12)
  })

  test('the list open at {0} is {1}')
    .with([
      ['/mail/inbox', 'inbox'],
      ['/mail/archive/44', 'archive'],
      ['/mail/account--5/compose/-7', 'account--5'],
      ['/mail/label-12?from=1', 'label-12'],
      // Only a whole folder's name counts, in the main window.
      ['/mail/label-', null],
      ['/mail/inboxes', null],
      ['/mail/compose/7', null],
      ['/mail/window/compose/7', null],
      ['', null],
    ] as const)
    .run(({ assert }, [path, list]) => assert.equal(listAt(path), list))

  test('a message opens beside the list it is in', ({ assert }) => {
    const cases = [
      [{ folder: 'inbox', mailAccountId: 5 }, 'inbox'],
      [{ folder: 'inbox', mailAccountId: 6 }, 'account-6'],
      [{ folder: 'inbox', mailAccountId: -6 }, 'account--6'],
      [{ folder: 'archive', mailAccountId: 6 }, 'archive'],
      [{ folder: 'custom', customFolderId: 3 }, 'folder-3'],
      [{ folder: 'custom', customFolderId: -3 }, 'folder--3'],
      // Its folder isn't known.
      [{ folder: 'custom', customFolderId: null }, 'inbox'],
    ] as const
    for (const [message, list] of cases) {
      assert.equal(listOf(message, [6, -6]), list)
      assert.isTrue(opens(`/mail/${listOf(message, [6, -6])}/-44`), list)
    }
  })
})

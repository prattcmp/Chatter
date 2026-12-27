import { test } from '@japa/runner'
import { NewMail } from '#shared/mail/new_mail'

const mail = (...ids: number[]) => ids.map((id) => ({ id, isRead: false }))
const ids = (messages: { id: number }[]) => messages.map((m) => m.id)

test.group('What counts as new mail', () => {
  test('what was there at first isn’t new; what comes after is, once', ({ assert }) => {
    const newMail = new NewMail()
    assert.deepEqual(newMail.look(mail(4, 3)), [])
    assert.deepEqual(ids(newMail.look(mail(6, 5, 4, 3))), [6, 5])
    assert.deepEqual(newMail.look(mail(6, 5, 4, 3)), [])
    assert.deepEqual(newMail.look([{ id: 7, isRead: true }]), [])
  })

  test('mailboxes kept on the computer count for themselves', ({ assert }) => {
    const newMail = new NewMail()
    newMail.look(mail(900, -4))
    // Newer there, though its number is lower than the server's.
    assert.deepEqual(ids(newMail.look(mail(900, -5, -4))), [-5])
    assert.deepEqual(ids(newMail.look(mail(901, 900, -5))), [901])
  })

  test('older mail coming in from a mailbox’s history isn’t new, though its ids are', ({
    assert,
  }) => {
    const newMail = new NewMail()
    const at = (id: number, day: number) => ({
      id,
      isRead: false,
      date: new Date(Date.UTC(2026, 11, day)).toISOString(),
    })
    newMail.look([at(2, 20), at(1, 19)])
    // Back-filled: higher ids, older dates.
    assert.deepEqual(newMail.look([at(2, 20), at(1, 19), at(3, 2), at(4, 1)]), [])
    // Really new: a higher id and a newer date.
    assert.deepEqual(ids(newMail.look([at(5, 21), at(2, 20)])), [5])
  })

  test('Private mail has random ids: what wasn’t there, and is newer, is new', ({ assert }) => {
    const newMail = new NewMail()
    const at = (id: number, day: number, isRead = false) => ({
      id: 2 ** 52 + id,
      isRead,
      date: new Date(Date.UTC(2026, 11, day)).toISOString(),
    })
    assert.deepEqual(newMail.look([at(700, 20), at(9, 19)]), [])
    assert.deepEqual(ids(newMail.look([at(3, 21), at(700, 20)])), [2 ** 52 + 3])
    // Seen before, though it wasn't on the page in between.
    assert.deepEqual(newMail.look([at(3, 21), at(700, 20), at(9, 19)]), [])
    // Read on another device already, or from the mailbox's history.
    assert.deepEqual(newMail.look([at(5, 22, true), at(8, 1), at(3, 21)]), [])
  })

  test('starting over makes what’s there now old', ({ assert }) => {
    const newMail = new NewMail()
    newMail.look(mail(1))
    newMail.forget()
    assert.deepEqual(newMail.look(mail(3, 2, 1)), [])
    assert.deepEqual(ids(newMail.look(mail(4, 3, 2, 1))), [4])
  })
})

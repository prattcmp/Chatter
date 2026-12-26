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

  test('starting over makes what’s there now old', ({ assert }) => {
    const newMail = new NewMail()
    newMail.look(mail(1))
    newMail.forget()
    assert.deepEqual(newMail.look(mail(3, 2, 1)), [])
    assert.deepEqual(ids(newMail.look(mail(4, 3, 2, 1))), [4])
  })
})

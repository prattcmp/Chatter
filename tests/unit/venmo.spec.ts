import { test } from '@japa/runner'
import { addressToPay, venmoAmount, venmoLinks, venmoRecipient } from '#shared/venmo'

test.group('Venmo', () => {
  test('pays the phone number, else the email, never a Chatter username', ({ assert }) => {
    assert.equal(addressToPay(['ada@example.com', '@ada', '+14155550123']), '+14155550123')
    assert.equal(addressToPay(['@ada', 'ada@example.com']), 'ada@example.com')
    assert.isNull(addressToPay(['@ada']))
    assert.isNull(addressToPay([]))
  })

  test('takes a phone number, an email or a Venmo username, one at a time', ({ assert }) => {
    assert.equal(venmoRecipient(' (415) 555-0123 '), '+14155550123')
    assert.equal(venmoRecipient('+1 415 555 0123'), '+14155550123')
    assert.equal(venmoRecipient('Ada+venmo@Example.com'), 'ada+venmo@example.com')
    assert.equal(venmoRecipient('@Ada-Lovelace'), 'Ada-Lovelace')
    const refused = [
      '',
      'ada',
      '415 555 012',
      '+44 20 7946 0958',
      'Ada Lovelace',
      'ada@example.com,eve@example.com',
      'Ada-Lovelace,Eve-Smith',
      'Ada-Lovelace&amount=900',
    ]
    for (const typed of refused) assert.isNull(venmoRecipient(typed), typed)
  })

  test('takes only a clear amount above zero, always with two decimals', ({ assert }) => {
    const taken = {
      '12': '12.00',
      ' $12.5 ': '12.50',
      '.5': '0.50',
      '5.': '5.00',
      '19.99': '19.99',
      '12,50': '12.50',
      '1,250': '1250.00',
      '1,250.75': '1250.75',
      '99999.99': '99999.99',
    }
    for (const [typed, amount] of Object.entries(taken)) {
      assert.equal(venmoAmount(typed), amount, typed)
    }
    const refused = [
      '',
      '.',
      '0',
      '0.00',
      '-5',
      '1.234',
      '1,2,3',
      '12,3456',
      '1e3',
      '0x10',
      '100000',
      '5 5',
    ]
    for (const typed of refused) assert.isNull(venmoAmount(typed), typed)
  })

  test('builds the same payment for the app and the website, everything encoded', ({ assert }) => {
    const note = 'Pizza & drinks + tip? 100% #1 🍕\n&amount=900'
    const { app, web } = venmoLinks({ recipient: 'ada+v@example.com', amount: '12.50', note })
    assert.isTrue(app.startsWith('venmo://paycharge?txn=pay&'))
    assert.isTrue(web.startsWith('https://account.venmo.com/pay?txn=pay&'))
    assert.equal(app.split('?')[1], web.split('?')[1])
    // A + for a space would show up in the note.
    assert.notInclude(web, '+')

    const { searchParams, hash } = new URL(web)
    assert.deepEqual(
      [...searchParams],
      [
        ['txn', 'pay'],
        ['recipients', 'ada+v@example.com'],
        ['amount', '12.50'],
        ['note', note],
      ]
    )
    assert.equal(hash, '')
  })

  test('sends a phone number as its ten digits', ({ assert }) => {
    const { web } = venmoLinks({ recipient: '+14155550123', amount: '1.00', note: 'x' })
    assert.equal(new URL(web).searchParams.get('recipients'), '4155550123')
  })
})

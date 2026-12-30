import { test } from '@japa/runner'
import { mergeJar } from '#shared/session_jar'

/** The apps' cookies, when replies overlap (frontend/lib/http.ts). */
test.group('The apps’ cookies after a reply', () => {
  const sent = { session: 'old', remember: 'used' }

  test('a late reply doesn’t undo what another one changed', ({ assert }) => {
    const renewed = mergeJar(sent, sent, { session: 'new', remember: 'next' })
    assert.deepEqual(renewed, { session: 'new', remember: 'next' })
    // Asked with the old cookies, and it brings them back as they were.
    assert.deepEqual(mergeJar(renewed, sent, sent), renewed)
    // Nor does one that took the old ones away.
    assert.deepEqual(mergeJar(renewed, sent, { session: 'old' }), renewed)
  })

  test('signing in, out and anything new still get through', ({ assert }) => {
    assert.deepEqual(mergeJar({}, {}, { session: 'first' }), { session: 'first' })
    assert.deepEqual(mergeJar(sent, sent, { session: 'old' }), { session: 'old' })
    assert.deepEqual(mergeJar(sent, sent, { ...sent, remember: 'next' }), {
      session: 'old',
      remember: 'next',
    })
  })
})

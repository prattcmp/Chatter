import { test } from '@japa/runner'
import { DESKTOP_ORIGIN, NATIVE_ORIGIN } from '#services/client_request'
import { resetDatabase } from '#tests/helpers'

test.group('Desktop app', (group) => {
  group.each.setup(resetDatabase)

  test('{0} may read replies: {1}')
    .with([
      [DESKTOP_ORIGIN, true],
      [NATIVE_ORIGIN, true],
      ['https://evil.example', false],
      ['app://other', false],
      ['null', false],
    ] as const)
    .run(async ({ client, assert }, [origin, allowed]) => {
      for (const path of ['/app-state', '/m/unknown']) {
        const response = await client.get(path).header('origin', origin).accept('json')
        const answer = response.header('access-control-allow-origin')
        if (allowed) assert.equal(answer, origin, path)
        else assert.notEqual(answer, origin, path)
      }
    })

  test('a sign-in in the browser hands back to the app', async ({ client, assert }) => {
    const token = 'a-token_'.repeat(5)
    const response = await client.get('/auth/app-callback').qs({ token })
    response.assertStatus(200)
    assert.include(response.text(), `href="chatter://auth/app-callback?token=${token}"`)
    assert.equal(response.header('cache-control'), 'no-store')
  })

  test('only a token can end up on that page', async ({ client, assert }) => {
    const response = await client.get('/auth/app-callback').qs({ token: '"><script>x</script>' })
    response.assertStatus(200)
    assert.notInclude(response.text(), 'script')
  })
})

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

  test('that page looks like the app, and its style is allowed by the CSP', async ({
    client,
    assert,
  }) => {
    const token = 'a-token_'.repeat(5)
    const response = await client.get('/auth/app-callback').qs({ token })
    const html = response.text()
    // The app's colors, in light and dark, and its font.
    assert.include(html, '--paper:light-dark(#f6f6fa,#0a0815)')
    assert.include(html, '--btn:light-dark(#4a63e8,#6a8cff)')
    assert.include(html, '/fonts/lato-latin-400-normal.woff2')
    // An "Open Chatter" button, and the link opened at once.
    assert.include(
      html,
      `class="button" href="chatter://auth/app-callback?token=${token}">Open Chatter<`
    )
    assert.include(
      html,
      `http-equiv="refresh" content="0;url=chatter://auth/app-callback?token=${token}"`
    )
    // The style carries this response's nonce (production allows no other inline style).
    const nonce = /<style nonce="([^"]+)">/.exec(html)?.[1]
    assert.isString(nonce)
    assert.include(response.header('content-security-policy') ?? '', `'nonce-${nonce}'`)

    const font = await client.get('/fonts/lato-latin-700-normal.woff2')
    font.assertStatus(200)
  })

  test('only a token can end up on that page', async ({ client, assert }) => {
    const response = await client.get('/auth/app-callback').qs({ token: '"><script>x</script>' })
    response.assertStatus(200)
    assert.notInclude(response.text(), 'script')
  })
})

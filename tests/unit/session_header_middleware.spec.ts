import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import SessionHeaderMiddleware from '#middleware/session_header_middleware'

/**
 * The apps' cookie jar (X-Chatter-Session) goes back in the response's
 * headers, which a stream has sent already when it ends: the realtime
 * connection's server-sent events. That's no error.
 */
test.group('The apps’ cookie jar', () => {
  const asApp = async () => {
    const ctx = await testUtils.createHttpContext()
    ctx.request.request.headers['x-chatter-session'] = JSON.stringify({ chatter_session: 'abc' })
    return ctx
  }

  test('comes back with what the response set', async ({ assert }) => {
    const ctx = await asApp()
    await new SessionHeaderMiddleware().handle(ctx, async () => {
      ctx.response.append('set-cookie', 'remember=xyz; Path=/; HttpOnly')
    })
    assert.isUndefined(ctx.response.getHeader('set-cookie'))
    assert.deepEqual(JSON.parse(String(ctx.response.getHeader('x-chatter-session'))), {
      chatter_session: 'abc',
      remember: 'xyz',
    })
  })

  test('a stream that sent its headers already is left as it is', async ({ assert }) => {
    const ctx = await asApp()
    await new SessionHeaderMiddleware().handle(ctx, async () => {
      ctx.response.response.writeHead(200, { 'content-type': 'text/event-stream' })
    })
    assert.isTrue(ctx.response.response.headersSent)
  })
})

import { test } from '@japa/runner'

test.group('Health check', () => {
  test('responds without signing in', async ({ client }) => {
    const response = await client.get('/health')
    response.assertStatus(200)
    response.assertBody({ status: 'ok' })
  })
})

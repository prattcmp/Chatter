import { test } from '@japa/runner'
import { STARTUP_WAIT_MS, retryDelay, timeBudget, unreachableReply } from '#shared/startup'

test.group('Startup: time budget', () => {
  test('is shared by the steps that use it, and never goes below zero', ({ assert }) => {
    let clock = 1_000
    const left = timeBudget(STARTUP_WAIT_MS, () => clock)
    assert.equal(left(), STARTUP_WAIT_MS)
    // The app state took 3 seconds: the page gets the rest.
    clock += 3_000
    assert.equal(left(), STARTUP_WAIT_MS - 3_000)
    clock += 10_000
    assert.equal(left(), 0)
  })
})

test.group('Startup: background retries', () => {
  test('try {0} waits {1} ms')
    .with([
      [0, 0],
      [1, 5_000],
      [2, 10_000],
      [3, 20_000],
      [4, 40_000],
      [5, 60_000],
      [20, 60_000],
    ] as const)
    .run(({ assert }, [attempt, delay]) => assert.equal(retryDelay(attempt), delay))
})

test.group('Startup: replies that cannot be the server', () => {
  test('{0}')
    .with([
      ['JSON page data', 200, '{"chatEnabled":true}', false],
      ['an empty success', 204, '', false],
      ['a Wi-Fi sign-in page', 200, '<html><body>Sign in to Wi-Fi</body></html>', true],
      ["a gateway's error page", 504, '<html>Gateway Timeout</html>', true],
      ['a proxy giving up', 502, 'Bad Gateway', true],
      ["the server's own JSON 503", 503, '{"error":"Down for maintenance"}', false],
      ["the server's own 500", 500, '<html>oops</html>', false],
      ['a 404 without JSON', 404, 'Not Found', false],
    ] as const)
    .run(({ assert }, [, status, text, unreachable]) =>
      assert.equal(unreachableReply(status, text), unreachable)
    )
})

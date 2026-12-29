import { existsSync } from 'node:fs'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import router from '@adonisjs/core/services/router'
import { APP_PAGES } from '#shared/app_pages'
import { typedPasswordId } from '#shared/password_id'

test.group('App pages', () => {
  test('every page has its component, and its data at the same path on the server', ({
    assert,
  }) => {
    const served = new Set(
      Object.values(router.toJSON())
        .flat()
        .filter((route) => route.methods.includes('GET'))
        .map((route) => route.pattern)
    )
    for (const [path, name] of APP_PAGES) {
      assert.isTrue(existsSync(app.makePath('frontend/pages', `${name}.vue`)), name)
      assert.isTrue(served.has(path), path)
    }
  })
})

test.group('The email or number someone signed up with', () => {
  test('{0} is {1}')
    .with([
      [' Ada@Example.com ', 'ada@example.com'],
      ['(415) 555-0123', 'tel:+14155550123'],
      ['+1 415 555 0123', 'tel:+14155550123'],
      ['ada', null],
      ['ada@', null],
      ['555', null],
      ['', null],
    ] as const)
    .run(({ assert }, [typed, id]) => assert.equal(typedPasswordId(typed), id))
})

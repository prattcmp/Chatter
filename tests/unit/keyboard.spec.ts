import { test } from '@japa/runner'
import { keyboardOpen } from '#shared/keyboard'

test.group('keyboardOpen', () => {
  test('{0}')
    .with([
      // [case, layout height, visible height, scale, open]
      ['no keyboard', 844, 844, 1, false],
      ['iPhone keyboard', 844, 508, 1, true],
      ['Safari toolbars shrinking', 750, 830, 1, false],
      ['small drop below the threshold', 844, 720, 1, false],
      ['pinch-zoomed in, no keyboard', 844, 422, 2, false],
      ['pinch-zoomed in, keyboard up', 844, 254, 2, true],
    ] as const)
    .run(({ assert }, [, layout, visible, scale, open]) =>
      assert.equal(keyboardOpen(layout, visible, scale), open)
    )
})

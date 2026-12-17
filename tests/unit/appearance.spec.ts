import { test } from '@japa/runner'
import {
  APPEARANCE,
  APPEARANCE_NAMES,
  appearanceKey,
  defaultAppearance,
  hourCycleFor,
  normalizeAppearance,
} from '#shared/appearance'
import { TEXT_SIZE, normalizeTextSize, stepTextSize, textScale } from '#shared/text_size'

test.group('Appearance settings', () => {
  test('every setting has a default first, a key of its own, and keeps each value', ({
    assert,
  }) => {
    assert.deepEqual(APPEARANCE_NAMES, [
      'motion',
      'contrast',
      'density',
      'font',
      'clock',
      'options',
    ])
    assert.equal(defaultAppearance('motion'), 'system')
    assert.equal(defaultAppearance('contrast'), 'system')
    assert.equal(defaultAppearance('density'), 'comfortable')
    assert.equal(defaultAppearance('font'), 'lato')
    assert.equal(defaultAppearance('clock'), 'auto')
    assert.equal(defaultAppearance('options'), 'show')
    const keys = APPEARANCE_NAMES.map(appearanceKey)
    assert.deepEqual(keys, [
      'app_motion',
      'app_contrast',
      'app_density',
      'app_font',
      'app_clock',
      'app_options',
    ])
    // None clashes with the theme's or the text size's.
    assert.notIncludeMembers(keys, ['app_theme', 'app_text_size'])

    for (const name of APPEARANCE_NAMES) {
      for (const value of APPEARANCE[name]) assert.equal(normalizeAppearance(name, value), value)
    }
  })

  test('{0}: {1} falls back to the default')
    .with([
      ['motion', null],
      ['motion', 'none'],
      ['contrast', 'MORE'],
      ['density', ''],
      ['font', 'comic-sans'],
      ['clock', 12],
      ['clock', ' 24 '],
      ['clock', undefined],
      ['options', 'hover'],
    ] as [(typeof APPEARANCE_NAMES)[number], unknown][])
    .run(({ assert }, [name, value]) => {
      assert.equal(normalizeAppearance(name, value), defaultAppearance(name))
    })

  test('the clock picks the hour cycle, or leaves it to the language', ({ assert }) => {
    assert.equal(hourCycleFor('12'), 'h12')
    assert.equal(hourCycleFor('24'), 'h23')
    assert.isUndefined(hourCycleFor('auto'))

    const at = new Date(2026, 0, 1, 15, 5)
    const show = (clock: '12' | '24') =>
      at.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hourCycle: hourCycleFor(clock),
      })
    assert.equal(show('24'), '15:05')
    assert.match(show('12'), /^3:05\sPM$/)
  })
})

test.group('Text size', () => {
  test('{0} is kept as {1}')
    .with([
      [100, 100],
      [120, 120],
      [80, 80],
      [150, 150],
      [123, 120],
      [125, 130],
      [10, 80],
      [400, 150],
      [-5, 80],
      ['130', 130],
      [' 90 ', 90],
      // Nothing saved, or a damaged value, is normal.
      ...[null, undefined, '', '  ', 'large', 'NaN', Number.NaN, Infinity, {}, [120]].map(
        (value): [unknown, number] => [value, TEXT_SIZE.normal]
      ),
    ] as [unknown, number][])
    .run(({ assert }, [value, size]) => assert.equal(normalizeTextSize(value), size))

  test('A+ and A− move one step and stop at the ends; the CSS scale is a fraction', ({
    assert,
  }) => {
    assert.equal(stepTextSize(100, 1), 110)
    assert.equal(stepTextSize(100, -1), 90)
    assert.equal(stepTextSize(TEXT_SIZE.max, 1), TEXT_SIZE.max)
    assert.equal(stepTextSize(TEXT_SIZE.min, -1), TEXT_SIZE.min)

    // Every step from smallest to largest, and back.
    const sizes: number[] = [TEXT_SIZE.min]
    while (sizes.at(-1)! < TEXT_SIZE.max) sizes.push(stepTextSize(sizes.at(-1)!, 1))
    assert.deepEqual(sizes, [80, 90, 100, 110, 120, 130, 140, 150])
    let size: number = TEXT_SIZE.max
    for (let i = 0; i < 20; i++) size = stepTextSize(size, -1)
    assert.equal(size, TEXT_SIZE.min)

    assert.equal(textScale(100), '1')
    assert.equal(textScale(120), '1.2')
    assert.equal(textScale(80), '0.8')
    assert.equal(textScale(999), '1.5')
  })
})

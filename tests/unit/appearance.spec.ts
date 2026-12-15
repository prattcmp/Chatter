import { test } from '@japa/runner'
import {
  APPEARANCE,
  APPEARANCE_NAMES,
  appearanceKey,
  defaultAppearance,
  hourCycleFor,
  normalizeAppearance,
} from '#shared/appearance'

test.group('Appearance settings', () => {
  test('every setting has a default first and a key of its own', ({ assert }) => {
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
  })

  test('each value of each setting is kept as it is', ({ assert }) => {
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

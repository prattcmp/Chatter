import { test } from '@japa/runner'
import { TEXT_SIZE, normalizeTextSize, stepTextSize, textScale } from '#shared/text_size'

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
    ] as [unknown, number][])
    .run(({ assert }, [value, size]) => assert.equal(normalizeTextSize(value), size))

  test('nothing saved or a damaged value is normal: {0}')
    .with([null, undefined, '', '  ', 'large', 'NaN', Number.NaN, Infinity, {}, [120]])
    .run(({ assert }, value) => assert.equal(normalizeTextSize(value), TEXT_SIZE.normal))

  test('A+ and A− move one step and stop at the ends', ({ assert }) => {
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
  })

  test('the CSS scale is the size as a fraction', ({ assert }) => {
    assert.equal(textScale(100), '1')
    assert.equal(textScale(120), '1.2')
    assert.equal(textScale(80), '0.8')
    assert.equal(textScale(999), '1.5')
  })
})

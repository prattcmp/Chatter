import { test } from '@japa/runner'
import {
  APPS,
  CATEGORIES,
  CHATTER_GAPS,
  ROWS,
  SERVER_VIEW,
  SOURCES,
  tally,
} from '#shared/comparison'

/** The data behind /compare (frontend/pages/compare.vue). */
test.group('Comparison page data', () => {
  test('every row has a known category, a cell for each app and real sources', ({ assert }) => {
    const categories = new Set<string>(CATEGORIES.map((c) => c.id))
    const ids = new Set<string>()
    for (const row of ROWS) {
      assert.isFalse(ids.has(row.id), `duplicate row ${row.id}`)
      ids.add(row.id)
      assert.isTrue(categories.has(row.category), row.id)
      for (const app of APPS) {
        const cell = row.cells[app]
        assert.isNotEmpty(cell.summary, `${row.id} ${app}`)
        assert.isNotEmpty(cell.sources, `${row.id} ${app} has no source`)
        for (const source of cell.sources) assert.property(SOURCES, source)
      }
    }
    // Every category has rows, and every source is used.
    for (const category of categories) {
      assert.isTrue(
        ROWS.some((row) => row.category === category),
        `${category} is empty`
      )
    }
    const used = new Set(ROWS.flatMap((row) => APPS.flatMap((app) => row.cells[app].sources)))
    assert.sameMembers([...used], Object.keys(SOURCES))
    for (const line of SERVER_VIEW) assert.isTrue(ids.has(line.row), line.item)
    assert.isNotEmpty(CHATTER_GAPS)
  })

  test('sources are https links', ({ assert }) => {
    for (const source of Object.values(SOURCES)) assert.match(source.url, /^https:\/\//)
  })

  test('the tally counts strong 2, partial 1, weak 0 and leaves out what isn’t offered', ({
    assert,
  }) => {
    const cell = (rating: 'strong' | 'partial' | 'weak' | 'none') => ({
      rating,
      summary: rating,
      sources: [],
    })
    const row = (rating: 'strong' | 'partial' | 'weak' | 'none') => ({
      id: rating,
      category: 'encryption' as const,
      feature: rating,
      question: rating,
      cells: { chatter: cell(rating), signal: cell('weak'), whatsapp: cell('weak') },
    })
    const result = tally([row('strong'), row('partial'), row('weak'), row('none')], 'chatter')
    assert.deepEqual(result, {
      points: 3,
      possible: 6,
      percent: 50,
      counts: { strong: 1, partial: 1, weak: 1, none: 1 },
    })
    assert.equal(tally([], 'chatter').percent, 0)
  })
})

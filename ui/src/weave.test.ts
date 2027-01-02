import { expect, test } from 'vitest'
import { bands, fray, over, type Weave } from './weave'

const minute = 60_000
const yarn = (more: object) => ({ id: 1, agent: 'claude', status: 'merged', created: 0, finished: 10 * minute, spans: [[0, 4 * minute]] as [number, number][], knots: [], ...more })

test('only merged work is woven all the way across', () => {
  const [merged, stopped, live] = bands([yarn({}), yarn({ id: 2, status: 'ended' }), yarn({ id: 3, status: 'live', finished: null })], 20 * minute)
  expect(merged.reach).toBe(1)
  expect(stopped.reach).toBeLessThan(0.8)
  expect(live.reach).toBeGreaterThan(0.25)
  expect(live.reach).toBeLessThan(1)
})

test('longer work makes a wider band, within reason', () => {
  const rows = [1, 30, 100_000].map(m => bands([yarn({ spans: [[0, m * minute]] })], 0)[0].rows)
  expect(rows[0]).toBeLessThan(rows[1])
  expect(rows[2]).toBe(20)
  expect(bands([yarn({ spans: [] })], 0)[0].rows).toBe(4)
})

test('checkpoints stay inside what was woven', () => {
  const [b] = bands([yarn({ status: 'ended', knots: [{ at: -5 }, { at: 5 * minute }, { at: 99 * minute }] })], 0)
  expect(b.flecks[0]).toBe(0)
  expect(b.flecks[1]).toBeCloseTo(b.reach / 2)
  expect(b.flecks[2]).toBe(b.reach)
})

test('every weave holds together: each yarn goes over and under', () => {
  for (const weave of ['plain', 'twill', 'basket', 'diamond', 'herringbone', 'satin'] as Weave[]) {
    for (let n = 0; n < 16; n++) {
      const along = Array.from({ length: 16 }, (_, i) => [over(weave, i, n), over(weave, n, i)])
      for (const way of [0, 1]) expect(new Set(along.map(a => a[way])).size, `${weave} ${n} ${way}`).toBe(2)
    }
  }
})

test('a frayed end is always the same', () => {
  expect(fray(7, 3)).toBe(fray(7, 3))
  expect(new Set(Array.from({ length: 30 }, (_, r) => fray(7, r))).size).toBeGreaterThan(4)
})

import { describe, expect, it, test } from 'vitest'
import { aside, ownItems, pullState, snoozes, fileName, gaps, likeBefore, parse, review, sameLine, splitFiles, told, turns, makeClock, parseDiff, Sway, unixLines, withFiles, favourite, lasted, rivals, worked } from './strings'

test('idle gaps are compressed and order is kept', () => {
  const hour = 3_600_000
  const clock = makeClock([0, 30_000, hour, hour + 30_000], hour + 30_000, 1000)
  expect(clock(0)).toBe(0)
  expect(clock(30_000)).toBeCloseTo(0.3)
  expect(clock(hour)).toBeCloseTo(0.7)
  expect(clock(hour + 30_000)).toBe(1)
})

test('a new loom starts short instead of filling the width', () => {
  expect(makeClock([0], 2500)(2500)).toBeCloseTo(0.1)
})

test('a plucked string settles', () => {
  const s = new Sway()
  s.pluck(1)
  let frames = 0
  while (s.step(1 / 60, false)) if (++frames > 600) throw new Error('never settled')
  expect(frames).toBeGreaterThan(30)
  expect(s.offset(0.5)).toBe(0)
})

test('a slack string sags and stays pinned at its ends', () => {
  const s = new Sway()
  for (let i = 0; i < 600; i++) s.step(1 / 60, true)
  expect(s.offset(0.5)).toBeCloseTo(11)
  expect(s.offset(0)).toBe(0)
  expect(s.offset(1)).toBe(0)
})

test('diff lines keep their numbers, and content that looks like a header', () => {
  const lines = parseDiff('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@ fn\n same\n--- old\n+new\n')
  expect(lines).toEqual([
    { kind: 'hunk', text: 'fn', new: 1 },
    { kind: 'same', text: 'same', old: 1, new: 1 },
    { kind: 'del', text: '-- old', old: 2 },
    { kind: 'add', text: 'new', new: 2 },
  ])
})

test('a diff says how many unchanged lines it leaves out', () => {
  const lines = gaps(parseDiff('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -10,2 +10,2 @@\n same\n-old\n+new\n@@ -30,1 +30,2 @@\n+more\n last'))
  expect(lines.map(l => (l.kind === 'gap' ? l.count : l.kind))).toEqual([9, 'same', 'del', 'add', 18, 'add', 'same'])
})

test('a transcript becomes turns of words and work', () => {
  const got = turns([
    { kind: 'you', text: 'Fix it' }, { kind: 'tool', id: 'a', name: 'Read' }, { kind: 'said', text: 'Done' }, { kind: 'result', id: 'a' }, { kind: 'you', text: 'Thanks' },
  ])
  expect(got.map(t => t.parts.map(p => p.kind))).toEqual([['work', 'say'], []])
  expect(got[0].parts[0]).toMatchObject({ items: [{ id: 'a' }, { id: 'a', kind: 'result' }] })
})

test('markdown keeps code as code and joins tables', () => {
  expect(parse('# Hi\n\nOne\ntwo\n\n- a\n  - b\n\n```ts\n# not a heading\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |')).toEqual([
    { kind: 'h', level: 1, text: 'Hi' },
    { kind: 'p', text: 'One\ntwo' },
    { kind: 'list', ordered: false, items: [{ text: 'a', depth: 0 }, { text: 'b', depth: 1 }] },
    { kind: 'code', lang: 'ts', text: '# not a heading' },
    { kind: 'table', rows: [['a', 'b'], ['1', '2']] },
  ])
})

describe('messages and files', () => {
  it('takes a message with files apart again', () => {
    const sent = withFiles('Make it look like this', ['/data/attachments/1a2b3c4d-shot.png'])
    expect(splitFiles(sent)).toEqual(['Make it look like this', ['/data/attachments/1a2b3c4d-shot.png']])
    expect(splitFiles('no files')).toEqual(['no files', []])
    expect(withFiles('', ['/a'])).toMatch(/^Look at the attached file\./)
    expect(fileName('C:\\data\\1a2b3c4d-shot.png')).toBe('shot.png')
  })
  it('names the place of every comment', () => {
    const text = review([{ path: 'a.ts', line: 3, gone: false, code: '  let x', text: 'Use const' }, { path: 'b.ts', line: 9, gone: true, code: '', text: 'Keep this' }])
    expect(text).toContain('a.ts, line 3 (let x):\nUse const')
    expect(text).toContain('b.ts, removed line 9:\nKeep this')
  })
  it('keeps Windows line ends, and only where the whole file has them', () => {
    expect(likeBefore('a\nb\nc', 'a\r\nb')).toBe('a\r\nb\r\nc')
    expect(likeBefore('a\nb', 'a\nb')).toBe('a\nb')
    expect(unixLines('a\r\nb')).toBe('a\nb')
  })
  it('goes on counting after a code block in a list', () => {
    const lists = parse('1. one\n```\nx\n```\n2. two').filter(b => b.kind === 'list')
    expect(lists.map(l => l.start)).toEqual([1, 2])
  })
})

test('a comment finds its line again after the diff was loaded anew', () => {
  const text = ['@@ -1,2 +1,2 @@', ' same', '-old', '+new'].join('\n')
  const [first, again] = [parseDiff(text), parseDiff(text)]
  for (const line of first) assertSame(again.filter(l => sameLine(l, line)), line)
  expect(parseDiff(text.replace('+new', '+newer')).some(l => sameLine(l, first.at(-1)!))).toBe(false)
  function assertSame(found: unknown[], line: unknown) { expect(found).toEqual([line]) }
})

test('says who got a message and who gets it later', () => {
  expect(told(1, 0)).toBe('Sent to 1 agent')
  expect(told(3, 0)).toBe('Sent to 3 agents')
  expect(told(1, 2)).toBe('Sent to 1 agent. 2 more get it once they are free')
  expect(told(0, 1)).toBe('1 agent gets it once it is free')
})

test('offers sensible moments to come back', () => {
  const names = (d: Date, limited?: number) => snoozes(d, limited).map(s => s[0])
  const friday = new Date(2027, 0, 1, 10)
  expect(names(friday)).toEqual(['In an hour', 'This evening', 'Tomorrow morning', 'Next Monday', 'Until it needs me'])
  expect(new Date(snoozes(friday)[3][1])).toEqual(new Date(2027, 0, 4, 9))
  expect(names(new Date(2027, 0, 3, 20))).toEqual(['In an hour', 'Tomorrow morning', 'Until it needs me'])
  expect(new Date(snoozes(new Date(2027, 0, 4, 10))[3][1])).toEqual(new Date(2027, 0, 11, 9))
  expect(names(friday, friday.getTime() + 1)[0]).toBe('When the limit resets')
})

test('says how a pull request stands', () => {
  const p = { state: 'open', draft: false, checks: 'passing', failing: [] as string[], conflicts: false, reviews: [] }
  expect(pullState(p)).toBe('Checks pass')
  expect(pullState({ ...p, checks: 'failing', failing: ['lint'], conflicts: true, draft: true })).toBe('lint failed, Conflicts, Draft')
  expect(pullState({ ...p, checks: 'none' })).toBe('Open')
  expect(pullState({ ...p, state: 'merged' })).toBe('Merged')
})

test('a side chat shows only its own part', () => {
  expect(aside('/side why?\nreally')).toBe('why?\nreally')
  expect(aside(' /btw')).toBe('')
  expect(aside('/sidebar is broken')).toBe(null)
  const you = (text: string) => ({ kind: 'you' as const, text })
  expect(ownItems([you('main'), you('Some role\n\nwhy?'), you('more')], 'why?').map(i => i.text)).toEqual(['why?', 'more'])
  expect(ownItems([you('main')], 'why?').length).toBe(1)
})

test('finds the answers to one task', () => {
  const t = (id: number, more = {}) => ({ id, project: '/a', task: 'Fix it', base: 'abc', branch: `b${id}`, side: null, conductor: false, ...more })
  const all = [t(1), t(2, { task: ' Fix it\n' }), t(3, { base: 'def' }), t(4, { project: '/b' }), t(5, { branch: null }), t(6, { side: 1 }), t(7, { conductor: true }), t(8, { task: '' }), t(9, { task: '' })]
  expect(rivals(all, all[0]).map(x => x.id)).toEqual([1, 2])
  // One answer is nothing to compare, and neither are threads without a task.
  for (const n of [2, 3, 4, 5, 6, 7]) expect(rivals(all, all[n])).toEqual([])
})

test('suggests an answer only when checks tell them apart', () => {
  const a = (id: number, passed: boolean | null, lines: number, files = 1) => ({ id, passed, files, lines })
  expect(favourite([a(1, true, 9), a(2, null, 3)])).toBe(null)
  expect(favourite([a(1, false, 9), a(2, false, 3)])).toBe(null)
  expect(favourite([a(1, true, 9), a(2, false, 3)])).toEqual({ id: 1, why: 'The only one that passes' })
  expect(favourite([a(1, true, 9), a(2, true, 3), a(3, false, 1)])).toEqual({ id: 2, why: 'Passes with the smallest change' })
  // Doing nothing passes too, but it is no answer.
  expect(favourite([a(1, true, 9), a(2, true, 0, 0)])?.id).toBe(1)
  expect(favourite([a(1, true, 9), a(2, null, 0, 0)])?.id).toBe(1)
})

test('adds up time at work', () => {
  expect(worked([[0, 1500], [4000, 5000], [9, 3]])).toBe(2500)
  expect([20, 800, 61_000, 3_660_000].map(lasted)).toEqual(['<1s', '1s', '1m 1s', '1h 1m'])
})

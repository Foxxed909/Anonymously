/**
 * Stands in for the core when the interface is shown on a web page (`npm run demo`).
 * It has the same exports as `heddle.ts`. Agents, files and costs are made up here,
 * nothing runs, and nothing you type leaves the page.
 */
import type { Agent, Thread } from './state'
import type { Item } from './strings'

const HOME = 'https://github.com/Foxxed909/Anonymously'
const DIR = '/home/you/code/weather-app'
const minute = 60_000
const born = Date.now()

const listeners = new Map<string, Set<(data: any) => void>>()
const sinks = new Map<number, (data: Uint8Array, done: () => void) => void>()
const printed = new Map<number, string>()
const emit = (event: string, data: unknown) => listeners.get(event)?.forEach(fn => fn(data))
export function on(event: string, fn: (data: any) => void): () => void {
  const set = listeners.get(event) ?? new Set()
  listeners.set(event, set.add(fn))
  return () => set.delete(fn)
}

const levels: [string, string][] = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]
const agent = (id: string, name: string, more: Partial<Agent> = {}): Agent => ({
  id, name, found: true, task: id !== 'shell', resume: id !== 'shell', accounts: false,
  choices: id === 'shell' ? [] : [{ id: 'effort', name: 'Effort', values: levels, free: false }, { id: 'mode', name: 'Permissions', values: [['ask', 'Ask before edits'], ['edits', 'Accept edits'], ['auto', 'Never ask']], free: false }], ...more,
})
const agents = [agent('claude', 'Claude Code'), agent('codex', 'Codex'), agent('gemini', 'Gemini'), agent('opencode', 'OpenCode'), agent('shell', 'Shell')]

/** What a thread did: its conversation, and a diff for each file it changed. */
interface Work { items: Item[]; files: Record<string, string>; fails?: string; until: number; steps: Item[]; last: string }
const work = new Map<number, Work>()
const threads = new Map<number, Thread>()
let next = 0

const said = (text: string): Item => ({ kind: 'said', text })
const tool = (name: string, detail: string, edit?: [string, string]): Item[] => {
  const id = `s${Math.random()}`
  return [{ kind: 'tool', id, name, detail, edit }, { kind: 'result', id, ok: true, text: edit ? 'Saved' : 'Done' }]
}
const hunk = (at: number, body: string) => `@@ -${at} +${at} @@\n${body.replace(/^\n|\n$/g, '')}`
const counts = (diff: string) => {
  const lines = diff.split('\n').filter(l => !l.startsWith('@@'))
  return { added: lines.filter(l => l[0] === '+').length, removed: lines.filter(l => l[0] === '-').length }
}

const SEARCH = 'Show matching cities while you type, without a button'
const tests = `
+test('shows cities while typing', async () => {
+  render(<Search />)
+  await type('lis')
+  expect(await screen.findByText('Lisbon')).toBeVisible()
+})`
const deferred = hunk(8, `
 export function Search() {
   const [query, setQuery] = useState('')
-  const [results, setResults] = useState<City[]>([])
+  const later = useDeferredValue(query)
+  const results = useMemo(() => findCities(later), [later])
 
-  const submit = () => setResults(findCities(query))
-
   return (
-    <form onSubmit={submit}>
+    <search>
       <input value={query} onInput={e => setQuery(e.currentTarget.value)} />
-      <button>Search</button>
       <Cities list={results} />
-    </form>
+    </search>
   )
 }`)
const eager = hunk(8, `
 export function Search() {
   const [query, setQuery] = useState('')
   const [results, setResults] = useState<City[]>([])
 
-  const submit = () => setResults(findCities(query))
+  useEffect(() => {
+    setTimeout(() => setResults(findCities(query)), 300)
+  }, [query])
 
   return (
-    <form onSubmit={submit}>
+    <div>
       <input value={query} onInput={e => setQuery(e.currentTarget.value)} />
-      <button>Search</button>
       <Cities list={results} />
-    </form>
+    </div>
   )
 }`)
const thorough = `${hunk(3, `
+/** Runs \`work\` once things have been still for \`wait\` milliseconds. */
+export function debounce<T extends unknown[]>(work: (...args: T) => void, wait = 200) {
+  let timer = 0
+  const run = (...args: T) => {
+    clearTimeout(timer)
+    timer = window.setTimeout(() => work(...args), wait)
+  }
+  run.cancel = () => clearTimeout(timer)
+  return run
+}
+`)}\n${hunk(22, `
 export function Search() {
   const [query, setQuery] = useState('')
   const [results, setResults] = useState<City[]>([])
+  const [busy, setBusy] = useState(false)
+  const look = useMemo(() => debounce((text: string) => {
+    setResults(text.length < 2 ? [] : findCities(text))
+    setBusy(false)
+  }), [])
+  useEffect(() => look.cancel, [look])
 
-  const submit = () => setResults(findCities(query))
+  const change = (text: string) => {
+    setQuery(text)
+    setBusy(true)
+    look(text)
+  }
 
   return (
-    <form onSubmit={submit}>
-      <input value={query} onInput={e => setQuery(e.currentTarget.value)} />
-      <button>Search</button>
+    <div role="search" aria-busy={busy}>
+      <input value={query} onInput={e => change(e.currentTarget.value)} />
       <Cities list={results} />
-    </form>
+    </div>
   )
 }`)}`

interface Given { agent: string; task: string; title?: string; ago?: number; spans?: [number, number][]; status?: Thread['status']; mood?: Thread['mood']; knots?: number[]; files?: Record<string, string>; items?: Item[]; fails?: string; cost?: number; tokens?: number; options?: Record<string, string>; branch?: boolean; until?: number; settled?: boolean }
/** Times are minutes before the page was opened. */
function add(g: Given): Thread {
  const id = ++next
  const created = Date.now() - (g.ago ?? 0) * minute
  const status = g.status ?? 'live'
  const title = g.title ?? (g.task.trim().split('\n')[0].slice(0, 48) || agents.find(a => a.id === g.agent)!.name)
  const files = g.files ?? {}
  const spans = (g.spans ?? []).map(([a, b]): [number, number] => [Date.now() - a * minute, Date.now() - b * minute])
  const t: Thread = {
    id, project: DIR, title, task: g.task, agent: g.agent, created, status, spans, base: 'c0ffee',
    branch: g.branch === false ? null : `loom/${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}-${id}`, dir: g.branch === false ? DIR : `${DIR}-${id}`,
    finished: status === 'live' ? null : spans.at(-1)?.[1] ?? created, code: status === 'ended' ? 130 : null,
    knots: (g.knots ?? []).map((ago, n) => ({ n: n + 1, at: Date.now() - ago * minute, label: 'Went quiet', files: Object.keys(files).length })),
    pty: status === 'live' ? id : null, mood: g.mood ?? 'quiet', options: g.options ?? {}, account: null, queue: [], snoozed: null, settled: g.settled ? created : null, side: null, pull: null,
    preparing: null, fresh: false, turn: null, limited: null, conductor: false, past: [], wants: null,
    info: g.agent === 'shell' ? null : { model: 'Simulated', effort: g.options?.effort ?? 'medium', tokens: g.tokens ?? 18_000, window: 200_000, cost: g.cost ?? 0.08 },
  }
  threads.set(id, t)
  work.set(id, { items: [...(g.task ? [{ kind: 'you', text: g.task } as Item] : []), ...(g.items ?? [])], files, fails: g.fails, until: g.until ?? 0, steps: [], last: '' })
  printed.set(id, g.task ? `\x1b[38;5;114m●\x1b[0m ${g.task}\r\n` : '$ ')
  return t
}

const shown = (t: Thread) => emit('thread', { ...t })
function print(t: Thread, text: string) {
  printed.set(t.id, `${printed.get(t.id) ?? ''}${text}`.slice(-20_000))
  sinks.get(t.id)?.(new TextEncoder().encode(text), () => {})
}

const old = (agent: string, task: string, from: number, to: number, more: Partial<Given> = {}) => add({ agent, task, ago: from, spans: [[from, from - (from - to) * 0.45], [from - (from - to) * 0.6, to]], status: 'merged', knots: [from - (from - to) * 0.45, to], cost: 0.31, items: [said('Done, and the tests pass.')], files: { 'src/app.tsx': hunk(4, "\n-import { Today } from './old'\n+import { Today } from './today'") }, ...more })
old('claude', 'Fix the expired session bug on the login page', 212, 181)
old('codex', 'Add a seven day forecast', 196, 148)
old('gemini', 'Switch between °C and °F', 171, 158)
old('opencode', 'Dark mode that follows the system', 139, 118, { status: 'ended' })
old('claude', 'Make the map usable with a keyboard', 124, 83)
old('codex', 'Load wind arrows only when they are in view', 97, 74)
add({
  agent: 'claude', task: 'Cache the radar tiles so the map opens at once', ago: 41, spans: [[41, 34], [31, 22], [18, 9], [6, 0]], knots: [34, 22, 9], mood: 'working', cost: 1.12, tokens: 96_000, until: Infinity,
  files: {
    'src/radar/cache.ts': hunk(1, "\n+const KEEP = 400\n+\n+/** Tiles seen most recently, oldest first. */\n+export class Tiles {\n+  #all = new Map<string, ImageBitmap>()\n+\n+  get(key: string) {\n+    const tile = this.#all.get(key)\n+    if (tile) this.#touch(key, tile)\n+    return tile\n+  }\n+}"),
    'src/radar/map.tsx': hunk(31, "\n   const draw = async (z: number, x: number, y: number) => {\n-    const tile = await load(z, x, y)\n+    const key = `${z}/${x}/${y}`\n+    const tile = tiles.get(key) ?? (await load(z, x, y))\n     paint(tile, x, y)"),
  },
  items: [
    { kind: 'thought', text: 'The map asks for every tile again on each pan. A small cache keyed by zoom and position would stop that, as long as it forgets old tiles.' },
    ...tool('Read', 'src/radar/map.tsx'), ...tool('Edit', 'src/radar/cache.ts', ['', 'const KEEP = 400']), ...tool('Bash', 'npm test -- radar'),
    said('The map now keeps the **400 tiles** you saw last. Panning back no longer loads anything.\n\nI am measuring how much memory that takes before I call it done.'),
  ],
})
const asker = add({
  agent: 'claude', task: 'Clean up the release script', ago: 13, spans: [[13, 7], [5, 2]], knots: [7], mood: 'asking', cost: 0.27, tokens: 31_000,
  files: { 'scripts/release.sh': hunk(1, '\n #!/usr/bin/env bash\n+set -euo pipefail\n \n-cd $(dirname $0)/..\n+cd "$(dirname "$0")/.."\n npm run build') },
  items: [...tool('Read', 'scripts/release.sh'), ...tool('Edit', 'scripts/release.sh', ['cd $(dirname $0)/..', 'cd "$(dirname "$0")/.."']), said('The script stops at the first error now. To be sure it still builds from nothing, I want to delete the old build and run it.')],
})
asker.wants = { tool: 'Bash', detail: 'rm -rf dist && ./scripts/release.sh --dry-run' }
const race = (agent: string, more: Partial<Given>) => add({ agent, task: SEARCH, ago: 24, knots: [6], ...more })
race('claude', { spans: [[24, 21], [20, 18]], cost: 0.19, files: { 'src/search.tsx': eager }, options: { effort: 'low' }, fails: "\n FAIL  src/search.test.tsx > shows the newest answer when typing fast\n\n Expected: \"Lisbon\"\n Received: \"Lima\"\n\n An earlier search finished last and replaced the newer one.\n\n Tests  1 failed | 41 passed (42)", items: [...tool('Edit', 'src/search.tsx', ['const submit = …', 'useEffect(…)']), said('Results now appear 300 ms after you stop typing.')] })
race('codex', { spans: [[24, 19], [17, 11]], cost: 0.44, files: { 'src/search.tsx': deferred, 'src/search.test.tsx': hunk(20, tests) }, items: [...tool('Read', 'src/search.tsx'), ...tool('Edit', 'src/search.tsx', ['const submit = …', 'const later = useDeferredValue(query)']), ...tool('Bash', 'npm test'), said('The list follows what you type. React drops the searches that are out of date, so there is no timer to get wrong.')] })
race('gemini', { spans: [[24, 15], [13, 6]], cost: 0.38, files: { 'src/search.tsx': thorough, 'src/search.test.tsx': hunk(20, tests), 'src/search.css': hunk(1, '\n+[aria-busy="true"] ul { opacity: 0.6; }') }, items: [...tool('Edit', 'src/search.tsx', ['const submit = …', 'const look = debounce(…)']), ...tool('Bash', 'npm test'), said('Typing now waits 200 ms before it searches, and the list fades while it does.')] })
add({ agent: 'opencode', task: 'Explain the forecast maths in the docs', ago: 9, spans: [[9, 6], [4, 0]], knots: [6], mood: 'working', cost: 0.06, until: Infinity, files: { 'docs/forecast.md': hunk(1, '\n+# How a forecast is made\n+\n+Each model votes, and recent winners count for more.') }, items: [...tool('Read', 'src/forecast/blend.ts'), said('I am writing this for somebody who has never seen the code.')] })

const settings: Record<string, unknown> = {}
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'change'

/** Give an agent something to do. It reads, thinks, edits and reports, over a few seconds. */
function begin(t: Thread, text: string, answer?: string) {
  const w = work.get(t.id)!
  const nth = [...threads.values()].filter(x => x.task === t.task).indexOf(t)
  const path = `src/${slug(text)}.ts`
  const extra = Array.from({ length: 2 + nth * 7 }, (_, i) => `+  // Step ${i + 1}`).join('\n')
  if (t.agent !== 'shell' && !answer) {
    w.steps = [
      { kind: 'thought', text: `I will look for where this belongs first: ${text}` },
      ...tool('Read', 'src/app.tsx'), ...tool('Edit', path, ['', `export function ${slug(text).replace(/-(\w)/g, (_, c) => c.toUpperCase()).replace(/^\d/, '_')}() {}`]), ...tool('Bash', 'npm test'),
    ]
    w.files = { ...w.files, [path]: hunk(1, `\n+/** ${text.slice(0, 70).replace(/\n/g, ' ')} */\n+export function change() {\n${extra}\n+}`) }
  }
  w.last = answer ?? (t.agent === 'shell' ? '' : `This is a simulated agent, so I only pretended: **${Object.keys(w.files).length} ${Object.keys(w.files).length === 1 ? 'file' : 'files'}** changed. With the real app, the agents on your computer do this in your own repository.`)
  w.until = Date.now() + 5000 + nth * 1500 + Math.random() * 2500
  Object.assign(t, { status: 'live', mood: 'working', pty: t.id, finished: null, code: null, wants: null, settled: null, snoozed: null })
  t.spans = [...t.spans, [Date.now(), Date.now() + 1]]
  shown(t)
}
function tie(t: Thread, label = 'Went quiet') {
  t.knots = [...t.knots, { n: (t.knots.at(-1)?.n ?? 0) + 1, at: Date.now(), label, files: Object.keys(work.get(t.id)!.files).length }]
}
function rest(t: Thread) {
  const w = work.get(t.id)!
  w.items.push(...w.steps.splice(0), ...(w.last ? [said(w.last)] : []))
  t.mood = 'quiet'
  if (t.branch) tie(t)
  if (t.info) t.info = { ...t.info, tokens: (t.info.tokens ?? 0) + 9000, cost: (t.info.cost ?? 0) + 0.07 }
  print(t, `\r\n\x1b[38;5;114m●\x1b[0m ${w.last.replace(/\*\*/g, '')}\r\n`)
  shown(t)
  const waiting = t.queue.shift()
  if (waiting) setTimeout(() => tell(t, waiting.text), 400)
}
function tell(t: Thread, text: string) {
  work.get(t.id)!.items.push({ kind: 'you', text })
  print(t, `\r\n\x1b[1m> ${text.replace(/\n/g, '\r\n  ')}\x1b[0m\r\n`)
  begin(t, text)
}

const chores = ['reading src/radar/map.tsx', 'reading src/forecast/blend.ts', 'npm test -- radar', '42 tests passed', 'editing src/radar/cache.ts', 'measuring memory: 61 MB', 'reading docs/forecast.md', 'looking for other callers']
let beat = 0
/** Four times a second, like the real one. */
function tick() {
  beat++
  const now = Date.now()
  const pulses: Record<number, number> = {}
  for (const t of threads.values()) {
    if (t.status !== 'live' || t.mood !== 'working') continue
    const w = work.get(t.id)!
    if (now > w.until) {
      rest(t)
      continue
    }
    // Agents print in bursts, with a breath in between.
    if (Math.sin(beat * 0.21 + t.id * 1.9) + Math.random() * 0.7 < 0.1) continue
    pulses[t.id] = Math.round(10 ** (1 + Math.random() * 2.6))
    t.spans.at(-1)![1] = now
    if (w.steps.length && Math.random() < 0.3) w.items.push(w.steps.shift()!)
    if (Math.random() < 0.3) print(t, `\x1b[38;5;110m  ·\x1b[0m ${chores[Math.floor(Math.random() * chores.length)]}\r\n`)
    if (w.until === Infinity && Math.random() < 0.004) {
      tie(t, 'Still at it')
      shown(t)
    }
  }
  if (Object.keys(pulses).length) emit('pulse', pulses)
}

const find = (id: number) => {
  const t = threads.get(id)
  if (!t) throw new Error('That thread no longer exists')
  return t
}
function end(t: Thread, status: Thread['status'] = 'ended') {
  Object.assign(t, { status, mood: 'quiet', finished: Date.now(), code: status === 'ended' ? 130 : null, wants: null })
  work.get(t.id)!.steps = []
}
function merge(id: number) {
  const t = find(id)
  end(t, 'merged')
  shown(t)
}
const day = (ago: number) => new Date(born - ago * 86_400_000).toISOString().slice(0, 10)
const sum = (cost: number) => ({ input: cost * 9000, output: cost * 21_000, read: cost * 610_000, written: cost * 52_000, cost, unpriced: 0 })
const only = (what: string) => () => { throw new Error(`${what} needs the real app. This page only simulates it.`) }
const tree: Record<string, string> = {
  'README.md': '# Weather\n\nA small forecast, for people who look out of the window first.\n',
  'package.json': '{\n  "name": "weather-app",\n  "scripts": {\n    "dev": "vite",\n    "test": "vitest run"\n  }\n}\n',
  'src/app.tsx': "import { Search } from './search'\nimport { Today } from './today'\n\nexport const App = () => (\n  <main>\n    <Search />\n    <Today />\n  </main>\n)\n",
  'src/search.tsx': "export function Search() {\n  const [query, setQuery] = useState('')\n  const [results, setResults] = useState<City[]>([])\n  // …\n}\n",
  'src/forecast/blend.ts': '/** Each model votes, and recent winners count for more. */\nexport const blend = (votes: Vote[]) => votes.reduce((sum, v) => sum + v.value * v.weight, 0)\n',
}

const commands: Record<string, (a: any) => unknown> = {
  state: () => ({ agents, problem: null, projects: [{ path: DIR, name: 'weather-app', branch: 'main' }], threads: [...threads.values()], accounts: [], limits: {}, settings, asks: [] }),
  projects: () => [{ path: DIR, name: 'weather-app', branch: 'main' }],
  machine: () => ({ battery: null, free: null }),
  update: () => ({ version: 'demo', latest: null, url: null }),
  wallpaper: () => '',
  looking: () => null,
  set: a => { settings[a.key] = a.value; emit('setting', a) },
  'thread.create': a => {
    const t = add({ agent: a.agent, task: a.task, options: a.options, branch: a.isolate, title: a.conductor ? 'Conductor' : undefined })
    if (a.task) queueMicrotask(() => begin(t, a.task))
    return t
  },
  'thread.changes': ({ id, knot }) => {
    const w = work.get(id)!
    const t = find(id)
    const paths = Object.keys(w.files).slice(0, knot === null ? undefined : Math.max(1, t.knots.find(k => k.n === knot)?.files ?? 1))
    const others = [...threads.values()].filter(o => o.id !== id && o.status !== 'merged' && o.settled === null && t.status !== 'merged')
    return {
      from: 'c0ffee', tree: `${id}${paths.length}${t.knots.length}`, into: 'main', files: paths.map(path => ({ path, ...counts(w.files[path]) })),
      shared: Object.fromEntries(paths.map(p => [p, others.filter(o => p in work.get(o.id)!.files).map(o => o.id)]).filter(([, who]) => who.length)),
    }
  },
  'thread.diff': ({ id, path }) => ({ text: work.get(id)!.files[path] ?? '', cut: false }),
  'thread.chat': ({ id, at }) => { const { items } = work.get(id)!; return { has: items.length > 0, items: items.slice(at), next: items.length } },
  'thread.output': ({ id }) => printed.get(id) ?? '',
  'thread.check': async ({ id }) => {
    await new Promise(done => setTimeout(done, 1500 + Math.random() * 900))
    const w = work.get(id)!
    return { passed: !w.fails, code: w.fails ? 1 : 0, late: false, ms: 6000 + Math.random() * 5000, tail: w.fails?.trim() ?? ' ✓ src/forecast.test.ts (17 tests)\n ✓ src/search.test.tsx (25 tests)\n\n Tests  42 passed (42)' }
  },
  'thread.merge': a => merge(a.id),
  'thread.choose': a => { merge(a.id); let left = 0; for (const o of a.others.map(find)) { if (o.mood !== 'quiet') { left++; continue } end(o); o.settled = Date.now(); shown(o) } return left },
  'thread.queue': ({ id, text, after }) => {
    const t = find(id)
    if (t.status === 'live' && t.mood === 'quiet') { tell(t, text); return true }
    t.queue = [...t.queue, { id: Date.now(), text, after }]
    shown(t)
    return false
  },
  'thread.unqueue': ({ id, message }) => { const t = find(id); const q = t.queue.find(x => x.id === message); t.queue = t.queue.filter(x => x !== q); shown(t); return q },
  'thread.reword': ({ id, message, text }) => { const t = find(id); t.queue = t.queue.map(q => (q.id === message ? { ...q, text } : q)); shown(t) },
  'thread.send': ({ id, message }) => { const t = find(id); const q = t.queue.find(x => x.id === message)!; t.queue = t.queue.filter(x => x !== q); tell(t, q.text) },
  'thread.stop': ({ id }) => { const t = find(id); if (t.branch) tie(t); end(t); shown(t) },
  'thread.resume': ({ id }) => { const t = find(id); Object.assign(t, { status: 'live', mood: 'quiet', pty: id, finished: null, code: null, settled: null }); shown(t) },
  'thread.rename': ({ id, title }) => { const t = find(id); t.title = title; shown(t) },
  'thread.remove': ({ id }) => { for (const t of [...threads.values()]) if (t.id === id || t.side === id) { threads.delete(t.id); emit('removed', t.id) } },
  'thread.checkpoint': ({ id }) => { const t = find(id); tie(t, 'Saved by you'); shown(t); return true },
  'thread.restore': ({ id, knot }) => { const t = find(id); tie(t, `Back to checkpoint ${knot}`); shown(t) },
  'thread.revert': ({ id, path }) => { const t = find(id); delete work.get(id)!.files[path]; tie(t, `Undid ${path}`); shown(t) },
  'thread.settle': ({ id, yes }) => { const t = find(id); if (yes && t.mood !== 'quiet') throw new Error(`“${t.title}” is still busy. Let it finish, or stop it first.`); if (yes) end(t, t.status === 'merged' ? 'merged' : 'ended'); t.settled = yes ? Date.now() : null; shown(t) },
  'thread.snooze': ({ id, until }) => { const t = find(id); t.snoozed = until; shown(t) },
  'thread.side': ({ id, text }) => { const main = find(id); const t = add({ agent: main.agent, task: text, branch: false }); t.side = id; t.dir = main.dir; begin(t, text, 'A side chat answers next to the thread and leaves it undisturbed. This one is simulated.'); return t },
  'thread.handoff': ({ id, agent }) => { const t = find(id); t.past = [...t.past, t.agent]; t.agent = agent; begin(t, t.task) },
  say: ({ ids, text }) => { let [sent, later] = [0, 0]; for (const t of ids.map(find)) { if (t.mood === 'quiet') { tell(t, text); sent++ } else { t.queue = [...t.queue, { id: Date.now() + t.id, text, after: 0 }]; shown(t); later++ } } return { sent, later } },
  find: ({ text }) => [...threads.values()].flatMap(t => (printed.get(t.id) ?? '').replace(/\x1b\[[\d;]*m/g, '').split('\r\n').filter(l => text.trim().length > 1 && l.toLowerCase().includes(text.trim().toLowerCase())).slice(-2).map(line => ({ id: t.id, line: line.trim() }))),
  usage: ({ days }) => ({
    days: Object.fromEntries(Array.from({ length: days }, (_, i) => [day(i), sum(0.6 + 3.4 * Math.abs(Math.sin(i * 1.7 + 1) * Math.cos(i * 0.6)))])),
    models: { Simulated: sum(41.2) }, projects: { [DIR]: sum(41.2) }, since: born - 30 * 86_400_000,
  }),
  scripts: () => [{ name: 'dev', run: 'npm run dev', from: 'package.json' }, { name: 'test', run: 'npm run test', from: 'package.json' }],
  files: ({ path }) => {
    const inside = Object.keys(tree).filter(f => !path || f.startsWith(`${path}/`)).map(f => f.slice(path ? path.length + 1 : 0))
    return [...new Set(inside.map(f => f.split('/')[0]))].map(name => ({ name, dir: !inside.includes(name) })).sort((a, b) => +b.dir - +a.dir || a.name.localeCompare(b.name))
  },
  'files.find': ({ path }) => Object.keys(tree).filter(f => f.includes(path)),
  'files.read': ({ path }) => ({ text: tree[path] ?? '' }),
  'git.history': () => ({ branch: 'main', remote: 'origin', dirty: 0, ahead: 0, commits: [...threads.values()].filter(t => t.status === 'merged').toReversed().map((t, i) => ({ id: `${(t.id * 48271).toString(16)}a7c`, text: `Merge thread: ${t.title}`, who: 'You', at: t.finished!, refs: i ? '' : 'main' })) }),
  github: () => ({ pulls: [], issues: [] }),
  ports: () => [{ port: 5173, pid: 4242, name: 'vite' }],
  docker: () => [], env: () => [], context: () => ({ files: [], servers: [] }), setups: () => [], 'crew.repo': () => null, folders: () => [],
  'voice.state': () => ({ recorder: null, whisper: null, model: null, speaker: null, models: '' }),
  'picture.save': ({ name, data }) => {
    if (window.top !== window) throw new Error('This page is inside another one and may not save files. Right-click the cloth to keep it.')
    const link = Object.assign(document.createElement('a'), { href: `data:image/png;base64,${data}`, download: `${slug(name)}.png` })
    link.click()
    return { path: link.download }
  },
  'files.write': only('Saving a file'), 'project.open': only('Opening a repository'), attach: only('Attaching a file'), 'voice.start': only('Dictation'), 'thread.pull': only('Opening a pull request'), 'thread.watch': only('Watching a pull request'),
  'thread.export': only('Saving a thread'), digest: only('A digest'), quit: only('Quitting'), 'git.commit': only('Committing'), 'git.push': only('Pushing'), 'account.add': only('Adding an account'), 'wallpaper.set': only('A wallpaper'), speak: only('Reading aloud'),
}

export async function call<T = void>(cmd: string, args: object = {}): Promise<T> {
  // As over a socket: never in the same breath, and never the very same objects.
  await new Promise(done => setTimeout(done, 12))
  const run = commands[cmd]
  if (!run) return only('This')() as never
  const answer = await run(args)
  return answer === undefined ? (answer as T) : structuredClone(answer) as T
}

export const openTab = () => void open(HOME, '_blank', 'noopener')
export function connect() {
  setTimeout(() => emit('open', null))
  setInterval(tick, 250)
  const sign = document.createElement('aside')
  sign.className = 'demo-sign'
  sign.innerHTML = `<b title="Everything here is made up, and nothing you type leaves this page">Simulated agents</b><a href="${HOME}" target="_blank" rel="noopener">Get the app</a>`
  document.body.append(sign)
  // A page around this one may set its own theme here. It goes back to yours.
  const root = document.documentElement
  new MutationObserver(() => {
    const { theme } = JSON.parse(localStorage.getItem('looks') ?? '{}')
    if (theme && root.dataset.theme !== theme) root.dataset.theme = theme
  }).observe(root, { attributeFilter: ['data-theme'] })
}
export async function attach(id: number, sink: (data: Uint8Array, done: () => void) => void) {
  sink(new TextEncoder().encode(printed.get(id) ?? ''), () => {})
  sinks.set(id, sink)
}
export const detach = (id: number) => void sinks.delete(id)
export const resize = () => {}

/** A key pressed in a terminal, or the answer to a question. */
export function type(id: number, text: string) {
  const t = threads.get(id)
  if (!t || t.status !== 'live') return
  if (t.mood === 'asking') {
    const yes = text.startsWith('1')
    if (!yes && !text.startsWith('\x1b')) return
    if (yes) work.get(id)!.items.push(...tool(t.wants?.tool ?? 'Bash', t.wants?.detail ?? ''))
    begin(t, t.task, yes ? 'It builds from nothing, and the dry run is clean. The script is ready.' : 'All right, I left the old build alone.')
    return
  }
  if (t.agent === 'shell') print(t, text === '\r' ? '\r\nThis shell is simulated, so nothing was run.\r\n$ ' : text === '\x7f' ? '\b \b' : text)
}

import { computed, effect, signal } from '@preact/signals'
import { dropDraft } from './drafts'
import { call, connect, on } from './heddle'
import * as sound from './sound'
import type { Remark } from './strings'

export interface Choice { id: string; name: string; values: [string, string][]; free: boolean }
export interface Agent { id: string; name: string; found: boolean; task: boolean; resume: boolean; choices: Choice[]; accounts: boolean }
export interface Project { path: string; name: string; branch: string }
export interface Knot { n: number; at: number; label: string; files: number }
export type Picked = Record<string, string>
export interface Thread {
  id: number; project: string; title: string; task: string; agent: string
  branch: string | null; dir: string; base: string; created: number
  status: 'live' | 'ended' | 'merged'; finished: number | null; code: number | null
  spans: [number, number][]; knots: Knot[]
  pty: number | null; mood: 'working' | 'quiet' | 'asking'
  options: Picked; account: string | null; queue: { id: number; text: string; after: number }[]
  /** The set-up command now running, whether the agent has yet to start, and whether a latest turn is known. */
  /** Out of sight until then (0: until it needs you), put away as done, and the thread this is a side chat of. */
  snoozed: number | null; settled: number | null; side: number | null; pull: Pull | null
  preparing: string | null; fresh: boolean; turn: string | null
  info: { model?: string; effort?: string; tokens?: number; window?: number; cost?: number } | null
  limited: number | null; conductor: boolean; past: string[]
  wants: { tool: string; detail: string } | null
}
export interface Pull {
  number: number; url: string; title: string; state: 'open' | 'merged' | 'closed'; draft: boolean
  checks: 'passing' | 'failing' | 'running' | 'none'; failing: string[]; conflicts: boolean; reviews: [string, string][]
  watched: boolean; error: string | null
}
export interface Ask { id: number; from: number; at: number; what: { do: 'start' | 'say'; agent?: string; model?: string; to?: number; text: string } }
export interface Limit { at: number; windows: Record<string, { used: number; resets: number }> }
export interface Member { agent: string; count?: number; options?: Picked; role?: string }
export interface Crew { name: string; members: Member[] }
export interface Prefs {
  theme: 'mercury' | 'indigo' | 'ink' | 'moss' | 'paper'; tint: 'thread' | number; motion: 'full' | 'calm'; density: 'roomy' | 'compact'; corners: 'soft' | 'square'
  fontSize: number; notify: boolean; sound: boolean; speakAsks: boolean; keepAwake: boolean; guardWarn: number; guardStop: number; conductorTrusted: boolean; autoContinue: boolean; updates: boolean
  /** What to run in new worktrees, and what tells a good answer from a bad one, by project. */
  setup: Record<string, string>; checks: Record<string, string>
  /** Let the loom be heard while agents work. */
  hear: boolean
  /** Changed shortcuts by action, when the wallpaper was set, and how much of it shows. */
  keys: Record<string, string>; wallpaper: number; veil: number
  voiceModel: string; crews: Crew[]; snippets: { name: string; text: string }[]; tasks: Record<string, { text: string; done: boolean }[]>
}
export type View = 'home' | 'threads' | 'board' | 'loom' | 'compare' | 'usage' | 'settings'

const defaults: Prefs = {
  theme: 'mercury', tint: 'thread', motion: 'full', density: 'roomy', corners: 'soft', fontSize: 13, notify: true, sound: false, speakAsks: false, keepAwake: false,
  guardWarn: 80, guardStop: 0, conductorTrusted: false, autoContinue: false, updates: true, setup: {}, checks: {}, hear: false, keys: {}, wallpaper: 0, veil: 30, voiceModel: '', crews: [], snippets: [], tasks: {},
}
const stored = (key: string, fallback: string) => localStorage.getItem(key) ?? fallback
const early = (): Partial<Prefs> => {
  try {
    return JSON.parse(stored('looks', '{}'))
  } catch {
    return {}
  }
}

/** The one thread this window is for, if it was opened for one. */
export const solo = Number(new URLSearchParams(location.search).get('thread')) || null
export const ready = signal(false)
export const online = signal(false)
export const agents = signal<Agent[]>([])
export const projects = signal<Project[]>([])
const newHere = localStorage.getItem('project') === null
export const projectPath = signal<string | null>(stored('project', '') || null)
export const allThreads = signal<Thread[]>([])
export const accounts = signal<[agent: string, name: string][]>([])
export const limits = signal<Record<string, Limit>>({})
export const asks = signal<Ask[]>([])
export const prefs = signal<Prefs>({ ...defaults, ...early() })
export const view = signal<View>('home')
/** Threads on the stage, first is the focused one. */
export const onStage = signal<number[]>([])
export const focused = signal<number | null>(null)
export const composing = signal<{ task?: string } | null>(null)
export const opening = signal(false)
export const palette = signal(false)
/** Shortcuts are off while a new one is being chosen. */
export const choosingKeys = signal(false)
export const wallpaper = signal('')
/** This version, and a newer one that is out. */
export const update = signal<{ version: string; latest: string | null; url: string | null }>({ version: '', latest: null, url: null })
export const askUpdate = () => call<typeof update.value>('update').then(u => (update.value = u)).catch(() => {})
export const keysHelp = signal(false)
export const zen = signal(false)
export const sidebar = signal(stored('sidebar', 'yes') === 'yes')
// In a small window the tools lie over the threads, so there they wait to be asked for.
const small = matchMedia('(max-width: 860px)')
export const panel = signal(stored('panel', 'yes') === 'yes' && !small.matches && !solo)
small.addEventListener('change', () => { if (small.matches) panel.value = false })
export const tool = signal(stored('tool', 'changes'))
export const version = signal<number | null>(null)
/** Show only what the latest turn changed. */
export const latest = signal(false)
/** Comments on a thread's changes that have not been sent yet. */
export const remarks = signal<Record<number, Remark[]>>({})
/** The thread whose name is being changed, and the one whose conversation is searched. */
export const renaming = signal<number | null>(null)
/** The thread to choose a snooze for, and words on their way into a thread's message box. */
export const snoozing = signal<number | null>(null)
export const handed = signal<{ id: number; text: string } | null>(null)
export const seeking = signal<number | null>(null)
/** One of the threads whose answers are being compared. */
export const comparing = signal<number | null>(null)
/** Set for a moment after a merge. */
export const woven = signal<{ dye: number } | null>(null)
export const notice = signal<{ text: string; bad: boolean } | null>(null)
export const asking = signal<{ title: string; body: string; yes: string; run: () => Promise<unknown> } | null>(null)
/** Recent output of each live thread, newest last. */
export const pulses = signal<Record<number, number[]>>({})
export const machine = signal<{ battery: { level: number | null; charging: boolean } | null; free: number | null }>({ battery: null, free: null })

export const project = computed(() => projects.value.find(p => p.path === projectPath.value) ?? null)
export const threads = computed(() => allThreads.value.filter(t => t.project === projectPath.value))
const byId = computed(() => new Map(allThreads.value.map(t => [t.id, t])))
/** The thread a side chat belongs to, or the thread itself. */
export const mainOf = (t: Thread) => (t.side !== null && byId.value.get(t.side)) || t
/** Snoozed or settled threads are kept out of the way, and their side chats with them. */
export const resting = (t: Thread) => mainOf(t).settled !== null ? 'settled' : mainOf(t).snoozed !== null ? 'snoozed' : null
/** Each thread followed by its side chats. */
export const nested = (list: Thread[]) => list.filter(t => mainOf(t) === t).flatMap(t => [t, ...list.filter(x => x !== t && mainOf(x) === t)])
/** The threads of this project in the order of the sidebar. */
export const lined = computed(() => nested(threads.value.filter(t => !resting(t))))
export const current = computed(() => allThreads.value.find(t => t.id === focused.value) ?? null)
export const needy = computed(() => allThreads.value.filter(t => t.status === 'live' && t.mood === 'asking'))
/** Folder the side tools look at. */
export const place = computed(() => (view.value === 'threads' && current.value ? current.value.dir : projectPath.value))
/** The Linux window paints without a GPU, so there it gets less to paint. */
export const frugal = /Linux/.test(navigator.userAgent) && !/Chrome|Firefox/.test(navigator.userAgent)
if (frugal) document.documentElement.dataset.frugal = 'yes'
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
/** Still also on battery: animation is what costs power here. */
export const calm = computed(() => prefs.value.motion === 'calm' || reduced.matches || machine.value.battery?.charging === false)

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  prefs.value = { ...prefs.value, [key]: value }
  void attempt(call('set', { key, value }))
}

effect(() => { const path = projectPath.value; if (!solo) localStorage.setItem('project', path ?? '') })
effect(() => localStorage.setItem('sidebar', sidebar.value ? 'yes' : 'no'))
effect(() => { const open = panel.value; if (!small.matches && !solo) localStorage.setItem('panel', open ? 'yes' : 'no') })
effect(() => localStorage.setItem('tool', tool.value))
effect(() => {
  const { theme, tint, motion, density, corners, fontSize } = prefs.value
  const root = document.documentElement
  Object.assign(root.dataset, { theme, density, corners, motion: calm.value ? 'calm' : 'full' })
  // Kept here too, so the next start paints in the right colours at once.
  localStorage.setItem('looks', JSON.stringify({ theme, tint, motion, density, corners, fontSize }))
  const lit = tint === 'thread' ? (view.value === 'threads' && current.value ? dye(current.value.id) : 0) : tint
  root.style.setProperty('--tint', `var(--dye-${lit})`)
})

effect(() => {
  if (!prefs.value.wallpaper || !online.value) return void (wallpaper.value = '')
  void call<string>('wallpaper').then(url => (wallpaper.value = url)).catch(() => {})
})
effect(() => { document.title = (solo && allThreads.value.find(t => t.id === solo)?.title) || 'Anonymously' })

/** Colour slot and pitch, stable for the life of a thread. */
export const dye = (id: number) => (id - 1) % 6

export function describe(t: Thread): string {
  if (t.status === 'merged') return 'Merged'
  // 129 and up means it was closed from outside, such as by quitting the core.
  if (t.status === 'ended') return t.code && t.code > 128 ? 'Stopped' : t.code ? `Stopped with code ${t.code}` : 'Ended'
  if (t.preparing) return t.mood === 'asking' ? 'Needs you' : 'Setting up'
  return { working: 'Working', quiet: 'Ready', asking: 'Needs you' }[t.mood]
}
export const moodOf = (t: Thread) => (t.status === 'live' ? t.mood : t.status)
export const agentName = (id: string) => agents.value.find(a => a.id === id)?.name ?? id
export const limitOf = (agent: string, account: string | null) => limits.value[`${agent}/${account ?? ''}`]

let noticeTimer = 0
export function tell(text: string, bad = false) {
  clearTimeout(noticeTimer)
  notice.value = { text, bad }
  noticeTimer = window.setTimeout(() => (notice.value = null), bad ? 9000 : 3500)
}

/** Run something and show what went wrong, if anything did. */
export async function attempt<T>(work: Promise<T>, done?: string): Promise<T | undefined> {
  try {
    const result = await work
    if (done) tell(done)
    return result
  } catch (e) {
    tell((e as Error).message, true)
  }
}

export function show(id: number, beside = false) {
  const t = allThreads.value.find(x => x.id === id)
  if (!t) return
  if (solo) return
  const here = view.value === 'threads' ? onStage.value : beside ? onStage.value : []
  view.value = 'threads'
  projectPath.value = t.project
  if (beside && here.includes(id) && here.length > 1) {
    onStage.value = here.filter(x => x !== id)
    if (focused.value === id) focused.value = onStage.value[0]
    return
  }
  if (!here.includes(id)) onStage.value = beside ? [...here, id].slice(-4) : [id]
  // Two threads need the room the tools take in a medium window.
  if (beside && onStage.value.length > 1 && innerWidth < 1200) panel.value = false
  if (focused.value !== id) version.value = null
  focused.value = id
}

export function openProject(p: Project) {
  projects.value = [p, ...projects.value.filter(x => x.path !== p.path)]
  projectPath.value = p.path
  opening.value = false
  view.value = 'home'
}

/** A string going slack, one pitch per thread, so you can hear who needs you. */
export const chime = (id: number) => sound.pluck(dye(id), 1, true)
/** Let one thread's string be heard, if the loom may be. */
export const ring = (id: number, force: number) => { if (prefs.value.hear && !solo) sound.pluck(dye(id), force) }
const humming = computed(() => {
  const on = new Set(prefs.value.hear && !solo ? allThreads.value.filter(t => t.status === 'live' && t.mood === 'working').map(t => dye(t.id)) : [])
  return [0, 1, 2, 3, 4, 5].map(slot => (on.has(slot) ? 1 : 0)).join('')
})
effect(() => [...humming.value].forEach((on, slot) => sound.hum(slot, +on)))

const warned = new Set<string>()
function warnLimits() {
  for (const [who, l] of Object.entries(limits.value)) {
    for (const [name, w] of Object.entries(l.windows)) {
      const key = `${who} ${name} ${w.resets}`
      if (w.used < prefs.value.guardWarn || w.resets * 1000 < Date.now() || warned.has(key)) continue
      warned.add(key)
      const [agent, account] = who.split('/')
      tell(`${agentName(agent)}${account ? ` (${account})` : ''} has used ${Math.round(w.used)}% of its ${limitNames[name] ?? name} limit`, true)
    }
  }
}
export const limitNames: Record<string, string> = { five_hour: '5-hour', seven_day: 'weekly', spend_limit: 'spending' }

interface State {
  agents: Agent[]; projects: Project[]; threads: Thread[]; problem: string | null
  accounts: [string, string][]; limits: Record<string, Limit>; settings: Partial<Prefs>; asks: Ask[]
}

export function start() {
  on('open', async () => {
    const state = await attempt(call<State>('state'))
    if (!state) return
    agents.value = state.agents
    projects.value = state.projects
    allThreads.value = state.threads
    accounts.value = state.accounts
    limits.value = state.limits
    asks.value = state.asks
    prefs.value = { ...defaults, ...state.settings }
    online.value = true
    if (newHere && !ready.value) projectPath.value = projects.value[0]?.path ?? null
    if (!project.value) projectPath.value = projects.value[0]?.path ?? null
    if (!current.value) onStage.value = []
    const own = solo && allThreads.value.find(t => t.id === solo)
    if (own) {
      projectPath.value = own.project
      onStage.value = [own.id]
      focused.value = own.id
      view.value = 'threads'
    }
    ready.value = true
    if (state.problem) tell(state.problem, true)
    void look()
    if (!solo) void askUpdate()
    looking()
  })
  const look = () => call<typeof machine.value>('machine').then(m => (machine.value = m)).catch(() => {})
  setInterval(() => online.value && !document.hidden && look(), 60_000)
  setInterval(() => online.value && !solo && askUpdate(), 3_600_000)
  // The core shows a notification only while nobody is looking at a window.
  const looking = () => online.value && void call('looking', { keep: document.hasFocus() }).catch(() => {})
  setInterval(() => document.hasFocus() && looking(), 15_000)
  addEventListener('blur', looking)
  addEventListener('focus', () => {
    looking()
    // Branches may have been switched in a terminal meanwhile.
    if (online.value) void call<Project[]>('projects').then(list => (projects.value = list)).catch(() => {})
  })
  on('closed', () => (online.value = false))
  on('setting', ({ key, value }) => {
    if (JSON.stringify(prefs.value[key as keyof Prefs]) !== JSON.stringify(value)) prefs.value = { ...prefs.value, [key]: value }
  })
  on('limits', l => {
    limits.value = l
    warnLimits()
  })
  on('asks', (list: Ask[]) => {
    if (list.length > asks.value.length && prefs.value.sound && !solo) chime(list.at(-1)!.from)
    asks.value = list
  })
  on('pulse', (bytes: Record<string, number>) => {
    const next: Record<number, number[]> = {}
    for (const t of allThreads.value) {
      if (t.status === 'live') next[t.id] = [...(pulses.value[t.id] ?? Array(20).fill(0)), Math.log10((bytes[t.id] ?? 0) + 1)].slice(-20)
    }
    pulses.value = next
    // Output becomes music: the more an agent prints, the likelier its string is plucked.
    if (prefs.value.hear && !solo) for (const [id, n] of Object.entries(bytes)) if (Math.random() < 0.14 * Math.log10(n + 1)) sound.pluck(dye(+id), 0.1 + Math.random() * 0.16, false, Math.random() < 0.35 ? 1 : 0)
  })
  on('thread', (t: Thread) => {
    const before = allThreads.value.find(x => x.id === t.id)
    allThreads.value = before ? allThreads.value.map(x => (x.id === t.id ? t : x)) : [...allThreads.value, t]
    if (t.status === 'merged' && before && before.status !== 'merged' && !solo) {
      woven.value = { dye: dye(t.id) }
      if (prefs.value.hear) sound.resolve(dye(t.id))
    }
    if (t.status === 'live' && t.mood === 'asking' && before?.mood !== 'asking' && !solo) {
      if (prefs.value.sound || prefs.value.hear) chime(t.id)
      if (prefs.value.speakAsks) void call('speak', { text: `${t.title} needs you` }).catch(() => {})
    }
  })
  on('removed', (id: number) => {
    dropDraft(`${id}`)
    allThreads.value = allThreads.value.filter(t => t.id !== id)
    onStage.value = onStage.value.filter(x => x !== id)
    if (focused.value === id) focused.value = onStage.value[0] ?? null
    if (view.value === 'threads' && focused.value === null && !solo) view.value = 'home'
  })
  connect()
}

/** Geometry and motion of the loom. Pure, so it can be tested without a canvas. */

export type Span = [start: number, end: number]

/**
 * Maps time to distance along the loom. Stretches where nothing happened
 * anywhere are cut to `maxGap`, so a lunch break takes no more room than a pause.
 */
export function makeClock(moments: number[], now: number, minTotal = 25_000, maxGap = 40_000) {
  const times = [...new Set([...moments.filter(t => t <= now), now])].sort((a, b) => a - b)
  const at = [0]
  for (let i = 1; i < times.length; i++) at.push(at[i - 1] + Math.min(times[i] - times[i - 1], maxGap))
  const total = Math.max(at[at.length - 1], minTotal)
  /** Position of `t` from 0 to 1. */
  return (t: number): number => {
    if (t <= times[0]) return 0
    if (t >= now) return at[at.length - 1] / total
    let lo = 0
    let hi = times.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (times[mid] <= t) lo = mid
      else hi = mid
    }
    const share = (t - times[lo]) / (times[hi] - times[lo])
    return (at[lo] + share * (at[hi] - at[lo])) / total
  }
}

/** A string that rings when plucked and settles by itself. */
export class Sway {
  energy = 0
  sag = 0
  private sagSpeed = 0
  private phase = 0

  pluck(force: number) {
    this.energy = Math.min(1, this.energy + force)
  }

  /** Advance by `dt` seconds. Returns true while there is something to animate. */
  step(dt: number, slack: boolean): boolean {
    this.phase += dt * 34
    this.energy *= Math.exp(-dt * 2.2)
    if (this.energy < 0.012) this.energy = 0
    const target = slack ? 1 : 0
    this.sagSpeed += ((target - this.sag) * 130 - this.sagSpeed * 11) * dt
    this.sag += this.sagSpeed * dt
    if (Math.abs(target - this.sag) < 0.004 && Math.abs(this.sagSpeed) < 0.02) {
      this.sag = target
      this.sagSpeed = 0
    }
    return this.energy > 0 || this.sag !== target
  }

  settle(slack: boolean) {
    this.energy = this.sagSpeed = 0
    this.sag = slack ? 1 : 0
  }

  /** Vertical offset at `u` (0 to 1) of the free stretch, in pixels. */
  offset(u: number, reach = 11): number {
    if (u <= 0 || u >= 1) return 0
    const ends = Math.sin(Math.PI * u)
    const wave = Math.sin(Math.PI * 3 * u) * Math.cos(this.phase) + 0.5 * Math.sin(Math.PI * 5 * u) * Math.cos(this.phase * 1.63)
    return this.energy * reach * wave * (0.4 + 0.6 * ends) + this.sag * 11 * 4 * u * (1 - u)
  }
}

export interface DiffLine {
  kind: 'add' | 'del' | 'same' | 'hunk' | 'note'
  text: string
  old?: number
  new?: number
}

export function parseDiff(text: string): DiffLine[] {
  const out: DiffLine[] = []
  let a = 0
  let b = 0
  let inside = false
  for (const line of text.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/.exec(line)
    if (hunk) {
      a = +hunk[1]
      b = +hunk[2]
      inside = true
      out.push({ kind: 'hunk', text: hunk[3].trim(), new: b })
    } else if (!inside) {
      if (line.startsWith('Binary files')) out.push({ kind: 'note', text: 'Binary file changed' })
    } else if (line[0] === '+') out.push({ kind: 'add', text: line.slice(1), new: b++ })
    else if (line[0] === '-') out.push({ kind: 'del', text: line.slice(1), old: a++ })
    else if (line[0] === ' ') out.push({ kind: 'same', text: line.slice(1), old: a++, new: b++ })
    else if (line[0] === '\\') out.push({ kind: 'note', text: 'No newline at end of file' })
  }
  return out
}

export interface Item {
  kind: 'you' | 'said' | 'thought' | 'tool' | 'result' | 'note'
  text?: string; at?: string; id?: string; name?: string; detail?: string; ok?: boolean; edit?: [string, string]
}
export type Part = { kind: 'say'; item: Item } | { kind: 'work'; items: Item[] }
export interface Turn { you?: Item; parts: Part[] }

/** Groups a transcript into turns: what you said, then alternating work and words. */
export function turns(items: Item[]): Turn[] {
  const out: Turn[] = []
  for (const item of items) {
    if (item.kind === 'you') {
      out.push({ you: item, parts: [] })
      continue
    }
    if (!out.length) out.push({ parts: [] })
    const parts = out[out.length - 1].parts
    const last = parts.at(-1)
    if (item.kind === 'said' || item.kind === 'note') parts.push({ kind: 'say', item })
    else if (last?.kind === 'work') last.items.push(item)
    else {
      // A result can arrive after words that followed its call.
      const home = item.kind === 'result' ? parts.findLast(p => p.kind === 'work') : undefined
      if (home?.kind === 'work') home.items.push(item)
      else parts.push({ kind: 'work', items: [item] })
    }
  }
  return out
}

/** Replaces hunk headers with how many unchanged lines were left out. */
export function gaps(lines: DiffLine[]): (DiffLine | { kind: 'gap'; count: number })[] {
  const out: (DiffLine | { kind: 'gap'; count: number })[] = []
  let next = 1
  for (const l of lines) {
    if (l.kind === 'hunk') {
      if (l.new! > next) out.push({ kind: 'gap', count: l.new! - next })
      next = l.new!
      continue
    }
    if (l.new !== undefined) next = l.new + 1
    out.push(l)
  }
  return out
}

/** A message with the paths of its files, and the same taken apart again. */
const ATTACHED = '\n\nAttached files:\n'
export const withFiles = (text: string, paths: string[]) =>
  paths.length ? `${text.trim() || `Look at the attached ${paths.length === 1 ? 'file' : 'files'}.`}${ATTACHED}${paths.join('\n')}` : text
export function splitFiles(message: string): [text: string, paths: string[]] {
  const at = message.lastIndexOf(ATTACHED)
  return at < 0 ? [message, []] : [message.slice(0, at), message.slice(at + ATTACHED.length).split('\n').filter(Boolean)]
}
export const fileName = (path: string) => path.split(/[\\/]/).at(-1)!.replace(/^[0-9a-f]{8}-/, '')

export interface Remark { path: string; line: number; gone: boolean; code: string; text: string }
/** Your comments on a diff as one message for the agent. */
export const review = (list: Remark[]) =>
  `${list.length === 1 ? 'A comment' : 'Comments'} on your changes:\n\n${list.map(r => `${r.path}, ${r.gone ? 'removed line' : 'line'} ${r.line}${r.code.trim() ? ` (${r.code.trim().slice(0, 120)})` : ''}:\n${r.text.trim()}`).join('\n\n')}`

/** Windows files end lines with CR LF, which a text box does not keep. */
export const unixLines = (text: string) => text.replace(/\r\n/g, '\n')
export const likeBefore = (text: string, before: string) => (/\r\n/.test(before) && !/[^\r]\n/.test(before) ? text.replace(/\n/g, '\r\n') : text)

/** Enough Markdown for what agents write. */
export type Block =
  | { kind: 'p' | 'quote'; text: string }
  | { kind: 'h'; level: number; text: string }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'list'; ordered: boolean; start?: number; items: { text: string; depth: number }[] }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'hr' }

export function parse(source: string): Block[] {
  const out: Block[] = []
  const lines = source.replace(/\r/g, '').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fence = /^\s*(```+|~~~+)\s*([\w+-]*)/.exec(line)
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)/.exec(line)
    const last = out.at(-1)
    if (fence) {
      const body: string[] = []
      while (++i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i])
      out.push({ kind: 'code', lang: fence[2], text: body.join('\n') })
    } else if (/^#{1,6}\s/.test(line)) {
      const level = line.indexOf(' ')
      out.push({ kind: 'h', level, text: line.slice(level + 1) })
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) out.push({ kind: 'hr' })
    else if (/^\s*\|.*\|\s*$/.test(line)) {
      const row = line.trim().slice(1, -1).split(/(?<!\\)\|/).map(c => c.trim())
      const prior = i > 0 && last?.kind === 'table' && /\|\s*$/.test(lines[i - 1]) ? last : null
      if (row.every(c => /^:?-+:?$/.test(c))) continue
      if (prior) prior.rows.push(row)
      else out.push({ kind: 'table', rows: [row] })
    } else if (item) {
      const entry = { text: item[3], depth: Math.min(3, Math.floor(item[1].length / 2)) }
      if (last?.kind === 'list' && (entry.depth > 0 || last.ordered === /\d/.test(item[2]))) last.items.push(entry)
      else out.push({ kind: 'list', ordered: /\d/.test(item[2]), ...(/\d/.test(item[2]) && { start: parseInt(item[2]) }), items: [entry] })
    } else if (line.startsWith('>')) {
      const text = line.replace(/^>\s?/, '')
      if (last?.kind === 'quote' && lines[i - 1].startsWith('>')) last.text += `\n${text}`
      else out.push({ kind: 'quote', text })
    } else if (line.trim()) {
      const joined = i > 0 && lines[i - 1].trim()
      if (joined && last?.kind === 'p') last.text += `\n${line}`
      else if (joined && last?.kind === 'list' && /^\s/.test(line)) last.items.at(-1)!.text += ` ${line.trim()}`
      else out.push({ kind: 'p', text: line })
    }
  }
  return out
}

/** What happened to a message for several agents. */
export function told(sent: number, later: number) {
  const agents = (n: number) => `${n} ${n === 1 ? 'agent' : 'agents'}`
  if (!later) return `Sent to ${agents(sent)}`
  const wait = later === 1 ? 'gets it once it is free' : 'get it once they are free'
  return sent ? `Sent to ${agents(sent)}. ${later} more ${wait}` : `${agents(later)} ${wait}`
}

/** The same line in a diff that was loaded again. */
export const sameLine = (a: DiffLine, b: DiffLine) =>
  a.kind === b.kind && a.text === b.text && (a.kind === 'del' ? a.old === b.old : a.new === b.new)

/** Good moments to bring a thread back. 0 means only when it needs you. */
export function snoozes(now: Date, limited?: number | null): [name: string, at: number][] {
  const at = (days: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).getTime()
  const monday = (8 - now.getDay()) % 7 || 7
  return [
    ...(limited && limited > now.getTime() ? [['When the limit resets', limited + 60_000] as [string, number]] : []),
    ['In an hour', now.getTime() + 3_600_000],
    ...(now.getHours() < 17 ? [['This evening', at(0, 18)] as [string, number]] : []),
    ['Tomorrow morning', at(1, 9)],
    ...(monday > 1 ? [['Next Monday', at(monday, 9)] as [string, number]] : []),
    ['Until it needs me', 0],
  ]
}

/** How a pull request stands, in a few words. */
export function pullState(p: { state: string; draft: boolean; checks: string; failing: string[]; conflicts: boolean; reviews: unknown[] }) {
  if (p.state !== 'open') return p.state === 'merged' ? 'Merged' : 'Closed'
  const checks = { passing: 'Checks pass', running: 'Checks are running', failing: p.failing.length === 1 ? `${p.failing[0]} failed` : `${p.failing.length} checks failed` }[p.checks]
  return [checks, p.conflicts && 'Conflicts', p.reviews.length > 0 && 'Changes requested', p.draft && 'Draft'].filter(Boolean).join(', ') || 'Open'
}

/** The question in a message meant for a side chat, or null if it is not one. */
export function aside(text: string): string | null {
  const found = /^\/(?:side|btw)(?:\s+([\s\S]*))?$/.exec(text.trim())
  return found ? (found[1] ?? '').trim() : null
}

/** A side chat's transcript starts with the whole main conversation. Only what came after the question is its own. */
export function ownItems(items: Item[], question: string): Item[] {
  const asked = question.trim()
  const from = items.findLastIndex(i => i.kind === 'you' && (i.text ?? '').trim().endsWith(asked))
  return from < 0 ? items : [{ ...items[from], text: asked }, ...items.slice(from + 1)]
}

interface Asked { id: number; project: string; task: string; base: string; branch: string | null; side: number | null; conductor: boolean }
/** Threads that were given the same task from the same starting point, so their answers can be compared. */
export function rivals<T extends Asked>(all: T[], one: T): T[] {
  const fits = (t: T) => t.branch !== null && t.side === null && !t.conductor && t.task.trim() !== ''
  if (!fits(one)) return []
  const same = all.filter(t => fits(t) && t.project === one.project && t.base === one.base && t.task.trim() === one.task.trim())
  return same.length > 1 ? same : []
}

export interface Answer { id: number; /** Null while it has not been checked. */ passed: boolean | null; files: number; lines: number }
/** The answer to look at first, and why. Nothing is suggested before a check has told them apart. */
export function favourite(list: Answer[]): { id: number; why: string } | null {
  const real = list.filter(a => a.files > 0)
  if (real.some(a => a.passed === null)) return null
  const good = real.filter(a => a.passed).sort((a, b) => a.lines - b.lines)
  if (!good.length) return null
  return { id: good[0].id, why: good.length === 1 ? 'The only one that passes' : 'Passes with the smallest change' }
}

/** How long an agent has really been at work. */
export const worked = (spans: Span[]) => spans.reduce((sum, [a, b]) => sum + Math.max(0, b - a), 0)
export function lasted(ms: number): string {
  const s = Math.round(ms / 1000)
  return !s ? '<1s' : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

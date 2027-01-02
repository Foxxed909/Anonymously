import { signal } from '@preact/signals'
import { Fragment } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { choose } from './actions'
import { Empty, State } from './bits'
import { call } from './heddle'
import type { Script } from './Home'
import { Icon, Mark } from './icons'
import { Diff, type Report } from './Side'
import { agentName, allThreads, attempt, comparing, dye, prefs, setPref, show, type Thread, view } from './state'
import { favourite, lasted, rivals, worked } from './strings'

interface Check { passed: boolean; code: number | null; late: boolean; ms: number; tail: string }
/** How each thread's check went, and the files it was run on: it says nothing about later ones. */
const checks = signal<Record<number, 'running' | (Check & { tree: string })>>({})
const mark = (id: number, what: (typeof checks.value)[number] | null) => {
  const { [id]: _, ...rest } = checks.value
  checks.value = what ? { ...rest, [id]: what } : rest
}

/** The groups of threads that answer the same task, newest first. */
export const races = () => {
  const seen = new Set<number>()
  return allThreads.value.toReversed().flatMap(t => {
    if (seen.has(t.id)) return []
    const list = rivals(allThreads.value, t)
    list.forEach(x => seen.add(x.id))
    return list.length && list.some(x => x.status !== 'merged' && x.settled === null) ? [list] : []
  })
}
export function compare(t: Thread) {
  comparing.value = t.id
  view.value = 'compare'
}

const busy = (t: Thread) => t.status === 'live' && (t.mood !== 'quiet' || t.preparing !== null)
const sum = (r: Report | null, key: 'added' | 'removed') => (r?.files ?? []).reduce((n, f) => n + (f[key] ?? 0), 0)

/** One verdict, in words as well as in colour. */
function Verdict({ t, tree }: { t: Thread; tree?: string }) {
  const c = checks.value[t.id]
  const [open, setOpen] = useState(false)
  if (!c) return <small>Not checked</small>
  if (c === 'running') return <span class="verdict" data-how="running"><i />Checking…</span>
  const old = tree !== undefined && c.tree !== tree
  return (
    <>
      <button class="verdict" data-how={old ? 'old' : c.passed ? 'yes' : 'no'} aria-expanded={open} title="What it printed" onClick={() => setOpen(!open)}>
        <Icon name={c.passed ? 'check' : 'x'} size={13} />{c.passed ? 'Passes' : c.late ? 'Took too long' : 'Fails'}<small>{old ? 'before its latest changes' : lasted(c.ms)}</small>
      </button>
      {open && <pre tabIndex={0} aria-label="What the check printed">{c.tail || 'It printed nothing.'}</pre>}
    </>
  )
}

/** Several answers to one task next to each other, so that the best one can be merged. */
export function Compare() {
  const one = allThreads.value.find(t => t.id === comparing.value)
  const list = one ? rivals(allThreads.value, one) : []
  const [reports, setReports] = useState<Record<number, Report | string>>({})
  const [open, setOpen] = useState<string | null>(null)
  const [suggested, setSuggested] = useState('')
  const [typed, setTyped] = useState<string | null>(null)
  const dir = one?.project ?? ''
  const command = typed ?? prefs.value.checks[dir] ?? suggested
  const running = list.some(t => checks.value[t.id] === 'running')

  const look = (id: number) => call<Report>('thread.changes', { id, knot: null, turn: false })
    .then(r => { setReports(all => ({ ...all, [id]: r })); return r })
    .catch(e => { setReports(all => ({ ...all, [id]: e.message })); return null })
  // Looks again whenever one of them pauses or is merged.
  useEffect(() => void list.forEach(t => look(t.id)), [list.map(t => `${t.id} ${t.mood} ${t.status} ${t.knots.length}`).join()])
  useEffect(() => {
    if (dir) call<Script[]>('scripts', { dir }).then(all => setSuggested(all.find(s => /^(py)?test/.test(s.name))?.run ?? '')).catch(() => {})
  }, [dir])

  if (!one || !list.length) return <div class="page"><Empty icon="compare" title="Nothing to compare">Put several agents on one task, and their answers meet here.<button onClick={() => (view.value = 'board')}>Go to Agents</button></Empty></div>

  const good = (id: number) => (typeof reports[id] === 'object' ? (reports[id] as Report) : null)
  const check = async () => {
    setPref('checks', { ...prefs.value.checks, [dir]: command.trim() })
    setTyped(null)
    // One after another, so that they do not fight over ports and processors.
    const waiting = list.filter(t => !busy(t))
    for (const t of waiting) {
      mark(t.id, 'running')
      const done = await attempt(call<Check>('thread.check', { id: t.id, text: command }))
      // What the check itself wrote is not a later change.
      const now = await look(t.id)
      mark(t.id, done && now ? { ...done, tree: now.tree } : null)
    }
  }
  const best = favourite(list.map(t => {
    const [c, r] = [checks.value[t.id], good(t.id)]
    return { id: t.id, passed: c && c !== 'running' && c.tree === r?.tree ? c.passed : null, files: r?.files.length ?? 0, lines: sum(r, 'added') + sum(r, 'removed') }
  }))
  const paths = [...new Set(list.flatMap(t => good(t.id)?.files.map(f => f.path) ?? []))].sort()
  const into = list.map(t => good(t.id)?.into).find(Boolean)
  const won = list.find(t => t.status === 'merged')
  const waits = list.filter(busy).length
  // The same agent can answer more than once.
  const name = (t: Thread) => {
    const same = list.filter(x => x.agent === t.agent)
    return same.length > 1 ? `${agentName(t.agent)} ${same.indexOf(t) + 1}` : agentName(t.agent)
  }
  const cell = (t: Thread) => ({ 'data-best': best?.id === t.id || undefined, 'data-won': won?.id === t.id || undefined, style: { '--tint': `var(--dye-${dye(t.id)})` } })
  return (
    <div class="page compare">
      <header>
        <div class="words"><h1>{list.length} answers to one task</h1><p class="hint">{one.task.trim().slice(0, 300)}</p></div>
        <form class="row" onSubmit={e => { e.preventDefault(); void check() }}>
          <input aria-label="Command to check each answer with" placeholder="Command that tells right from wrong, such as npm test" spellcheck={false} value={command} onInput={e => setTyped(e.currentTarget.value)} />
          <button class="primary" disabled={!command.trim() || running || waits === list.length} title={waits ? 'Agents that are still busy are left out' : 'Runs in the worktree of each, one after another'}><Icon name="play" size={13} />{running ? 'Checking…' : 'Check them all'}</button>
        </form>
      </header>
      <div class="table">
        <table>
          <thead>
            <tr>
              <td />
              {list.map(t => (
                <th key={t.id} scope="col" {...cell(t)}>
                  <button class="title" title="Open this thread" onClick={() => show(t.id)}><Mark agent={t.agent} size={30} mood={t.status === 'live' ? t.mood : t.status} /><span><b>{name(t)}</b><small>{[t.info?.model ?? t.options.model, t.options.effort].filter(Boolean).join(', ') || 'Its usual model'}</small></span></button>
                  {won?.id === t.id ? <span class="crown"><Icon name="merge" size={12} />Merged</span> : best?.id === t.id && !won && <span class="crown"><Icon name="trophy" size={12} />{best.why}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr><th scope="row">Now</th>{list.map(t => <td key={t.id} {...cell(t)}><State t={t} /></td>)}</tr>
            <tr><th scope="row">Check</th>{list.map(t => <td key={t.id} {...cell(t)}><Verdict t={t} tree={good(t.id)?.tree} /></td>)}</tr>
            <tr><th scope="row">Worked</th>{list.map(t => <td key={t.id} {...cell(t)}>{lasted(worked(t.spans))}</td>)}</tr>
            <tr><th scope="row">Cost</th>{list.map(t => <td key={t.id} {...cell(t)}>{t.info?.cost ? `$${t.info.cost.toFixed(2)}` : <small>Not known</small>}</td>)}</tr>
            <tr>
              <th scope="row">Changes</th>
              {list.map(t => <td key={t.id} {...cell(t)}>{typeof reports[t.id] === 'string' ? <small>{reports[t.id] as string}</small> : <span class="count"><ins>+{sum(good(t.id), 'added')}</ins> <del>−{sum(good(t.id), 'removed')}</del></span>}</td>)}
            </tr>
            {paths.map(path => (
              <Fragment key={path}>
                <tr class="path">
                  <th scope="row"><button aria-expanded={open === path} title={`${path}\nShow the answers side by side`} onClick={() => setOpen(open === path ? null : path)}><Icon name="right" size={12} /><span class="clip">{path}</span></button></th>
                  {list.map(t => {
                    const f = good(t.id)?.files.find(x => x.path === path)
                    return <td key={t.id} {...cell(t)}>{!f ? <small>Untouched</small> : f.added === null ? <span class="count">binary</span> : <span class="count"><ins>+{f.added}</ins> <del>−{f.removed}</del></span>}</td>
                  })}
                </tr>
                {open === path && (
                  <tr class="beside"><td colSpan={list.length + 1}><div>{list.map(t => {
                    const r = good(t.id)
                    return <section key={t.id} aria-label={name(t)} {...cell(t)}><h3><Mark agent={t.agent} size={18} />{name(t)}</h3>{r?.files.some(f => f.path === path) ? <Diff key={r.tree} id={t.id} from={r.from} tree={r.tree} path={path} talk={false} /> : <p class="hint">Left this file alone.</p>}</section>
                  })}</div></td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
          {!won && <tfoot>
            <tr>
              <td />
              {list.map(t => (
                <td key={t.id} {...cell(t)}>
                  <button class={best?.id === t.id ? 'primary' : ''} disabled={busy(t) || !into || !good(t.id)?.files.length} title={busy(t) ? 'Still busy' : good(t.id)?.files.length ? '' : 'It changed no files'} onClick={() => choose(t, into!, list.filter(x => x !== t))}><Icon name="merge" size={14} />Merge this one</button>
                </td>
              ))}
            </tr>
          </tfoot>}
        </table>
      </div>
    </div>
  )
}

import { useEffect, useRef, useState } from 'preact/hooks'
import { digest, quitAll, remove, rename, resume, stop } from './actions'
import { chord, Menu, Pulse, until } from './bits'
import { call } from './heddle'
import { Icon, type IconName, Mark } from './icons'
import { Glide, Roll } from './motion'
import { restItems } from './Rest'
import {
  allThreads, attempt, composing, describe, dye, focused, keysHelp, machine, moodOf, needy, nested, onStage, opening, palette, type Project, projectPath, projects, renaming, resting, show, type Thread, type View, update, view,
} from './state'
import { pullState } from './strings'

function Rename({ t }: { t: Thread }) {
  const field = useRef<HTMLInputElement>(null)
  // Leaving the field saves, unless Esc was what made you leave.
  const over = useRef(false)
  useEffect(() => field.current!.select(), [])
  const done = (keep: boolean) => {
    if (over.current) return
    over.current = true
    renaming.value = null
    const title = field.current!.value.trim()
    if (keep && title && title !== t.title) void attempt(call('thread.rename', { id: t.id, title }))
  }
  return (
    <form class="line renaming" onSubmit={e => { e.preventDefault(); done(true) }}>
      <input ref={field} autofocus aria-label="Name of the thread" maxLength={80} defaultValue={t.title} onBlur={() => done(true)} onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); done(false) } }} />
    </form>
  )
}

function Row({ t }: { t: Thread }) {
  const live = t.status === 'live'
  const state = t.settled !== null ? 'Settled' : t.snoozed ? `Back in ${until(t.snoozed)}` : t.snoozed === 0 ? 'Until it needs you' : describe(t)
  if (renaming.value === t.id) return <Rename t={t} />
  return (
    <div class="line" data-side={t.side !== null || undefined} style={{ '--tint': `var(--dye-${dye(t.id)})` }}>
      <button
        class="thread" data-id={t.id} data-mood={moodOf(t)} data-staged={(view.value === 'threads' && onStage.value.includes(t.id)) || undefined}
        aria-current={(view.value === 'threads' && focused.value === t.id) || undefined}
        title={`${t.task || t.title}\nShift-click to show it beside the others`}
        onClick={e => show(t.id, e.shiftKey || e.metaKey || e.ctrlKey)}
        onDblClick={() => rename(t)}
      >
        <Mark agent={t.agent} size={24} mood={moodOf(t)} />
        <span class="words"><span class="name">{t.title}</span><span class="mood">{state}{t.pull && !t.settled && `, #${t.pull.number} ${pullState(t.pull).toLowerCase()}`}</span></span>
        {live && <Pulse t={t} />}
      </button>
      <Menu
        className="ghost" align="right" title={`Actions for ${t.title}`} label={<Icon name="more" size={14} />}
        items={[
          { key: 'beside', name: 'Show beside', icon: 'panel', run: () => show(t.id, true) },
          ...(live ? [{ key: 'stop', name: 'Stop', icon: 'stop' as const, run: () => void stop(t) }] : []),
          ...(t.status === 'ended' ? [{ key: 'go', name: 'Continue', icon: 'play' as const, run: () => void resume(t) }] : []),
          { key: 'name', name: 'Rename', icon: 'edit', run: () => rename(t) },
          ...restItems(t),
          { key: 'remove', name: 'Remove…', icon: 'trash', bad: true, run: () => remove(t) },
        ]}
      />
    </div>
  )
}

/** Threads that are out of the way, folded until you look for them. */
function Away({ name, list }: { name: string; list: Thread[] }) {
  const [open, setOpen] = useState(false)
  const named = list.some(t => t.id === renaming.value)
  if (!list.length) return null
  return (
    <div class="away" role="group" aria-label={name}>
      <button class="ghost" aria-expanded={open || named} onClick={() => setOpen(!open)}><Icon name="right" size={12} />{name}<small>{list.filter(t => t.side === null).length}</small></button>
      {(open || named) && list.map(t => <Row key={t.id} t={t} />)}
    </div>
  )
}

function Group({ p }: { p: Project }) {
  const list = allThreads.value.filter(t => t.project === p.path)
  const [open, setOpen] = useState(p.path === projectPath.value || list.some(t => t.status === 'live'))
  const named = renaming.value !== null && list.some(t => t.id === renaming.value)
  useEffect(() => { if (named) setOpen(true) }, [named])
  const pick = () => {
    projectPath.value = p.path
    view.value = 'home'
    setOpen(true)
  }
  return (
    <section class="group" aria-label={p.name}>
      <div class="line">
        <button class="ghost fold" aria-expanded={open} aria-label={`Threads of ${p.name}`} onClick={() => setOpen(!open)}><Icon name="right" size={13} /></button>
        <button class="project" aria-current={(projectPath.value === p.path && view.value === 'home') || undefined} onClick={pick} title={p.path}>
          <Icon name={open ? 'folderOpen' : 'folder'} size={15} /><b>{p.name}</b><small><Icon name="branch" size={11} />{p.branch}</small>
        </button>
        <Menu
          className="ghost" align="right" title={`Actions for ${p.name}`} label={<Icon name="more" size={14} />}
          items={[
            { key: 'new', name: 'New thread', icon: 'plus', run: () => { projectPath.value = p.path; composing.value = {} } },
            { key: 'digest', name: 'Copy a digest', note: 'What every thread is up to', icon: 'book', run: () => void digest(p.path) },
            ...(list.length ? [] : [{ key: 'close', name: 'Take off the list', icon: 'x' as const, run: () => void attempt(call('project.close', { dir: p.path }).then(() => {
              projects.value = projects.value.filter(x => x.path !== p.path)
              if (projectPath.value === p.path) projectPath.value = projects.value[0]?.path ?? null
              return true
            })) }]),
          ]}
        />
      </div>
      {open && nested(list.filter(t => !resting(t))).map(t => <Row key={t.id} t={t} />)}
      {open && <Away name="Snoozed" list={nested(list.filter(t => resting(t) === 'snoozed'))} />}
      {open && <Away name="Settled" list={nested(list.filter(t => resting(t) === 'settled'))} />}
      {open && !list.length && <p class="hint">No threads yet</p>}
    </section>
  )
}

/** Says once that a newer version is out. It is installed over the old one. */
function NewVersion() {
  const { latest, url } = update.value
  const [skipped, setSkipped] = useState(localStorage.getItem('skipped'))
  if (!latest || latest === skipped) return null
  const skip = () => {
    localStorage.setItem('skipped', latest)
    setSkipped(latest)
  }
  return (
    <div class="new-version" role="status">
      <Icon name="download" size={15} /><a class="grow" href={url!} target="_blank" rel="noreferrer">Version {latest} is out</a>
      <button class="ghost" title="Not now" aria-label={`Hide version ${latest}`} onClick={skip}><Icon name="x" size={13} /></button>
    </div>
  )
}

const places: [View, string, IconName][] = [['home', 'Home', 'home'], ['board', 'Agents', 'grid'], ['loom', 'Loom', 'loom'], ['usage', 'Usage', 'chart']]

export function Sidebar() {
  const { battery, free } = machine.value
  return (
    <nav class="side" aria-label="Threads">
      <div class="brand">
        <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
          {[0, 1, 2, 3, 4].map(i => <path key={i} style={{ stroke: `var(--dye-${[0, 4, 3, 5, 1][i]})` }} d={`M${3 + i * 1.1} 23C${7 + i} ${19 - i * 3} ${9 + i * 1.6} ${3 + i} ${13} ${3 + i * 1.8}S${19 - i} ${19 - i * 3} ${23 - i * 1.1} 23`} />)}
        </svg>
        <b>Anonymously</b>
        <span class="grow" />
        <button class="ghost" title={`New thread (${chord('new')})`} aria-label="New thread" disabled={!projectPath.value} onClick={() => (composing.value = {})}><Icon name="edit" /></button>
      </div>
      <button class="find" onClick={() => (palette.value = true)}><Icon name="search" size={15} />Find<kbd>{chord('find')}</kbd></button>
      <div class="places">
        <Glide of="[aria-current]" />
        {places.map(([id, name, icon]) => (
          <button key={id} aria-current={view.value === id ? 'page' : undefined} onClick={() => (view.value = id)}>
            <Icon name={icon} />{name}
            {id === 'board' && needy.value.length > 0 && <span class="badge"><Roll n={needy.value.length} /></span>}
          </button>
        ))}
      </div>
      <div class="heading"><h2>Projects</h2><button class="ghost" title="Open a repository" aria-label="Open a repository" onClick={() => (opening.value = true)}><Icon name="plus" size={14} /></button></div>
      <div class="tree"><Glide of=".project[aria-current], .thread[aria-current]" />{projects.value.map(p => <Group key={p.path} p={p} />)}</div>
      <NewVersion />
      <footer>
        <button class="ghost" title="Settings" aria-label="Settings" aria-current={view.value === 'settings' ? 'page' : undefined} onClick={() => (view.value = 'settings')}><Icon name="settings" /></button>
        <button class="ghost" title="Keyboard shortcuts" aria-label="Keyboard shortcuts" onClick={() => (keysHelp.value = true)}><Icon name="command" /></button>
        <button class="ghost" title="Quit and stop every agent" aria-label="Quit and stop every agent" onClick={quitAll}><Icon name="x" /></button>
        <span class="grow" />
        {battery && battery.level !== null && <span class="fact" title={battery.charging ? 'On mains power' : 'On battery, so animations rest'}><Icon name="battery" size={14} />{battery.level}%</span>}
        {free !== null && <span class="fact" data-low={free < 5e9 || undefined} title="Free disk space"><Icon name="disk" size={13} />{free >= 1e9 ? `${Math.round(free / 1e9)} GB` : `${Math.round(free / 1e6)} MB`}</span>}
      </footer>
    </nav>
  )
}

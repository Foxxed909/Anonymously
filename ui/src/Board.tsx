import { ago, Empty, Pulse, Ring, short } from './bits'
import { compare, races } from './Compare'
import { call } from './heddle'
import { Icon, Mark } from './icons'
import { Roll, useFlip } from './motion'
import { agentName, allThreads, asks, attempt, composing, dye, moodOf, project, projects, resting, show, type Thread } from './state'

const columns = [
  { id: 'asking', name: 'Needs you', none: 'Nobody is waiting for you' },
  { id: 'working', name: 'Working', none: 'No agent is busy' },
  { id: 'quiet', name: 'Ready for more', none: 'No agent is idle' },
  { id: 'done', name: 'Finished', none: 'Merged and stopped threads land here' },
] as const

function Card({ t }: { t: Thread }) {
  const live = t.status === 'live'
  const { tokens, window: size, model } = t.info ?? {}
  return (
    <button class="agent" data-flip={t.id} data-mood={moodOf(t)} style={{ '--tint': `var(--dye-${dye(t.id)})` }} onClick={() => show(t.id)}>
      <span class="row"><Mark agent={t.agent} size={32} mood={moodOf(t)} /><span class="words"><b>{t.title}</b><small>{projects.value.find(p => p.path === t.project)?.name}</small></span></span>
      {live && <Pulse t={t} width={210} height={26} />}
      {t.wants && <code class="clip">{t.wants.tool}: {t.wants.detail}</code>}
      <span class="row facts">
        <small>{model ?? t.options.model ?? agentName(t.agent)}</small>
        {tokens && size ? <small><Ring share={tokens / size} size={13} /> {short(tokens)}</small> : null}
        {t.knots.length > 0 && <small>{t.knots.at(-1)!.files} {t.knots.at(-1)!.files === 1 ? 'file' : 'files'}</small>}
        <span class="grow" />
        <small>{t.status === 'merged' ? 'Merged' : ago(t.finished ?? t.spans.at(-1)?.[1] ?? t.created)}</small>
      </span>
    </button>
  )
}

export function Asks() {
  if (!asks.value.length) return null
  return (
    <div class="asks" role="alert">
      {asks.value.map(a => {
        const to = allThreads.value.find(t => t.id === a.what.to)
        return (
          <div class="ask-card" key={a.id}>
            <Icon name="sparkles" size={18} />
            <div class="grow">
              <b>The conductor wants to {a.what.do === 'start' ? `start ${agentName(a.what.agent!)}${a.what.model ? ` (${a.what.model})` : ''}` : `tell ${to?.title ?? 'a thread'}`}</b>
              <p>{a.what.text}</p>
            </div>
            <button onClick={() => attempt(call('ask.answer', { id: a.id, yes: false }))}>Deny</button>
            <button class="primary" onClick={() => attempt(call('ask.answer', { id: a.id, yes: true }))}>{a.what.do === 'start' ? 'Start it' : 'Send it'}</button>
          </div>
        )
      })}
    </div>
  )
}

export function Board() {
  const box = useFlip<HTMLDivElement>()
  const all = allThreads.value
  const live = all.filter(t => t.status === 'live')
  const inColumn = (id: string) => all.filter(t => !resting(t) && (t.status === 'live' ? t.mood === id : id === 'done')).toReversed()
  if (!all.length) return <Empty icon="grid" title="No agents yet">Start a thread and it shows up here, whichever project it is in.<button class="primary" disabled={!project.value} onClick={() => (composing.value = {})}>New thread</button></Empty>
  return (
    <div class="board" ref={box}>
      <header>
        <h1>{live.length === 1 ? 'One agent running' : live.length ? `${live.length} agents running` : 'No agent running'}</h1>
        <div class="strings">{live.map(t => <span key={t.id} title={t.title} style={{ '--tint': `var(--dye-${dye(t.id)})` }}><Pulse t={t} width={90} height={24} /></span>)}</div>
        {races().slice(0, 4).map(list => <button class="chip race" key={list[0].id} title={list[0].task} onClick={() => compare(list[0])}><Icon name="compare" size={14} />Compare {list.length} answers<small class="clip">{list[0].title}</small></button>)}
      </header>
      <div class="columns">
        {columns.map(c => {
          const list = inColumn(c.id)
          return (
            <section key={c.id} data-mood={c.id} aria-label={c.name}>
              <h2><i />{c.name}<span><Roll n={list.length} /></span></h2>
              {list.slice(0, 30).map(t => <Card key={t.id} t={t} />)}
              {!list.length && <p class="hint">{c.none}</p>}
            </section>
          )
        })}
      </div>
    </div>
  )
}

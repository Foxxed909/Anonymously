import { useEffect, useRef, useState } from 'preact/hooks'
import { ago, Pulse, State, useCall } from './bits'
import { Compose } from './Compose'
import { call } from './heddle'
import { Icon, type IconName, Mark } from './icons'
import { Mercury } from './Mercury'
import { Silk } from './Silk'
import { attempt, dye, openProject, opening, panel, prefs, type Project, project, projects, resting, show, type Thread, threads, tool } from './state'

export interface Script { name: string; run: string; from: string }
export const runScript = (dir: string, s: Script, beside: number | null) =>
  attempt(call<Thread>('thread.create', { project: dir, task: '', agent: 'shell', command: s.run, beside }).then(t => show(t.id, beside !== null)))

export function Folders() {
  const [path, setPath] = useState('~/')
  const [folders, setFolders] = useState<{ path: string; repo: boolean }[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let stale = false
    call<typeof folders>('folders', { text: path }).then(f => !stale && setFolders(f)).catch(() => {})
    return () => void (stale = true)
  }, [path])
  const open = (text: string) => call<Project>('project.open', { text }).then(openProject).catch(e => setError(e.message))
  return (
    <form class="folders" onSubmit={e => { e.preventDefault(); void open(path) }}>
      <label for="path">Folder of a Git repository</label>
      <div class="row">
        <input id="path" value={path} autofocus spellcheck={false} autocomplete="off" aria-describedby="path-error" onInput={e => { setPath(e.currentTarget.value); setError('') }} />
        <button class="primary">Open</button>
      </div>
      <p id="path-error" class="error" role="alert">{error}</p>
      <ul aria-label="Folders">
        {folders.map(f => (
          <li key={f.path}>
            <button type="button" onClick={() => (f.repo ? void open(f.path) : setPath(`${f.path}/`))}>
              <Icon name={f.repo ? 'branch' : 'folder'} size={15} />{f.path.split(/[\\/]/).at(-1)}<small>{f.repo ? 'Open repository' : 'Look inside'}</small>
            </button>
          </li>
        ))}
      </ul>
    </form>
  )
}

export function OpenDialog() {
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => box.current!.showModal(), [])
  return (
    <dialog ref={box} class="sheet small" aria-label="Open a repository" onClose={() => (opening.value = false)}>
      <header><Icon name="folderOpen" size={18} /><div><h2>Open a repository</h2><p>Type a path, or look around</p></div></header>
      <Folders />
    </dialog>
  )
}

function greeting() {
  const h = new Date().getHours()
  return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

export function Home() {
  const p = project.value
  if (!p) {
    return (
      <div class="home first">
        <Backdrop />
        <div class="inner">
          <h1>Put your agents on the loom</h1>
          <p class="lead">Each one works on its own thread of your repository. You watch, compare and merge.</p>
          <div class="card"><Folders /></div>
        </div>
      </div>
    )
  }
  return <Here key={p.path} p={p} />
}

const jumps: [string, string, string, IconName][] = [
  ['files', 'Files', 'Browse and edit', 'files'], ['github', 'GitHub', 'Pull requests and issues', 'pull'], ['ports', 'Ports', 'What is listening', 'plug'], ['tasks', 'Tasks', 'Your list for this project', 'tasks'],
]

function Here({ p }: { p: Project }) {
  const [scripts] = useCall<Script[]>('scripts', { dir: p.path }, [p.path])
  const list = threads.value.filter(t => !resting(t) && t.side === null).toReversed()
  return (
    <div class="home">
      <Backdrop />
      <div class="inner">
        <h1>{greeting()}</h1>
        <p class="lead"><Icon name="folder" size={15} />{p.name}<Icon name="branch" size={14} />{p.branch}{projects.value.length > 1 && <button class="link" onClick={() => (opening.value = true)}>Open another</button>}</p>
        <div class="card glow"><Compose inline /></div>
        {list.length > 0 && (
          <section>
            <h2>Pick up where you left off</h2>
            <div class="recent">
              {list.slice(0, 6).map(t => (
                <button key={t.id} class="tile" data-mood={t.status === 'live' ? t.mood : t.status} style={{ '--tint': `var(--dye-${dye(t.id)})` }} onClick={() => show(t.id)}>
                  <Mark agent={t.agent} mood={t.status === 'live' ? t.mood : t.status} />
                  <span><b>{t.title}</b><small><State t={t} />{ago(t.finished ?? t.spans.at(-1)?.[1] ?? t.created)}</small></span>
                  {t.status === 'live' && <Pulse t={t} />}
                </button>
              ))}
            </div>
          </section>
        )}
        <section class="pair">
          <div>
            <h2>In this project</h2>
            <div class="jumps">
              {jumps.map(([id, name, note, icon]) => (
                <button key={id} class="tile" onClick={() => { tool.value = id; panel.value = true }}><Icon name={icon} size={18} /><span><b>{name}</b><small>{note}</small></span></button>
              ))}
            </div>
          </div>
          {scripts && scripts.length > 0 && (
            <div>
              <h2>Scripts</h2>
              <div class="row wrap">{scripts.slice(0, 12).map(s => <button key={s.from + s.name} class="chip" title={`${s.run} (${s.from})`} onClick={() => runScript(p.path, s, null)}><Icon name="play" size={12} />{s.name}</button>)}</div>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

const Backdrop = () => (prefs.value.theme === 'mercury' ? <Mercury kind="drops" /> : <Silk />)

import { type ComponentChildren, Fragment } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { checkpoint, copy, goBack, merge, queue, resume, undo } from './actions'
import { ago, chord, Empty, useCall } from './bits'
import { edits } from './drafts'
import { call } from './heddle'
import { runScript, type Script } from './Home'
import { Icon, type IconName } from './icons'
import { Code } from './markdown'
import { Roll } from './motion'
import { PullLine } from './Pull'
import { agents, allThreads, asking, attempt, composing, current, latest, panel, place, prefs, projectPath, remarks, setPref, tell, type Thread, tool, version, view } from './state'
import { type DiffLine, sameLine, gaps, likeBefore, parseDiff, type Remark, review, unixLines } from './strings'

interface Change { path: string; added: number | null; removed: number | null }
export interface Report { from: string; tree: string; files: Change[]; shared: Record<string, number[]>; into: string }
const LINES = 1500

function Bar({ title, children }: { title: string; children?: ComponentChildren }) {
  return <div class="bar"><h2>{title}</h2><span class="grow" />{children}</div>
}
const Again = ({ run }: { run: () => void }) => <button class="ghost" title="Look again" aria-label="Look again" onClick={run}><Icon name="back" size={14} /></button>

const setRemarks = (id: number, list: Remark[]) => (remarks.value = { ...remarks.value, [id]: list })

function RemarkForm({ line, add, close }: { line: string; add: (text: string) => void; close: () => void }) {
  const [text, setText] = useState('')
  const save = () => { if (text.trim()) { add(text.trim()); close() } }
  return (
    <form class="remark stack" onSubmit={e => { e.preventDefault(); save() }}>
      <textarea
        autofocus rows={2} value={text} aria-label={`Comment on ${line}`} placeholder="What should change here?" ref={el => { el?.focus({ preventScroll: true }) }} onInput={e => setText(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') close()
          else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) save()
          else return
          e.preventDefault()
        }}
      />
      <div class="row end"><button type="button" onClick={close}>Cancel</button><button class="primary" disabled={!text.trim()}>Add comment</button></div>
    </form>
  )
}

export function Diff({ id, from, tree, path, talk }: { id: number; from: string; tree: string; path: string; talk: boolean }) {
  const [on, setOn] = useState<DiffLine | null>(null)
  const list = remarks.value[id] ?? []
  const [state, set] = useState<{ lines: DiffLine[]; cut: boolean } | string | null>(null)
  useEffect(() => {
    let stale = false
    call<{ text: string; cut: boolean }>('thread.diff', { id, from, tree, path })
      .then(d => !stale && set({ lines: parseDiff(d.text), cut: d.cut }))
      .catch(e => !stale && set(e.message))
    return () => void (stale = true)
  }, [from, tree])
  if (state === null) return null
  if (typeof state === 'string') return <p class="hint">{state}</p>
  if (!state.lines.length) return <p class="hint">Empty file</p>
  const lines = gaps(state.lines.slice(0, LINES))
  // The agent may have changed the line you are writing about. Your words stay.
  const lost = on && !lines.some(l => l.kind !== 'gap' && sameLine(l, on))
  const form = (l: DiffLine) => <RemarkForm key="form" line={`line ${l.new ?? l.old}`} close={() => setOn(null)} add={text => setRemarks(id, [...(remarks.value[id] ?? []), { path, line: (l.new ?? l.old)!, gone: l.kind === 'del', code: l.text, text }])} />
  return (
    <div class="diff" tabIndex={0} role="region" aria-label={`Changes in ${path}`}>
      {lost && <div class="lost"><p class="hint">The line you are commenting on has changed: <code>{on.text}</code></p>{form(on)}</div>}
      <div>
        {lines.map((l, i) => l.kind === 'gap' ? <div key={i} class="gap">{l.count} unchanged {l.count === 1 ? 'line' : 'lines'}</div> : (
          <Fragment key={i}>
            <div class={l.kind}>
              <span class="no">{l.old ?? ''}</span><span class="no">{l.new ?? ''}</span>
              {talk && l.kind !== 'note' ? (
                // Out of the tab order: a diff can have a thousand of these.
                <button class="sign" tabIndex={-1} title="Comment on this line" aria-label={`Comment on line ${l.new ?? l.old}`} onClick={() => setOn(l)}>{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</button>
              ) : <span class="sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</span>}
              <code><Code text={l.text || ' '} /></code>
            </div>
            {l.kind !== 'note' && list.filter(r => r.path === path && r.gone === (l.kind === 'del') && r.line === (l.new ?? l.old)).map((r, n) => (
              <p class="remark" key={n}><Icon name="comment" size={13} /><span class="grow">{r.text}</span><button class="ghost" title="Delete comment" aria-label="Delete comment" onClick={() => setRemarks(id, list.filter(x => x !== r))}><Icon name="x" size={12} /></button></p>
            ))}
            {on && sameLine(l, on) && form(l)}
          </Fragment>
        ))}
      </div>
      {(state.cut || state.lines.length > LINES) && <p class="hint">This diff is long. Only the beginning is shown.</p>}
    </div>
  )
}

function Changes({ thread: t }: { thread: Thread }) {
  const [report, setReport] = useState<Report | string | null>(null)
  const [open, setOpen] = useState<Set<string> | null>(null)
  const [pull, setPull] = useState(false)
  const turn = useRef(0)
  const at = version.value
  const only = latest.value && t.turn !== null && at === null && t.status !== 'merged'
  // Looks again when the agent pauses, a checkpoint appears or a version is picked.
  useEffect(() => {
    const mine = ++turn.current
    call<Report>('thread.changes', { id: t.id, knot: at, turn: only })
      .then(r => mine === turn.current && setReport(r))
      .catch(e => mine === turn.current && setReport(e.message))
  }, [at, only, only && t.turn, t.mood, t.status, t.knots.length])
  const good = report && typeof report === 'object' ? report : null
  const files = good?.files ?? []
  // A small change is simply shown; a large one starts folded.
  const isOpen = (f: Change) => (open ? open.has(f.path) : files.length <= 4 && (f.added ?? 0) + (f.removed ?? 0) < 120)
  const toggle = (path: string) => {
    const next = new Set(open ?? files.filter(isOpen).map(f => f.path))
    if (!next.delete(path)) next.add(path)
    setOpen(next)
  }
  const own = t.branch && t.status !== 'merged' && at === null && !only
  const talk = Boolean(agents.value.find(a => a.id === t.agent)?.task) && t.status !== 'merged' && at === null
  const said = remarks.value[t.id] ?? []
  const send = async () => {
    // Taken away at once, so that a second click has nothing to send.
    setRemarks(t.id, [])
    if ((t.status === 'live' || (await resume(t))) && (await queue(t, review(said)))) return
    setRemarks(t.id, [...said, ...(remarks.value[t.id] ?? [])])
  }
  const sum = (key: 'added' | 'removed') => files.reduce((n, f) => n + (f[key] ?? 0), 0)
  return (
    <div class="tool-body changes" aria-label="Changes">
      <Bar title="Changes">
        {files.length > 0 && <span class="count"><ins>+<Roll n={sum('added')} /></ins> <del>−<Roll n={sum('removed')} /></del></span>}
        {(t.knots.length > 0 || t.turn !== null) && (
          <label>
            <span class="sr">Version</span>
            <select value={only ? 'turn' : at ?? ''} onChange={e => { latest.value = e.currentTarget.value === 'turn'; version.value = +e.currentTarget.value || null }}>
              <option value="">All changes</option>
              {t.turn !== null && t.status !== 'merged' && <option value="turn">Latest turn only</option>}
              {t.knots.toReversed().map(k => <option key={k.n} value={k.n}>Checkpoint {k.n}, {new Date(k.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ({k.label.toLowerCase()})</option>)}
            </select>
          </label>
        )}
      </Bar>
      <div class="fill">
        {typeof report === 'string' && <p class="hint">{report}</p>}
        {good && !files.length && (only
          ? <Empty icon="diff" title="Nothing changed in the latest turn">Since your last message the files are the same.</Empty>
          : <Empty icon="diff" title="No files changed yet">Edits show up here when the agent pauses.</Empty>)}
        {files.map(f => {
          const cut = f.path.lastIndexOf('/') + 1
          const clash = good!.shared[f.path]
          return (
            <div class="file" key={f.path}>
              <div class="head">
              <button aria-expanded={isOpen(f)} onClick={() => toggle(f.path)} title={f.path}>
                <Icon name="right" size={13} />
                <span class="path"><span>{f.path.slice(0, cut)}</span><b>{f.path.slice(cut)}</b></span>
                {f.added === null ? <span class="count">binary</span> : <span class="count"><ins>+{f.added}</ins> <del>−{f.removed}</del></span>}
              </button>
              {own && <button class="ghost" title="Undo the changes to this file" aria-label={`Undo the changes to ${f.path}`} disabled={t.mood === 'working' && t.status === 'live'} onClick={() => undo(t, f.path)}><Icon name="undo" size={14} /></button>}
              </div>
              {clash && <p class="clash"><Icon name="warn" size={12} />Also changed in {clash.map(id => allThreads.value.find(x => x.id === id)?.title ?? 'another thread').join(', ')}</p>}
              {isOpen(f) && <Diff id={t.id} from={good!.from} tree={good!.tree} path={f.path} talk={talk} />}
            </div>
          )
        })}
      </div>
      {talk && said.length > 0 && (
        <div class="foot"><div class="row"><Icon name="comment" size={15} /><span class="grow">{said.length} {said.length === 1 ? 'comment' : 'comments'}</span><button onClick={() => setRemarks(t.id, [])}>Discard</button><button class="primary" onClick={send}>Send to the agent</button></div></div>
      )}
      {t.pull && <PullLine key={t.pull.number} t={t} />}
      {t.branch && t.status !== 'merged' && (
        <div class="foot">
          {pull ? <PullForm t={t} close={() => setPull(false)} /> : at !== null ? (
            <button class="primary" onClick={() => goBack(t, at)}>Go back to checkpoint {at}</button>
          ) : (
            <div class="row">
              <button class="ghost" onClick={() => checkpoint(t)} title="Save checkpoint" aria-label="Save checkpoint"><Icon name="bookmark" /></button>
              <span class="grow" />
              <button disabled={!files.length && !only} title="Open a pull request" aria-label="Pull request" onClick={() => setPull(true)}><Icon name="pull" size={14} /><span class="wide">Pull request</span></button>
              <button class="primary" disabled={!files.length && !only} title={files.length || only ? '' : 'No files changed yet'} onClick={() => merge(t, good!.into)}><Icon name="merge" size={14} />Merge into {good?.into ?? '…'}</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function PullForm({ t, close }: { t: Thread; close: () => void }) {
  const [title, setTitle] = useState(t.title)
  const [body, setBody] = useState(t.task)
  const [busy, setBusy] = useState(false)
  const [watch, setWatch] = useState(localStorage.getItem('watch') === 'yes')
  return (
    <form class="stack" onSubmit={async e => {
      e.preventDefault()
      setBusy(true)
      const url = await attempt(call<string>('thread.pull', { id: t.id, title, body, watch }))
      setBusy(false)
      if (!url) return
      close()
      tell(`Your pull request: ${url}`)
    }}>
      <input aria-label="Title" value={title} required onInput={e => setTitle(e.currentTarget.value)} />
      <textarea aria-label="Description" rows={3} value={body} onInput={e => setBody(e.currentTarget.value)} />
      <label class="row"><input type="checkbox" checked={watch} onChange={e => { setWatch(e.currentTarget.checked); localStorage.setItem('watch', e.currentTarget.checked ? 'yes' : 'no') }} />Let the agent fix failing checks, conflicts and requested changes</label>
      <div class="row"><span class="hint">Commits, pushes {t.branch} and opens a draft on GitHub</span><span class="grow" /><button type="button" onClick={close}>Cancel</button><button class="primary" disabled={busy}>{busy ? 'Pushing…' : 'Push and open'}</button></div>
    </form>
  )
}

function Editor({ dir, path, close }: { dir: string; path: string; close: () => void }) {
  const key = `${dir}\n${path}`
  const held = edits.get(key)
  const [was, setWas] = useState<string | null>(held?.was ?? null)
  const [text, setText] = useState(held?.text ?? '')
  // Kept while you look at something else. Compared with the ends of lines a text box uses.
  const changed = was !== null && text !== unixLines(was)
  useEffect(() => { changed ? edits.set(key, { was: was!, text }) : was !== null && edits.delete(key) }, [text, was])
  const [error, setError] = useState('')
  useEffect(() => {
    if (held) return
    call<{ text: string }>('files.read', { dir, path }).then(f => { setWas(f.text); setText(unixLines(f.text)) }).catch(e => setError(e.message))
  }, [dir, path])
  const save = () => {
    const whole = likeBefore(text, was ?? '')
    return attempt(call('files.write', { dir, path, text: whole, was }).then(() => { setWas(whole); return true }), 'Saved')
  }
  return (
    <>
      <Bar title={path.split('/').at(-1)!}>
        {changed && <button class="primary" onClick={save}>Save</button>}
        <button class="ghost" title="Copy path" aria-label="Copy path" onClick={() => copy(path)}><Icon name="copy" size={14} /></button>
        <button class="ghost" title="Close file" aria-label="Close file" onClick={() => (changed ? (asking.value = { title: 'Throw away your edits?', body: `${path} has changes you have not saved.`, yes: 'Throw away edits', run: async () => { edits.delete(key); close() } }) : close())}><Icon name="x" size={14} /></button>
      </Bar>
      {error ? <Empty icon="file" title={error} /> : was !== null && (
        <textarea class="editor" spellcheck={false} aria-label={path} value={text} onInput={e => setText(e.currentTarget.value)} onKeyDown={e => {
          if ((e.ctrlKey || e.metaKey) && e.key === 's') {
            e.preventDefault()
            if (changed) void save()
          }
        }} />
      )}
    </>
  )
}

function Branch({ dir, path, depth, pick }: { dir: string; path: string; depth: number; pick: (p: string) => void }) {
  const [list] = useCall<{ name: string; dir: boolean }[]>('files', { dir, path }, [dir, path])
  const [open, setOpen] = useState<Set<string>>(new Set())
  return (
    <>
      {list?.map(f => {
        const full = path ? `${path}/${f.name}` : f.name
        const isOpen = open.has(f.name)
        return (
          <div key={f.name}>
            <button class="entry" style={{ paddingLeft: `${10 + depth * 14}px` }} aria-expanded={f.dir ? isOpen : undefined} onClick={() => {
              if (!f.dir) return pick(full)
              const next = new Set(open)
              if (!next.delete(f.name)) next.add(f.name)
              setOpen(next)
            }}>
              <Icon name={f.dir ? (isOpen ? 'folderOpen' : 'folder') : 'file'} size={14} />{f.name}
            </button>
            {f.dir && isOpen && <Branch dir={dir} path={full} depth={depth + 1} pick={pick} />}
          </div>
        )
      })}
    </>
  )
}

function FilesTool({ dir }: { dir: string }) {
  const [path, setPath] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [hits, error] = useCall<string[]>('files.find', { dir, path: text }, [dir, text])
  if (path) return <Editor dir={dir} path={path} close={() => setPath(null)} />
  return (
    <>
      <Bar title="Files" />
      <input class="filter" type="search" placeholder="Find a file by name" aria-label="Find a file by name" value={text} onInput={e => setText(e.currentTarget.value)} />
      <div class="fill">
        {error && <p class="hint">{error}</p>}
        {text.trim() ? hits?.map(h => <button class="entry" key={h} onClick={() => setPath(h)} title={h}><Icon name="file" size={14} /><span class="clip">{h}</span></button>) : <Branch dir={dir} path="" depth={0} pick={setPath} />}
        {text.trim() && hits && !hits.length && <p class="hint">No file matches.</p>}
      </div>
    </>
  )
}

function HistoryTool({ dir }: { dir: string }) {
  interface History { commits: { id: string; text: string; who: string; at: number; refs: string }[]; dirty: number; ahead: number | null; branch: string; remote: string | null }
  const [h, error, again] = useCall<History>('git.history', { dir }, [dir, current.value?.mood])
  const [text, setText] = useState('')
  return (
    <>
      <Bar title="History"><Again run={again} /></Bar>
      {error && <p class="hint">{error}</p>}
      {h && (
        <div class="stack pad">
          <p class="row"><Icon name="branch" size={14} /><b class="clip">{h.branch}</b><span class="grow" />
            {h.remote && (h.ahead === null || h.ahead > 0) && <button onClick={() => (asking.value = {
              title: `Push ${h.branch}?`, body: `${h.ahead === null ? 'This branch' : `${h.ahead} ${h.ahead === 1 ? 'commit' : 'commits'}`} will be sent to ${h.remote}, where others may see it.`, yes: 'Push',
              run: () => call('git.push', { dir }).then(() => { tell('Pushed'); again() }),
            })}><Icon name="up" size={13} />Push{h.ahead ? ` ${h.ahead}` : ''}</button>}
          </p>
          {h.dirty > 0 && (
            <form class="row" onSubmit={e => { e.preventDefault(); void attempt(call('git.commit', { dir, path: text }).then(() => { setText(''); again() }), 'Committed') }}>
              <input aria-label="Commit message" placeholder={`Commit ${h.dirty} changed ${h.dirty === 1 ? 'file' : 'files'}`} value={text} onInput={e => setText(e.currentTarget.value)} /><button class="primary" disabled={!text.trim()}>Commit</button>
            </form>
          )}
        </div>
      )}
      <ol class="fill commits">
        {h?.commits.map(c => (
          <li key={c.id}><b>{c.text}</b><small><button class="link" title="Copy" onClick={() => copy(c.id)}>{c.id}</button> {c.who}, {ago(c.at)}{c.refs && <span class="chip still">{c.refs.split(', ')[0].replace('HEAD -> ', '')}</span>}</small></li>
        ))}
      </ol>
    </>
  )
}

function GitHubTool() {
  interface Entry { number: number; title: string; author: { login: string } | null; url: string; updatedAt: string; isDraft?: boolean; headRefName?: string; reviewDecision?: string; body?: string }
  const dir = projectPath.value!
  const [g, error, again] = useCall<{ pulls: Entry[]; issues: Entry[] }>('github', { dir }, [dir])
  const row = (e: Entry, issue: boolean) => (
    <li key={e.number}>
      <a href={e.url} target="_blank" rel="noreferrer"><Icon name={issue ? 'issue' : 'pull'} size={14} /><b>{e.title}</b></a>
      <small>#{e.number} by {e.author?.login ?? 'someone'}, {ago(Date.parse(e.updatedAt))}{e.isDraft && ', draft'}{e.reviewDecision === 'APPROVED' && ', approved'}{e.reviewDecision === 'CHANGES_REQUESTED' && ', changes requested'}</small>
      {issue && <button class="link" onClick={() => (composing.value = { task: `Fix issue #${e.number}: ${e.title}\n\n${(e.body ?? '').slice(0, 4000)}`.trim() })}>Start a thread on this</button>}
    </li>
  )
  return (
    <>
      <Bar title="GitHub"><Again run={again} /></Bar>
      <div class="fill">
        {error && <Empty icon="pull" title="GitHub is not reachable from here">{error}</Empty>}
        {!g && !error && <p class="hint">Asking GitHub…</p>}
        {g && <><h3>Pull requests</h3><ul class="items">{g.pulls.map(p => row(p, false))}</ul>{!g.pulls.length && <p class="hint">None open</p>}<h3>Issues</h3><ul class="items">{g.issues.map(i => row(i, true))}</ul>{!g.issues.length && <p class="hint">None open</p>}</>}
      </div>
    </>
  )
}

function ScriptsTool({ dir }: { dir: string }) {
  const [list, error] = useCall<Script[]>('scripts', { dir }, [dir])
  const beside = view.value === 'threads' ? current.value?.id ?? null : null
  return (
    <>
      <Bar title="Scripts" />
      <div class="fill">
        {error && <p class="hint">{error}</p>}
        {list && !list.length && <Empty icon="rocket" title="No scripts found">They come from package.json, a Makefile, Cargo.toml, go.mod or pyproject.toml.</Empty>}
        {list?.map(s => <button class="entry" key={s.from + s.name} title={`Run in ${beside ? 'this thread’s folder' : 'the project'}`} onClick={() => runScript(projectPath.value!, s, beside)}><Icon name="play" size={13} /><b>{s.name}</b><small class="clip">{s.run}</small></button>)}
      </div>
    </>
  )
}

function PortsTool() {
  const [ports, error, again] = useCall<{ port: number; pid: number; name: string }[]>('ports', {}, [])
  const [boxes, none] = useCall<{ name: string; image: string; state: string; status: string; ports: string }[]>('docker', {}, [])
  return (
    <>
      <Bar title="Ports"><Again run={again} /></Bar>
      <div class="fill">
        {error && <p class="hint">{error}</p>}
        <ul class="items">{ports?.map(p => <li key={p.port}><a href={`http://localhost:${p.port}`} target="_blank" rel="noreferrer"><Icon name="plug" size={14} /><b>{p.port}</b></a><small>{p.name || 'Unknown program'}{p.pid > 0 && `, process ${p.pid}`}</small></li>)}</ul>
        {ports && !ports.length && <p class="hint">Nothing is listening</p>}
        <h3>Docker</h3>
        {none && <p class="hint">{none}</p>}
        <ul class="items">{boxes?.map(b => <li key={b.name}><span class="row"><Icon name="box" size={14} /><b>{b.name}</b></span><small>{b.image}, {b.status}{b.ports && `, ${b.ports}`}</small></li>)}</ul>
        {boxes && !boxes.length && <p class="hint">No containers</p>}
      </div>
    </>
  )
}

function TasksTool() {
  const [text, setText] = useState('')
  const key = projectPath.value!
  const list = prefs.value.tasks[key] ?? []
  const save = (next: typeof list) => setPref('tasks', { ...prefs.value.tasks, [key]: next })
  return (
    <>
      <Bar title="Tasks" />
      <form class="row pad" onSubmit={e => { e.preventDefault(); if (text.trim()) { save([...list, { text: text.trim(), done: false }]); setText('') } }}><input aria-label="New task" placeholder="Something to do later" value={text} onInput={e => setText(e.currentTarget.value)} /><button>Add</button></form>
      <div class="fill">
        {!list.length && <Empty icon="tasks" title="Nothing on the list">Write down what comes up while agents work, then start a thread on it.</Empty>}
        {list.map((t, i) => (
          <div class="todo" key={i} data-done={t.done || undefined}>
            <label><input type="checkbox" checked={t.done} onChange={() => save(list.map((x, n) => (n === i ? { ...x, done: !x.done } : x)))} /><span>{t.text}</span></label>
            <button class="ghost" title="Start a thread on this" aria-label={`Start a thread on ${t.text}`} onClick={() => (composing.value = { task: t.text })}><Icon name="rocket" size={14} /></button>
            <button class="ghost" title="Delete" aria-label={`Delete ${t.text}`} onClick={() => save(list.filter((_, n) => n !== i))}><Icon name="x" size={14} /></button>
          </div>
        ))}
      </div>
    </>
  )
}

function SnippetsTool() {
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const list = prefs.value.snippets
  return (
    <>
      <Bar title="Snippets" />
      <form class="stack pad" onSubmit={e => { e.preventDefault(); setPref('snippets', [...list, { name: name.trim(), text }]); setName(''); setText('') }}>
        <input aria-label="Name" placeholder="Name" value={name} required onInput={e => setName(e.currentTarget.value)} />
        <textarea aria-label="Text" placeholder="A prompt you use often" rows={3} value={text} required onInput={e => setText(e.currentTarget.value)} />
        <button>Save snippet</button>
      </form>
      <div class="fill">
        <ul class="items">{list.map((s, i) => <li key={i}><span class="row"><b class="grow">{s.name}</b><button class="ghost" title="Copy" aria-label={`Copy ${s.name}`} onClick={() => copy(s.text)}><Icon name="copy" size={13} /></button><button class="ghost" title="Delete" aria-label={`Delete ${s.name}`} onClick={() => setPref('snippets', list.filter((_, n) => n !== i))}><Icon name="x" size={13} /></button></span><small class="clip">{s.text}</small></li>)}</ul>
        {!list.length && <p class="hint">Saved snippets can be inserted from the message box of any thread.</p>}
      </div>
    </>
  )
}

function ContextTool({ dir }: { dir: string }) {
  const [c, error, again] = useCall<{ files: { name: string; size: number | null }[]; servers: { name: string; to: string | null; from: string }[] }>('context', { dir }, [dir])
  const [env] = useCall<{ file: string; ignored: boolean; vars: { name: string; set: boolean }[] }[]>('env', { dir }, [dir])
  const [path, setPath] = useState<string | null>(null)
  if (path) return <Editor dir={dir} path={path} close={() => { setPath(null); again() }} />
  const make = (name: string) => attempt(call('files.write', { dir, path: name, text: name === '.mcp.json' ? '{\n  "mcpServers": {}\n}\n' : `# ${name === 'CLAUDE.md' ? 'Notes for Claude' : 'Notes for agents'}\n`, was: null }).then(() => setPath(name)))
  return (
    <>
      <Bar title="Context" />
      <div class="fill">
        {error && <p class="hint">{error}</p>}
        <h3>What agents read</h3>
        {c?.files.map(f => <button class="entry" key={f.name} onClick={() => (f.size === null ? void make(f.name) : setPath(f.name))}><Icon name={f.size === null ? 'plus' : 'book'} size={14} /><b>{f.name}</b><small>{f.size === null ? 'Create' : `${Math.max(1, Math.round(f.size / 1024))} KB`}</small></button>)}
        <h3>Tool servers (MCP)</h3>
        <ul class="items">{c?.servers.map(s => <li key={s.from + s.name}><b>{s.name}</b><small>{s.to ?? 'Unknown'}, from {s.from.toLowerCase()}</small></li>)}</ul>
        {c && !c.servers.length && <p class="hint">None set up. Add them to .mcp.json above.</p>}
        <h3>Environment files</h3>
        {env?.map(e => (
          <div key={e.file} class="pad"><p class="row"><Icon name="key" size={14} /><b>{e.file}</b>{!e.ignored && !/example|sample/.test(e.file) && <span class="clash"><Icon name="warn" size={12} />Git does not ignore this</span>}</p><p class="vars">{e.vars.map(v => <span class="chip still" key={v.name} data-off={!v.set || undefined} title={v.set ? 'Has a value. It is not shown here' : 'Empty'}>{v.name}</span>)}</p></div>
        ))}
        {env && !env.length && <p class="hint">No .env files here</p>}
      </div>
    </>
  )
}

const tools: [string, string, IconName][] = [
  ['changes', 'Changes', 'diff'], ['files', 'Files', 'files'], ['history', 'History', 'history'], ['github', 'GitHub', 'pull'], ['scripts', 'Scripts', 'rocket'],
  ['ports', 'Ports', 'plug'], ['tasks', 'Tasks', 'tasks'], ['snippets', 'Snippets', 'snippet'], ['context', 'Context', 'book'],
]

export function Side() {
  const dir = place.value
  const t = view.value === 'threads' ? current.value : null
  if (!dir) return null
  const pick = tool.value
  // Without a thread there are no changes to show, so the page gets the room.
  const open = panel.value && (t !== null || pick !== 'changes')
  return (
    <>
      {open && (
        <aside class="tools" aria-label="Tools">
          {pick === 'changes' && t && <Changes key={t.id} thread={t} />}
          {pick === 'files' && <FilesTool key={dir} dir={dir} />}
          {pick === 'history' && <HistoryTool key={dir} dir={dir} />}
          {pick === 'github' && <GitHubTool />}
          {pick === 'scripts' && <ScriptsTool dir={dir} />}
          {pick === 'ports' && <PortsTool />}
          {pick === 'tasks' && <TasksTool />}
          {pick === 'snippets' && <SnippetsTool />}
          {pick === 'context' && <ContextTool key={dir} dir={dir} />}
        </aside>
      )}
      <div class="rail" role="toolbar" aria-orientation="vertical" aria-label="Tools">
        {tools.filter(x => t || x[0] !== 'changes').map(([id, name, icon]) => (
          <button key={id} class="ghost" title={id === 'changes' ? `${name} (${chord('changes')})` : name} aria-label={name} aria-pressed={open && pick === id} onClick={() => { if (open && pick === id) panel.value = false; else { tool.value = id; panel.value = true } }}><Icon name={icon} /></button>
        ))}
      </div>
    </>
  )
}

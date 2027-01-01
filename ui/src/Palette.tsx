import { useEffect, useRef, useState } from 'preact/hooks'
import { checkpoint, digest, exportThread, popOut, quitAll, remove, resume, stop } from './actions'
import { compare, races } from './Compare'
import { call } from './heddle'
import { Icon, type IconName, Mark } from './icons'
import { restItems } from './Rest'
import { allThreads, attempt, composing, current, describe, keysHelp, onStage, opening, palette, panel, prefs, project, projects, setPref, show, tell, tool, view, zen } from './state'
import { told } from './strings'

interface Item { key: string; name: string; note?: string; icon?: IconName; agent?: string; run: () => void }

export function Palette() {
  const box = useRef<HTMLDialogElement>(null)
  const [text, setText] = useState('')
  const [at, setAt] = useState(0)
  const [hits, setHits] = useState<{ id: number; line: string }[]>([])

  useEffect(() => box.current!.showModal(), [])
  useEffect(() => {
    setAt(0)
    if (text.trim().length < 2) return setHits([])
    let stale = false
    const wait = setTimeout(() => {
      call<typeof hits>('find', { text }).then(h => !stale && setHits(h)).catch(() => {})
    }, 120)
    return () => {
      stale = true
      clearTimeout(wait)
    }
  }, [text])

  const t = current.value
  const live = allThreads.value.filter(x => x.status === 'live' && x.agent !== 'shell')
  const asked = live.filter(x => x.mood === 'asking')
  const open = (id: string) => () => { tool.value = id; panel.value = true }
  const actions: Item[] = [
    ...asked.map(x => ({ key: `ask${x.id}`, name: `Answer ${x.title}`, note: 'Needs you', icon: 'bell' as const, run: () => show(x.id) })),
    ...(project.value ? [{ key: 'new', name: 'New thread', icon: 'edit' as const, run: () => (composing.value = {}) }] : []),
    ...(live.length > 1 ? [{ key: 'all', name: 'Show running threads side by side', note: live.length > 4 ? 'First 4' : undefined, icon: 'grid' as const, run: () => { onStage.value = live.slice(0, 4).map(x => x.id); view.value = 'threads'; show(live[0].id) } }] : []),
    ...(t?.status === 'live' ? [{ key: 'stop', name: `Stop ${t.title}`, icon: 'stop' as const, run: () => void stop(t) }] : []),
    ...(t?.status === 'ended' ? [{ key: 'resume', name: `Continue ${t.title}`, icon: 'play' as const, run: () => void resume(t) }] : []),
    ...(t?.branch && t.status !== 'merged' ? [{ key: 'save', name: 'Save checkpoint', note: t.title, icon: 'bookmark' as const, run: () => void checkpoint(t) }] : []),
    ...(t ? [{ key: 'window', name: `Open ${t.title} in its own window`, icon: 'window' as const, run: () => void popOut(t) }, { key: 'export', name: 'Save this thread as Markdown', note: t.title, icon: 'download' as const, run: () => void exportThread(t) }, { key: 'remove', name: `Remove ${t.title}`, icon: 'trash' as const, run: () => remove(t) }] : []),
    ...(t ? restItems(t) : []).map(i => ({ key: i.key, name: `${i.name.replace('…', '')} ${t!.title}`, icon: i.icon, run: i.run })),
    ...races().map(list => ({ key: `race${list[0].id}`, name: `Compare ${list.length} answers to ${list[0].title}`, icon: 'compare' as const, run: () => compare(list[0]) })),
    { key: 'hear', name: prefs.value.hear ? 'Stop listening to the loom' : 'Listen to the loom', note: 'Strings hum while agents work', icon: 'music', run: () => setPref('hear', !prefs.value.hear) },
    { key: 'board', name: 'Go to Agents', icon: 'grid', run: () => (view.value = 'board') },
    { key: 'loom', name: 'Go to the loom', icon: 'loom', run: () => (view.value = 'loom') },
    { key: 'usage', name: 'Go to Usage', note: 'Limits and cost', icon: 'chart', run: () => (view.value = 'usage') },
    { key: 'settings', name: 'Go to Settings', icon: 'settings', run: () => (view.value = 'settings') },
    { key: 'files', name: 'Show files', icon: 'files', run: open('files') },
    { key: 'changes', name: 'Show changes', icon: 'diff', run: open('changes') },
    { key: 'history', name: 'Show commit history', icon: 'history', run: open('history') },
    { key: 'github', name: 'Show pull requests and issues', icon: 'pull', run: open('github') },
    { key: 'zen', name: zen.value ? 'Leave zen mode' : 'Zen mode', note: 'Hide everything but the threads', icon: 'zen', run: () => (zen.value = !zen.value) },
    ...(project.value ? [{ key: 'digest', name: 'Copy a digest of this project', icon: 'book' as const, run: () => void digest(project.value!.path) }] : []),
    { key: 'open', name: 'Open a repository', icon: 'folder', run: () => (opening.value = true) },
    { key: 'keys', name: 'Keyboard shortcuts', icon: 'command', run: () => (keysHelp.value = true) },
    { key: 'quit', name: 'Quit and stop every agent', icon: 'x', run: quitAll },
  ]
  const words = text.trim().toLowerCase()
  const match = (s: string) => words.split(/\s+/).every(w => s.toLowerCase().includes(w))
  const groups: [string, Item[]][] = [
    ['Threads', words ? allThreads.value.filter(x => match(`${x.title} ${x.task}`)).map(x => ({ key: `t${x.id}`, name: x.title, note: `${projects.value.find(p => p.path === x.project)?.name}, ${describe(x).toLowerCase()}`, agent: x.agent, run: () => show(x.id) })) : []],
    ['Actions', actions.filter(a => match(a.name))],
    ['In agent output', hits.map((h, i) => ({ key: `h${i}`, name: h.line, note: allThreads.value.find(x => x.id === h.id)?.title, icon: 'terminal' as const, run: () => show(h.id) }))],
    ['Send', words && live.length ? [{
      key: 'say', icon: 'up' as const, name: `Tell ${live.length === 1 ? live[0].title : `all ${live.length} running agents`}: ${text.trim()}`,
      run: () => void attempt(call<{ sent: number; later: number }>('say', { ids: live.map(x => x.id), text }).then(r => tell(told(r.sent, r.later)))),
    }] : []],
  ]
  const flat = groups.flatMap(g => g[1])
  const pick = (item?: Item) => {
    if (!item) return
    palette.value = false
    // After this dialog has closed and given focus back.
    setTimeout(item.run)
  }

  return (
    <dialog ref={box} class="sheet palette" aria-label="Find" onClose={() => (palette.value = false)} onClick={e => e.target === box.current && box.current?.close()}>
      <div class="top"><Icon name="search" size={18} /><input
        autofocus
        value={text}
        placeholder="Find a thread, an action or anything an agent printed"
        role="combobox" aria-expanded="true" aria-controls="found" aria-activedescendant={flat[at] ? `f-${flat[at].key}` : undefined}
        onInput={e => setText(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') setAt(Math.min(flat.length - 1, at + 1))
          else if (e.key === 'ArrowUp') setAt(Math.max(0, at - 1))
          else if (e.key === 'Enter') pick(flat[at])
          else return
          e.preventDefault()
        }}
      /><kbd>Esc</kbd></div>
      <div id="found" role="listbox">
        {groups.filter(g => g[1].length).map(([name, items]) => (
          <div role="group" aria-label={name} key={name}>
            <h3>{name}</h3>
            {items.map(item => {
              const i = flat.indexOf(item)
              return (
                <div
                  role="option" id={`f-${item.key}`} key={item.key} class="option" aria-selected={i === at}
                  ref={el => { if (el && i === at) el.scrollIntoView({ block: 'nearest' }) }}
                  onPointerMove={() => i !== at && setAt(i)}
                  onClick={() => pick(item)}
                >
                  {item.agent ? <Mark agent={item.agent} size={26} /> : <span class="tile-icon"><Icon name={item.icon ?? 'right'} size={15} /></span>}
                  <span class="clip grow">{item.name}</span>
                  {item.note && <small>{item.note}</small>}
                </div>
              )
            })}
          </div>
        ))}
        {!flat.length && <p class="hint">Nothing matches.</p>}
      </div>
    </dialog>
  )
}

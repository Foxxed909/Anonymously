import { useEffect, useRef } from 'preact/hooks'
import { popOut } from './actions'
import { chord, mac, until } from './bits'
import { Asks, Board } from './Board'
import { Compose } from './Compose'
import { Home, OpenDialog } from './Home'
import { Icon } from './icons'
import { type Action, actions, combo, find } from './keys'
import { Compare } from './Compare'
import { LoomPage } from './Loom'
import { Mercury } from './Mercury'
import { Weave } from './motion'
import { Palette } from './Palette'
import { Pane } from './Pane'
import { Snooze } from './Rest'
import { Settings, settingsPage } from './Settings'
import { Side } from './Side'
import { Sidebar } from './Sidebar'
import {
  agentName, allThreads, asking, attempt, choosingKeys, composing, current, focused, keysHelp, lined, limitNames, limits, needy, notice, onStage, online, opening, palette, panel, prefs, project, ready, seeking, show, sidebar, snoozing, solo, threads, tool, version, view, wallpaper, zen,
} from './state'
import { Usage } from './Usage'

const run: Record<Action, () => void> = {
  find: () => (palette.value = !palette.value),
  new: () => { if (project.value) composing.value = {} },
  open: () => (opening.value = true),
  changes: () => {
    if (panel.value && tool.value === 'changes') panel.value = false
    else {
      tool.value = 'changes'
      panel.value = true
    }
  },
  sidebar: () => (sidebar.value = !sidebar.value),
  next: () => { if (needy.value.length) show((needy.value.find(t => t.id !== focused.value) ?? needy.value[0]).id) },
  window: () => { if (view.value === 'threads' && current.value) void popOut(current.value) },
  zen: () => (zen.value = !zen.value),
  search: () => {
    const t = view.value === 'threads' ? current.value : null
    if (t && (t.agent === 'claude' || t.agent === 'codex')) seeking.value = seeking.value === t.id ? null : t.id
    else palette.value = !solo
  },
}

function shortcuts(e: KeyboardEvent) {
  const pressed = choosingKeys.value ? null : combo(e)
  if (!pressed) return
  const nth = /^Alt\+(Shift\+)?([1-9])$/.exec(pressed)
  if (nth) {
    const t = lined.value[+nth[2] - 1]
    if (!t || solo) return
    show(t.id, !!nth[1])
  } else {
    const action = find(pressed, prefs.value.keys, mac)
    // A window for one thread has only that thread and its tools.
    if (!action || (solo && action !== 'changes' && action !== 'zen' && action !== 'search')) return
    if (action !== 'find' && document.querySelector('dialog[open]')) return
    run[action]()
  }
  e.preventDefault()
  e.stopPropagation()
}

function Confirm() {
  const box = useRef<HTMLDialogElement>(null)
  const ask = asking.value
  useEffect(() => {
    if (ask) box.current?.showModal()
    else box.current?.close()
  }, [ask])
  return (
    <dialog ref={box} class="sheet confirm" onClose={() => (asking.value = null)} aria-labelledby="confirm-title">
      {ask && (
        <>
          <h2 id="confirm-title">{ask.title}</h2>
          <p>{ask.body}</p>
          <div class="row end">
            {/* First in order, so Enter never confirms by accident. */}
            <button onClick={() => (asking.value = null)}>Cancel</button>
            <button class="primary" onClick={() => { asking.value = null; void attempt(ask.run()) }}>{ask.yes}</button>
          </div>
        </>
      )}
    </dialog>
  )
}

function Keys() {
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => box.current!.showModal(), [])
  const list: [string, string][] = [
    ...actions.map(([id, what]): [string, string] => [chord(id), what]), [`${mac ? '⌥' : 'Alt+'}1–9`, 'Go to a thread of this project'], [`${mac ? '⌥⇧' : 'Alt+Shift+'}1–9`, 'Show it beside the others'],
    ['Enter', 'Send, or queue while the agent works'], ['Shift+Enter', 'New line'], ['/side', 'Ask in a side chat, without disturbing the agent'], ['Esc', 'Cancel dictation'],
  ]
  return (
    <dialog ref={box} class="sheet small" aria-labelledby="keys" onClose={() => (keysHelp.value = false)} onClick={e => e.target === box.current && box.current?.close()}>
      <header><Icon name="command" size={18} /><div><h2 id="keys">Keyboard shortcuts</h2></div></header>
      <dl class="keys">{list.map(([k, what]) => <div key={k}><dt>{what}</dt><dd><kbd>{k}</kbd></dd></div>)}</dl>
      <div class="row end"><button onClick={() => { settingsPage.value = 'keys'; view.value = 'settings'; box.current?.close() }}>Change shortcuts</button><button onClick={() => box.current?.close()}>Close</button></div>
    </dialog>
  )
}

function Top() {
  const t = view.value === 'threads' ? current.value : null
  const names = { home: project.value?.name ?? 'Welcome', threads: project.value?.name ?? '', board: 'Agents', compare: 'Face-off', loom: `${project.value?.name ?? ''} on the loom`, usage: 'Usage', settings: 'Settings' }
  // The limit closest to running out, whoever it belongs to.
  const tight = Object.entries(limits.value).flatMap(([who, l]) => Object.entries(l.windows).map(([name, w]) => ({ who, name, ...w }))).filter(w => w.resets * 1000 > Date.now()).sort((a, b) => b.used - a.used)[0]
  return (
    <header class="top">
      <button class="ghost" title={`Sidebar (${chord('sidebar')})`} aria-label="Sidebar" aria-pressed={sidebar.value} onClick={() => (sidebar.value = !sidebar.value)}><Icon name="sidebar" /></button>
      <b>{names[view.value]}</b>
      {t && onStage.value.length > 1 && <small>{onStage.value.length} threads side by side</small>}
      <span class="grow" />
      {!online.value && <span class="chip still bad" role="status">Reconnecting…</span>}
      {tight && <button class="chip meter" title={`${agentName(tight.who.split('/')[0])}, ${limitNames[tight.name] ?? tight.name} limit. Resets in ${until(tight.resets * 1000)}`} onClick={() => (view.value = 'usage')}><i style={{ '--used': `${Math.min(100, tight.used)}%` }} data-level={tight.used >= 90 ? 'high' : tight.used >= 70 ? 'mid' : 'low'} />{Math.round(tight.used)}%</button>}
      {needy.value.length > 0 && <button class="chip alarm" title={chord('next')} onClick={() => show((needy.value.find(x => x.id !== focused.value) ?? needy.value[0]).id)}><Icon name="bell" size={13} /><span class="clip">{needy.value.length === 1 ? needy.value[0].title : `${needy.value.length} need you`}</span></button>}
      <button class="ghost" title="Tools" aria-label="Tools" aria-pressed={panel.value} onClick={() => (panel.value = !panel.value)}><Icon name="panel" /></button>
    </header>
  )
}

export function App() {
  useEffect(() => {
    addEventListener('keydown', shortcuts, true)
    return () => removeEventListener('keydown', shortcuts, true)
  }, [])
  if (!ready.value) return <p class="waiting" role="status">Connecting to the core. If this stays, close the window and open Anonymously again.</p>
  const stage = onStage.value.map(id => allThreads.value.find(t => t.id === id)).filter(t => t !== undefined)
  const v = view.value
  if (solo && !stage.length) return <p class="waiting" role="status">This thread was removed. You can close the window.</p>
  const tools = (v === 'home' && project.value) || v === 'threads' || (v === 'loom' && version.value !== null)
  return (
    <>
      <div class="shell" data-zen={zen.value || undefined} data-solo={solo ? true : undefined} data-wall={wallpaper.value ? true : undefined} style={wallpaper.value ? { '--wall': `url("${wallpaper.value}")`, '--veil': `${100 - prefs.value.veil}%` } : undefined}>
        {prefs.value.theme === 'mercury' && !wallpaper.value && <Mercury kind="pool" />}
        {sidebar.value && !zen.value && !solo && <Sidebar />}
        <div class="main">
          {!zen.value && !solo && <Top />}
          {!solo && <Asks />}
          <main data-view={v}>
            {v === 'home' && <Home />}
            {v === 'board' && <Board />}
            {v === 'loom' && (threads.value.length ? <LoomPage /> : <Home />)}
            {v === 'compare' && <Compare />}
            {v === 'usage' && <Usage />}
            {v === 'settings' && <Settings />}
            {v === 'threads' && <section class="stage" data-count={stage.length} aria-label="Terminals">{stage.map(t => <Pane key={t.id} thread={t} alone={stage.length === 1} />)}</section>}
            {tools && !zen.value && <Side />}
          </main>
        </div>
      </div>
      {zen.value && <button class="leave" onClick={() => (zen.value = false)}>Leave zen mode</button>}
      {composing.value && <Compose />}
      {opening.value && <OpenDialog />}
      {palette.value && <Palette />}
      {snoozing.value !== null && <Snooze key={snoozing.value} />}
      {keysHelp.value && <Keys />}
      <Confirm />
      <Weave />
      {notice.value && <div title="Dismiss" onClick={() => (notice.value = null)} class={notice.value.bad ? 'notice bad' : 'notice'} role={notice.value.bad ? 'alert' : 'status'}><Icon name={notice.value.bad ? 'warn' : 'check'} size={15} />{notice.value.text}</div>}
    </>
  )
}

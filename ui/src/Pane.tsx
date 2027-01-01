import { FitAddon } from '@xterm/addon-fit'
import { type ITheme, Terminal } from '@xterm/xterm'
import { useEffect, useRef, useState } from 'preact/hooks'
import { askAside, checkpoint, exportThread, popOut, press, queue, remove, rename, resume, stop } from './actions'
import { AttachButton, AttachedList, useFiles } from './attach'
import { chord, Empty, Menu, Mic, Pulse, Ring, short, State, until } from './bits'
import { Chat } from './Chat'
import { compare } from './Compare'
import { Choices } from './Compose'
import { watchPull } from './Pull'
import { restItems, settle, wake } from './Rest'
import { useDraft } from './drafts'
import { attach, call, detach, resize, type } from './heddle'
import { Icon, Mark } from './icons'
import { Glide } from './motion'
import { agentName, agents, attempt, allThreads, dye, focused, handed, online, type Picked, prefs, seeking, show, solo, tell, type Thread } from './state'
import { aside, rivals, withFiles } from './strings'

const base: ITheme = {
  black: '#191b34', red: '#f58476', green: '#6fcf9f', yellow: '#e8b85a', blue: '#7db8f7', magenta: '#d79af0', cyan: '#6fd0d6', white: '#d9dcf5',
  brightBlack: '#8187b3', brightRed: '#ffa79b', brightGreen: '#97e6bd', brightYellow: '#ffd68a', brightBlue: '#a9d2ff', brightMagenta: '#ecc0ff', brightCyan: '#9deaf0', brightWhite: '#ffffff',
}
const paper: ITheme = {
  black: '#23253d', red: '#b3362a', green: '#14704b', yellow: '#855700', blue: '#1c62ad', magenta: '#85389c', cyan: '#0f6a75', white: '#5a5e7c',
  brightBlack: '#666b8b', brightRed: '#c9402f', brightGreen: '#0f7a55', brightYellow: '#946200', brightBlue: '#1f6fc0', brightMagenta: '#96409f', brightCyan: '#107682', brightWhite: '#23253d',
}
function colours(): ITheme {
  const css = getComputedStyle(document.documentElement)
  const get = (name: string) => css.getPropertyValue(name).trim()
  const back = get('--term')
  return { ...(prefs.value.theme === 'paper' ? paper : base), background: back, foreground: get('--ink'), cursor: '#e8b85a', cursorAccent: back, selectionBackground: get('--select') }
}

function Screen({ thread, old }: { thread: Thread; old?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const pty = thread.pty
  const live = thread.status === 'live'
  const term = useRef<Terminal | null>(null)
  const fitter = useRef<FitAddon | null>(null)

  useEffect(() => {
    let gone = false
    const t = new Terminal({
      theme: colours(), fontFamily: '"Recursive Mono", ui-monospace, Menlo, Consolas, "DejaVu Sans Mono", monospace',
      fontSize: prefs.peek().fontSize, lineHeight: 1.25, scrollback: 5000, cursorBlink: false, macOptionIsMeta: true, disableStdin: !live,
    })
    term.current = t
    const fit = new FitAddon()
    fitter.current = fit
    t.loadAddon(fit)
    t.attachCustomKeyEventHandler(e => {
      if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.code === 'KeyC' && t.hasSelection()) {
        void navigator.clipboard.writeText(t.getSelection()).then(() => tell('Copied'))
        e.preventDefault()
        return false
      }
      return true
    })
    // Replies the terminal makes to replayed queries must not reach the program.
    let replaying = true
    if (pty !== null) {
      t.onData(data => !replaying && type(pty, data))
      t.onResize(({ cols, rows }) => resize(pty, cols, rows))
    }
    const watch = new ResizeObserver(() => box.current?.offsetWidth && fit.fit())
    void document.fonts.load('13px "Recursive Mono"').finally(() => {
      if (gone) return
      t.open(box.current!)
      fit.fit()
      watch.observe(box.current!)
      if (old || pty === null) {
        call<string>('thread.output', { id: thread.id }).then(text => t.write(text)).catch(e => t.write(`${e.message}\r\n`))
        return
      }
      resize(pty, t.cols, t.rows)
      attach(pty, (data, done) => t.write(data, done))
        .catch(() => t.write('The output of this run is no longer kept.\r\n'))
        .finally(() => setTimeout(() => (replaying = false), 250))
      if (focused.peek() === thread.id && !document.querySelector('dialog[open]')) t.focus()
    })
    return () => {
      gone = true
      term.current = null
      watch.disconnect()
      if (pty !== null && !old) detach(pty)
      t.dispose()
    }
  }, [pty])

  useEffect(() => {
    if (term.current) term.current.options.disableStdin = !live
  }, [live])
  useEffect(() => {
    if (!term.current) return
    term.current.options.theme = colours()
    term.current.options.fontSize = prefs.value.fontSize
    if (term.current.element) fitter.current?.fit()
  }, [prefs.value.theme, prefs.value.fontSize])
  useEffect(() => {
    if (focused.value === thread.id && !document.querySelector('dialog[open]')) term.current?.focus()
  }, [focused.value])

  return <div class="screen" ref={box} onFocusCapture={() => focused.value !== thread.id && show(thread.id)} />
}

/** What it wants permission for, with the two answers that matter. */
function Wants({ t, look }: { t: Thread; look: () => void }) {
  return (
    <div class="wants" role="alert">
      <Icon name="bell" size={18} />
      <div class="grow">
        <b>{t.wants ? `Wants to use ${t.wants.tool}` : 'Needs your answer'}</b>
        {t.wants?.detail && <pre>{t.wants.detail}</pre>}
      </div>
      {t.wants && <button onClick={() => press(t, '\x1b')}>Deny</button>}
      {t.wants && <button class="primary" onClick={() => press(t, '1')}>Allow once</button>}
      {!t.wants && <button class="primary" onClick={look}>Answer in the terminal</button>}
    </div>
  )
}

function Handoff({ t, close }: { t: Thread; close: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const usable = agents.value.filter(a => a.found && a.task)
  const [to, setTo] = useState((usable.find(a => a.id !== t.agent) ?? usable[0])?.id ?? '')
  const [picked, setPicked] = useState<Picked>({})
  const [account, setAccount] = useState<string | null>(null)
  useEffect(() => box.current!.showModal(), [])
  const same = to === t.agent && to === 'claude'
  return (
    <dialog ref={box} class="sheet small" aria-labelledby="hand" onClose={close}>
      <header><Icon name="swap" size={18} /><div><h2 id="hand">Hand this thread over</h2><p>{agentName(t.agent)} stops. The files and checkpoints stay.</p></div></header>
      <div class="cards">
        {usable.map(a => (
          <button key={a.id} aria-pressed={to === a.id} onClick={() => { setTo(a.id); setPicked({}); setAccount(null) }}><Mark agent={a.id} />{a.name}</button>
        ))}
      </div>
      <div class="row wrap"><Choices agent={to} picked={picked} set={setPicked} account={account} setAccount={setAccount} /></div>
      <p class="hint">{same ? 'The whole conversation moves with it.' : 'It gets the task, your latest messages, the last reply and the list of changed files.'}</p>
      <div class="row end">
        <button onClick={close}>Cancel</button>
        <button
          class="primary" disabled={!to || (same && account === t.account && JSON.stringify(picked) === JSON.stringify(t.options))}
          onClick={() => {
            close()
            void attempt(call('thread.handoff', { id: t.id, agent: to, options: picked, account }).then(() => true), `${agentName(to)} is taking over`)
          }}
        >Hand over to {agentName(to)}</button>
      </div>
    </dialog>
  )
}

/** A message that waits its turn. It can be changed, sent at once or taken back. */
function Waiting({ t, q }: { t: Thread; q: Thread['queue'][number] }) {
  const [text, setText] = useState<string | null>(null)
  const change = (what: string, more = {}) => attempt(call(what, { id: t.id, message: q.id, ...more }).then(() => true))
  const save = async () => {
    if (text === null) return
    // Stays open if it did not work, so your words are not lost.
    if (text.trim() === q.text || (await change('thread.reword', { text }))) setText(null)
  }
  if (text !== null) {
    return (
      <div class="queued editing">
        <textarea
          rows={Math.min(6, text.split('\n').length + 1)} value={text} aria-label="Change the waiting message" ref={el => { if (el && !el.dataset.met) { el.dataset.met = 'yes'; el.focus() } }}
          onInput={e => setText(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.key === 'Escape') setText(null)
            else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) void save()
            else return
            e.preventDefault()
            e.stopPropagation()
          }}
        />
        <button type="button" onClick={() => setText(null)}>Cancel</button>
        <button type="button" class="primary" disabled={!text.trim()} onClick={save}>Save</button>
      </div>
    )
  }
  return (
    <div class="queued">
      <Icon name="clock" size={13} /><span class="clip grow" title={q.text}>{q.text}</span>
      {q.after > Date.now() && <small>in {until(q.after)}</small>}
      <button type="button" class="ghost" aria-label="Send now" title={t.status === 'live' ? 'Send now, without waiting' : 'Continue the thread and send this'} onClick={() => change('thread.send')}><Icon name="up" size={13} /></button>
      <button type="button" class="ghost" aria-label="Change this message" title="Change" onClick={() => setText(q.text)}><Icon name="edit" size={13} /></button>
      <button type="button" class="ghost" aria-label="Remove from queue" title="Remove from queue" onClick={() => change('thread.unqueue')}><Icon name="x" size={13} /></button>
    </div>
  )
}

function Composer({ t, hand }: { t: Thread; hand: () => void }) {
  const [text, setText] = useDraft(`${t.id}`)
  const files = useFiles()
  const sending = useRef(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const live = t.status === 'live'
  const { tokens, window: size, model, effort, cost } = t.info ?? {}
  const send = async () => {
    if ((!text.trim() && !files.files.length) || files.busy || sending.current) return
    const question = aside(text)
    if (question === '') return tell('Write your question after /side', true)
    sending.current = true
    // Cleared at once, so that what you type meanwhile is the next message.
    const [words, along] = [text, files.files]
    setText('')
    files.set([])
    const sent = question !== null ? await askAside(t, withFiles(question, along.map(f => f.path))) : (live || (await attempt(resumeFirst(t)))) && (await queue(t, withFiles(words, along.map(f => f.path))))
    if (!sent) {
      setText(now => (now ? `${words}\n${now}` : words))
      files.set(now => [...along, ...now])
    }
    sending.current = false
  }
  // Words from another place, such as a side chat.
  useEffect(() => {
    if (handed.value?.id !== t.id) return
    const { text: more } = handed.value
    handed.value = null
    setText(now => (!now ? more : more.startsWith('/side') ? more : `${now}\n${more}`))
    setTimeout(() => field.current?.focus())
  }, [handed.value])
  useEffect(() => {
    const el = field.current!
    el.style.height = 'auto'
    el.style.height = `${Math.min(220, el.scrollHeight)}px`
  }, [text])
  const mode = agents.value.find(a => a.id === t.agent)?.choices.find(c => c.id === 'mode')
  return (
    <form class="composer" {...files.catches} onSubmit={e => { e.preventDefault(); void send() }}>
      {t.queue.map(q => <Waiting key={q.id} t={t} q={q} />)}
      <AttachedList to={files} />
      <textarea
        ref={field} rows={1} value={text} aria-label={`Message ${t.title}`}
        placeholder={t.mood === 'working' && live ? 'Send this once it is done…' : live ? 'Reply, or ask for the next change' : 'Continue where it stopped'}
        onInput={e => setText(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
          e.preventDefault()
          void send()
        }}
      />
      <div class="row">
        <button type="button" class="chip" title="Change the model, account or agent" onClick={hand}>
          <Mark agent={t.agent} size={18} />{model ?? t.options.model ?? agentName(t.agent)}{(effort ?? t.options.effort) && <small>{effort ?? t.options.effort}</small>}
        </button>
        {t.options.mode && <span class="chip still">{mode?.values.find(v => v[0] === t.options.mode)?.[1] ?? t.options.mode}</span>}
        {tokens !== undefined && tokens !== null && size ? (
          <span class="chip still" title={`${tokens.toLocaleString()} of ${size.toLocaleString()} tokens of context in use`}><Ring share={tokens / size} />{short(tokens)}<small>of {short(size)}</small></span>
        ) : null}
        {cost ? <span class="chip still" title="What this conversation would cost at API prices">${cost.toFixed(2)}</span> : null}
        <span class="grow" />
        {prefs.value.snippets.length > 0 && <Menu up align="right" className="ghost" title="Insert a snippet" label={<Icon name="snippet" />} items={prefs.value.snippets.map((s, i) => ({ key: `${i}`, name: s.name, run: () => setText(text ? `${text}\n${s.text}` : s.text) }))} />}
        <AttachButton to={files} />
        <Mic add={more => setText(now => (now ? `${now} ${more}` : more))} />
        {live && t.mood === 'working' && <button type="button" class="round" title="Interrupt (Esc)" aria-label="Interrupt" onClick={() => press(t, '\x1b')}><Icon name="stop" size={13} /></button>}
        <button class="round primary" disabled={!text.trim() && !files.files.length} title={live && t.mood === 'working' ? 'Queue' : 'Send'} aria-label={live && t.mood === 'working' ? 'Queue' : 'Send'}><Icon name="up" size={16} /></button>
      </div>
    </form>
  )
}
const resumeFirst = (t: Thread) => call('thread.resume', { id: t.id }).then(() => true)

function Limited({ t, hand }: { t: Thread; hand: () => void }) {
  const at = t.limited || 0
  const planned = t.queue.some(q => q.after > Date.now())
  return (
    <div class="wants limited" role="alert">
      <Icon name="gauge" size={18} />
      <div class="grow"><b>This account reached a usage limit</b><p>{at > Date.now() ? `It resets in ${until(at)}.${planned ? ' The thread continues by itself after that, as long as this computer is on.' : ''}` : 'Hand the thread to another agent or account, or try again later.'}</p></div>
      {at > Date.now() && !planned && <button onClick={() => queue(t, 'Continue where you left off.', at + 60_000)}>Continue then</button>}
      <button class="primary" onClick={hand}>Hand over</button>
    </div>
  )
}

/** The agent has not started, because the set-up did not finish. */
function Unprepared({ t }: { t: Thread }) {
  return (
    <div class="wants" role="alert">
      <Icon name="warn" size={18} />
      <div class="grow"><b>The set-up did not finish</b><p>{agentName(t.agent)} has not started. What went wrong is in the terminal.</p></div>
      <button onClick={() => resume(t)}>Start without it</button>
      <button class="primary" onClick={() => attempt(call('thread.setup', { id: t.id }))}>Run it again</button>
    </div>
  )
}

function Resting({ t }: { t: Thread }) {
  const away = t.settled !== null
  return <p class="setup" role="status"><Icon name={away ? 'check' : 'clock'} size={13} /><span class="grow">{away ? 'Settled. Send a message to take it up again.' : t.snoozed ? `Snoozed for another ${until(t.snoozed)}.` : 'Snoozed until it needs you.'}</span><button class="link" onClick={() => (away ? settle(t, false) : wake(t))}>{away ? 'Bring back' : 'Wake'}</button></p>
}

export function Pane({ thread: t, alone }: { thread: Thread; alone: boolean }) {
  const talks = t.agent === 'claude' || t.agent === 'codex'
  const [picked, setMode] = useState<'chat' | 'terminal'>(() => (talks ? (localStorage.getItem('mode') as 'chat') ?? 'chat' : 'terminal'))
  const [hand, setHand] = useState(false)
  const live = t.status === 'live'
  // Until the agent runs there is only the output of the set-up to see.
  const early = Boolean(t.preparing) || (t.fresh && t.status === 'ended')
  const mode = early ? 'terminal' : picked
  const agent = agents.value.find(a => a.id === t.agent)
  const rivalry = rivals(allThreads.value, t)
  const pick = (m: 'chat' | 'terminal') => {
    setMode(m)
    localStorage.setItem('mode', m)
  }
  useEffect(() => void (!talks && setMode('terminal')), [talks])
  useEffect(() => { if (seeking.value === t.id && talks) setMode('chat') }, [seeking.value])
  // Questions its transcript does not show have to be answered in the terminal.
  const stuck = live && t.mood === 'asking'
  return (
    <article class="pane" data-focused={(!alone && focused.value === t.id) || undefined} style={{ '--tint': `var(--dye-${dye(t.id)})` }}>
      <div class="bar">
        <button class="title" onClick={() => show(t.id)}>
          <Mark agent={t.agent} mood={live ? t.mood : t.status} />
          <span><b>{t.title}</b><small>{t.side !== null ? <><Icon name="chat" size={11} />Side chat of {allThreads.value.find(x => x.id === t.side)?.title ?? 'a removed thread'}</> : t.branch ? <><Icon name="branch" size={11} />{t.branch}</> : 'In your checkout'}{t.conductor && ', conductor'}{t.account && `, ${t.account}`}{t.past.length > 0 && `, taken over from ${agentName(t.past.at(-1)!)}`}</small></span>
        </button>
        <span class="grow" />
        {live && <Pulse t={t} width={64} />}
        <State t={t} />
        {talks && !early && (
          <div class="segments" role="group" aria-label="View">
            <Glide of="[aria-pressed='true']" />
            <button aria-pressed={mode === 'chat'} title="Conversation" aria-label="Conversation" onClick={() => pick('chat')}><Icon name="chat" size={15} /></button>
            <button aria-pressed={mode === 'terminal'} title="Terminal" aria-label="Terminal" onClick={() => pick('terminal')}><Icon name="terminal" size={15} /></button>
          </div>
        )}
        {rivalry.length > 0 && !solo && <button class="chip" title={`${rivalry.length} agents have this task. See their answers side by side`} onClick={() => compare(t)}><Icon name="compare" size={13} />{rivalry.length}<span class="wide">answers</span></button>}
        {t.status === 'ended' && !early && <button title={agent?.resume ? 'Continue' : 'Start again'} aria-label={agent?.resume ? 'Continue' : 'Start again'} onClick={() => resume(t)}><Icon name="play" size={13} /><span class="wide">{agent?.resume ? 'Continue' : 'Start again'}</span></button>}
        <Menu
          className="ghost" align="right" title={`More for ${t.title}`} label={<Icon name="more" />}
          items={[
            ...(live ? [{ key: 'stop', name: 'Stop the agent', icon: 'stop' as const, run: () => void stop(t) }] : []),
            ...(agent?.task && t.side === null ? [{ key: 'side', name: 'Ask in a side chat', note: 'Or write /side and a question', icon: 'comment' as const, run: () => (handed.value = { id: t.id, text: '/side ' }) }] : []),
            ...(t.status !== 'merged' && agent?.task ? [{ key: 'hand', name: 'Hand over…', note: 'Another agent, model or account', icon: 'swap' as const, run: () => setHand(true) }] : []),
            ...(t.branch && t.status !== 'merged' ? [{ key: 'save', name: 'Save checkpoint', icon: 'bookmark' as const, run: () => void checkpoint(t) }] : []),
            ...(t.branch && t.status !== 'merged' ? [{ key: 'watch', name: t.pull?.watched ? 'Stop watching the pull request' : 'Watch its pull request', note: t.pull?.watched ? undefined : 'The agent fixes failing checks and conflicts', icon: 'pull' as const, run: () => void watchPull(t, !t.pull?.watched) }] : []),
            ...(solo ? [] : [...restItems(t),
              { key: 'window', name: 'Open in its own window', note: chord('window'), icon: 'window' as const, run: () => void popOut(t) },
              { key: 'name', name: 'Rename…', icon: 'edit' as const, run: () => rename(t) },
            ]),
            ...(talks ? [{ key: 'search', name: 'Find in this conversation', note: chord('search'), icon: 'search' as const, run: () => (seeking.value = t.id) }] : []),
            { key: 'export', name: 'Save as Markdown', icon: 'download', run: () => void exportThread(t) },
            { key: 'remove', name: 'Remove…', icon: 'trash', bad: true, run: () => remove(t) },
          ]}
        />
        {!alone && <button class="ghost" aria-label={`Hide ${t.title}`} title="Hide" onClick={() => show(t.id, true)}><Icon name="x" /></button>}
      </div>
      {!online.value ? <Empty icon="plug" title="Reconnecting to the core…" /> : mode === 'chat' && talks ? <Chat key={t.id} thread={t} failed={() => setMode('terminal')} /> : <Screen key={t.pty ?? 'old'} thread={t} />}
      {(t.snoozed !== null || t.settled !== null) && <Resting t={t} />}
      {t.preparing && <p class="setup" role="status"><Icon name="wrench" size={13} /><span class="clip">Setting up with <code>{t.preparing}</code>. {agentName(t.agent)} starts after that.</span></p>}
      {early && !t.preparing && <Unprepared t={t} />}
      {t.limited !== null && t.limited !== undefined && <Limited t={t} hand={() => setHand(true)} />}
      {stuck && mode === 'chat' && <Wants t={t} look={() => pick('terminal')} />}
      {agent?.task && t.status !== 'merged' && !(early && !live) && (mode === 'chat' || !live || early || t.queue.length > 0) && <Composer t={t} hand={() => setHand(true)} />}
      {hand && <Handoff t={t} close={() => setHand(false)} />}
    </article>
  )
}

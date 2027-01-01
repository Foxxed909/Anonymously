import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { copy } from './actions'
import { Sent } from './attach'
import { Empty } from './bits'
import { call } from './heddle'
import { Icon, type IconName } from './icons'
import { Code, Markdown } from './markdown'
import { Seek } from './Seek'
import { attempt, handed, online, onStage, seeking, show, tell, type Thread } from './state'
import { type Item, ownItems, splitFiles, turns } from './strings'

interface Page { has: boolean; items: Item[]; next: number; cut?: boolean }

const icons: Record<string, IconName> = { Bash: 'terminal', shell: 'terminal', exec_command: 'terminal', Read: 'file', Edit: 'edit', Write: 'edit', MultiEdit: 'edit', apply_patch: 'edit', Grep: 'search', Glob: 'search', WebFetch: 'external', WebSearch: 'search', Task: 'users', Agent: 'users', TodoWrite: 'tasks' }

function Tool({ item, result }: { item: Item; result?: Item }) {
  const bad = result && !result.ok
  const file = item.edit && item.detail
  return (
    <details class="tool" data-bad={bad || undefined}>
      <summary>
        <Icon name={icons[item.name!] ?? 'wrench'} size={14} />
        <b>{item.name}</b>
        <span class="clip">{file ? file.split('/').slice(-2).join('/') : item.detail?.split('\n')[0]}</span>
        {!result && <i class="spin" aria-label="Running" />}
        {bad && <Icon name="warn" size={13} />}
      </summary>
      {item.edit ? (
        <pre class="edit">
          {item.edit[0] && item.edit[0].split('\n').map((l, i) => <div class="del" key={`a${i}`}><Code text={l} /></div>)}
          {item.edit[1].split('\n').map((l, i) => <div class="add" key={`b${i}`}><Code text={l} /></div>)}
        </pre>
      ) : item.detail && item.detail.includes('\n') && <pre>{item.detail}</pre>}
      {result?.text && <pre class="out">{result.text}</pre>}
    </details>
  )
}

function You({ text }: { text: string }) {
  const [words, paths] = splitFiles(text)
  return <div class="you"><Markdown text={words} />{paths.length > 0 && <Sent paths={paths} />}</div>
}

function Work({ items, live }: { items: Item[]; live: boolean }) {
  const [open, setOpen] = useState(false)
  const results = new Map(items.filter(i => i.kind === 'result').map(i => [i.id, i]))
  const steps = items.filter(i => i.kind === 'tool' || i.kind === 'thought')
  const files = new Set(steps.filter(s => s.edit).map(s => s.detail))
  const first = items.find(i => i.at)?.at
  const last = items.findLast(i => i.at)?.at
  const seconds = first && last ? Math.round((Date.parse(last) - Date.parse(first)) / 1000) : 0
  const shown = open ? steps : live ? steps.slice(-3) : []
  if (!steps.length) return null
  return (
    <div class="work" data-live={live || undefined}>
      <button class="fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="right" size={14} />
        {live ? 'Working' : 'Worked'}{seconds > 2 && ` for ${seconds >= 60 ? `${Math.floor(seconds / 60)}m ` : ''}${seconds % 60}s`}
        <small>{steps.length} {steps.length === 1 ? 'step' : 'steps'}{files.size > 0 && `, ${files.size} ${files.size === 1 ? 'file' : 'files'} edited`}</small>
      </button>
      {shown.map((s, i) => s.kind === 'thought'
        ? <details class="tool" key={i}><summary><Icon name="brain" size={14} /><b>Thought</b><span class="clip">{s.text!.split('\n')[0]}</span></summary><div class="thought"><Markdown text={s.text!} /></div></details>
        : <Tool key={s.id ?? i} item={s} result={results.get(s.id)} />)}
    </div>
  )
}

/** The agent's transcript as a conversation, followed while it grows. */
export function Chat({ thread: t, failed }: { thread: Thread; failed: () => void }) {
  const [page, setPage] = useState<Page | null>(null)
  const held = useRef<Page>({ has: false, items: [], next: 0 })
  const box = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const busy = useRef(false)
  // Goes up when another transcript takes over, so late replies about the old one are dropped.
  const era = useRef(0)

  const look = async () => {
    if (busy.current || !online.value) return
    busy.current = true
    const mine = era.current
    try {
      const p = await call<Page>('thread.chat', { id: t.id, at: held.current.next })
      if (mine !== era.current) return
      const same = p.next >= held.current.next
      if (p.items.length || !held.current.has || !same) {
        held.current = { ...p, cut: held.current.cut || p.cut, items: same ? [...held.current.items, ...p.items] : p.items }
        setPage(held.current)
      } else held.current.next = p.next
    } catch (e) {
      tell((e as Error).message, true)
    } finally {
      if (mine === era.current) busy.current = false
    }
  }
  useEffect(() => {
    era.current++
    busy.current = false
    held.current = { has: false, items: [], next: 0 }
    pinned.current = true
    void look()
  }, [t.agent, t.account])
  useEffect(() => {
    void look()
    if (t.status !== 'live') return
    const timer = setInterval(look, t.mood === 'working' ? 900 : 2500)
    return () => clearInterval(timer)
  }, [t.mood, t.status, online.value])
  useLayoutEffect(() => {
    if (pinned.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [page, t.wants, t.mood])

  // One that stopped before saying anything explains itself in the terminal.
  useEffect(() => {
    if (page && !page.items.length && t.status === 'ended' && t.code) failed()
  }, [page, t.status])
  // Stay at the end when cards appear below and take some of the height.
  useEffect(() => {
    if (!box.current) return
    const size = new ResizeObserver(() => pinned.current && box.current && (box.current.scrollTop = box.current.scrollHeight))
    size.observe(box.current)
    return () => size.disconnect()
  }, [!page])

  if (!page) return <div class="chat" />
  const list = turns(t.side === null ? page.items : ownItems(page.items, t.task))
  const seeks = seeking.value === t.id
  return (
    <>
    {seeks && <Seek within={box} changed={page} />}
    <div class="chat" ref={box} tabIndex={0} role="log" aria-label="Conversation" onScroll={e => (pinned.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 60)}>
      <div class="talk">
        {!list.length && <Empty icon="chat" title="Nothing said yet">The conversation appears here once the agent answers. Sign-in and first-run questions are in the terminal.</Empty>}
        {page.cut && <p class="hint">This is a long conversation. Only the recent part is shown.</p>}
        {list.map((turn, i) => {
          const lastTurn = i === list.length - 1
          return (
            <section class="turn" key={i}>
              {turn.you && <You text={turn.you.text!} />}
              {turn.parts.map((p, n) => {
                if (p.kind === 'work') return <Work key={n} items={p.items} live={lastTurn && n === turn.parts.length - 1 && t.status === 'live' && t.mood === 'working'} />
                if (p.item.kind === 'note') return <p key={n} class="note">{p.item.text}</p>
                return (
                  <div class="said" key={n}>
                    <Markdown text={p.item.text!} />
                    <div class="acts">
                      <button class="ghost" title="Copy" aria-label="Copy" onClick={() => copy(p.item.text!)}><Icon name="copy" size={13} /></button>
                      <button class="ghost" title="Read aloud" aria-label="Read aloud" onClick={() => attempt(call('speak', { text: p.item.text!.replace(/[`*#]/g, '') }))}><Icon name="speak" size={13} /></button>
                      {t.side === null
                        ? <button class="ghost" title="Ask about this in a side chat" aria-label="Ask about this in a side chat" onClick={() => (handed.value = { id: t.id, text: `/side About “${(getSelection()?.toString().trim() || p.item.text!).replace(/\s+/g, ' ').slice(0, 300)}”: ` })}><Icon name="comment" size={13} /></button>
                        : <button class="ghost" title="Add to the main thread" aria-label="Add to the main thread" onClick={() => { handed.value = { id: t.side!, text: `From a side chat about “${t.title}”:\n${p.item.text!}\n` }; show(t.side!, !onStage.value.includes(t.side!)) }}><Icon name="merge" size={13} /></button>}
                    </div>
                  </div>
                )
              })}
            </section>
          )
        })}
        {t.status === 'live' && t.mood === 'working' && <div class="thinking" role="status"><span /><span /><span /><span /><span class="sr">Working</span></div>}
      </div>
    </div>
    </>
  )
}

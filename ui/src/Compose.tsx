import { useEffect, useId, useRef, useState } from 'preact/hooks'
import { AttachButton, AttachedList, useFiles } from './attach'
import { Menu, type MenuItem, Mic, mac } from './bits'
import { useDraft } from './drafts'
import { call } from './heddle'
import { Icon, Mark } from './icons'
import { accounts, agents, attempt, composing, type Crew, limitOf, type Member, type Picked, prefs, project, setPref, show, tell, type Thread, view } from './state'
import { settingsPage } from './Settings'
import { withFiles } from './strings'

const builtIn = (first: string): Crew[] => [
  { name: 'Builder and reviewer', members: [
    { agent: first, role: 'You are the builder. Make the change, keep it small, and run the tests that cover it.' },
    { agent: first, role: 'You are the reviewer. Do not edit files. Work out how this change should be done, what could go wrong and which tests are needed, and write that down as a checklist.' },
  ] },
  { name: 'Three takes', members: [{ agent: first, count: 3 }] },
]

const saved = (): Record<string, Member> => {
  try {
    return JSON.parse(localStorage.getItem('last') ?? '{}')
  } catch {
    return {}
  }
}

/** Offers a set-up command for new worktrees. Nothing runs before you say yes to the exact words. */
function SetupOffer({ dir }: { dir: string }) {
  const [found, setFound] = useState<{ repo: string | null; guess: string | null } | null>(null)
  const own = prefs.value.setup
  const key = `setup:${dir}`
  const [refused, refuse] = useState(() => localStorage.getItem(key))
  useEffect(() => {
    let stale = false
    void call<typeof found>('setups', { dir }).then(f => !stale && setFound(f)).catch(() => {})
    return () => void (stale = true)
  }, [dir])
  if (own[dir]) return <p class="hint setup-line"><Icon name="wrench" size={13} /><span>Each new worktree first runs <code>{own[dir]}</code></span><button type="button" class="link" onClick={() => { settingsPage.value = 'agents'; composing.value = null; view.value = 'settings' }}>Change</button></p>
  const run = found?.repo ?? found?.guess
  if (!run || refused === run) return null
  return (
    <div class="setup-offer" role="group" aria-label="Set-up for new worktrees">
      <Icon name="wrench" size={15} />
      <div class="grow"><b>Run this in every new worktree?</b><pre>{run}</pre><small>{found!.repo ? 'This repository asks for it. It runs on your computer with your permissions, so read it first.' : 'New worktrees come without installed packages. This would install them before the agent starts.'}</small></div>
      <button type="button" onClick={() => { localStorage.setItem(key, run); refuse(run) }}>No</button>
      <button type="button" onClick={() => setPref('setup', { ...own, [dir]: run })}>Yes, run it</button>
    </div>
  )
}

/** Menus for one agent's model, effort, permissions and account. */
export function Choices({ agent: id, picked, set, account, setAccount, up }: {
  agent: string; picked: Picked; set: (p: Picked) => void; account?: string | null; setAccount?: (a: string | null) => void; up?: boolean
}) {
  const agent = agents.value.find(a => a.id === id)
  const own = accounts.value.filter(a => a[0] === id)
  return (
    <>
      {agent?.choices.map(c => {
        const now = picked[c.id] ?? ''
        const items: MenuItem[] = [['', `Default`] as [string, string], ...c.values].map(([v, name]) => ({ key: v, name, on: now === v, run: () => set({ ...picked, [c.id]: v }) }))
        return (
          <Menu
            key={c.id} up={up} title={`${c.name} for ${agent.name}`} items={[c.name, ...items]}
            label={<>{now ? c.values.find(v => v[0] === now)?.[1] ?? now : c.name}<Icon name="down" size={12} /></>}
            free={c.free ? { value: c.values.some(v => v[0] === now) ? '' : now, hint: 'Or type a model name', set: v => set({ ...picked, [c.id]: v }) } : undefined}
          />
        )
      })}
      {setAccount && own.length > 0 && (
        <Menu
          up={up} title={`Account for ${agent?.name}`} label={<><Icon name="user" size={13} />{account ?? 'Default'}<Icon name="down" size={12} /></>}
          items={['Account', ...[null, ...own.map(a => a[1])].map(name => {
            const used = Math.max(0, ...Object.values(limitOf(id, name)?.windows ?? {}).map(w => w.used))
            return { key: name ?? '', name: name ?? 'Default', note: used ? `${Math.round(used)}% used` : undefined, on: (account ?? null) === name, run: () => setAccount(name) }
          })]}
        />
      )}
    </>
  )
}

export function Compose({ inline = false }: { inline?: boolean }) {
  const box = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const id = useId()
  const usable = agents.value.filter(a => a.found)
  const missing = agents.value.filter(a => !a.found)
  const [members, setMembers] = useState<Member[]>(() => {
    const last = localStorage.getItem('agent')
    const pick = usable.find(a => a.id === last) ?? usable[0]
    return pick ? [{ agent: pick.id, count: 1, options: saved()[pick.id]?.options }] : []
  })
  const [who, setWho] = useState<Record<string, string | null>>({})
  const [task, setTask] = useDraft(`new${inline ? '' : ' form'}:${project.value?.path}`, inline ? undefined : composing.value?.task)
  const files = useFiles()
  const [isolate, setIsolate] = useState(true)
  const [busy, setBusy] = useState(false)
  const [repoCrew, setRepoCrew] = useState<Crew | null>(null)
  const total = members.reduce((n, m) => n + (m.count ?? 1), 0)

  useEffect(() => {
    if (!inline) box.current!.showModal()
    field.current?.focus()
  }, [])
  useEffect(() => {
    void call<Crew | null>('crew.repo', { dir: project.value!.path }).then(c => setRepoCrew(c && Array.isArray(c.members) ? c : null)).catch(e => tell(e.message, true))
  }, [project.value?.path])

  const change = (at: number, next: Partial<Member>) => setMembers(members.map((m, i) => (i === at ? { ...m, ...next } : m)))
  const count = (at: number, by: number) => {
    const n = (members[at].count ?? 1) + by
    if (n < 1) setMembers(members.filter((_, i) => i !== at))
    else change(at, { count: Math.min(6, n) })
  }
  const crews = [...prefs.value.crews, ...(repoCrew ? [{ ...repoCrew, name: `${repoCrew.name ?? 'Crew'} (from this repository)` }] : []), ...builtIn(usable.find(a => a.task)?.id ?? 'claude')]

  const go = async (conductor = false) => {
    if (!total || busy || files.busy) return
    setBusy(true)
    const words = withFiles(task, files.files.map(f => f.path))
    const made: Thread[] = []
    for (const m of conductor ? members.slice(0, 1) : members) {
      for (let i = 0; i < (conductor ? 1 : m.count ?? 1); i++) {
        const t = await attempt(call<Thread>('thread.create', {
          project: project.value!.path, task: words, agent: m.agent, isolate: isolate && !conductor, options: m.options ?? {}, role: m.role ?? '', account: who[m.agent] ?? null, conductor,
        }))
        if (t) made.push(t)
      }
    }
    setBusy(false)
    if (!made.length) return
    localStorage.setItem('agent', made[0].agent)
    localStorage.setItem('last', JSON.stringify({ ...saved(), ...Object.fromEntries(members.map(m => [m.agent, { options: m.options }])) }))
    setTask('')
    composing.value = null
    made.slice(0, 4).forEach((t, i) => show(t.id, i > 0))
    show(made[0].id)
  }

  const conduct = usable.some(a => a.id === members[0]?.agent && a.task)
  const form = (
    <form
      class="compose" {...files.catches}
      onSubmit={e => {
        e.preventDefault()
        void go()
      }}
    >
      <label class={inline ? 'sr' : 'ask'} for={id}>What needs doing?</label>
      <textarea
        id={id} ref={field} rows={inline ? 3 : 5} value={task}
        placeholder={`Describe a change to ${project.value?.name}, or leave this empty to just start an agent`}
        onInput={e => setTask(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            void go()
          }
        }}
      />
      <AttachedList to={files} />
      <div class="crew" role="group" aria-label="Who works on it">
        {members.map((m, i) => (
          <div class="who" key={`${m.agent}${i}`}>
            <Mark agent={m.agent} size={26} />
            <b>{agents.value.find(a => a.id === m.agent)?.name ?? m.agent}</b>
            {m.role && <span class="hint clip" title={m.role}>{m.role}</span>}
            <Choices agent={m.agent} picked={m.options ?? {}} set={options => change(i, { options })} account={who[m.agent]} setAccount={a => setWho({ ...who, [m.agent]: a })} />
            <span class="grow" />
            <span class="count">
              <button type="button" class="ghost" aria-label={`Fewer ${m.agent}`} onClick={() => count(i, -1)}><Icon name="minus" size={13} /></button>
              <output>{m.count ?? 1}</output>
              <button type="button" class="ghost" aria-label={`More ${m.agent}`} onClick={() => count(i, 1)}><Icon name="plus" size={13} /></button>
            </span>
          </div>
        ))}
      </div>
      <div class="row wrap">
        <Menu
          title="Add an agent" label={<><Icon name="plus" size={14} />Agent</>}
          items={[...usable.map(a => ({ key: a.id, name: a.name, run: () => setMembers([...members, { agent: a.id, count: 1, options: saved()[a.id]?.options }]) })), ...(missing.length ? [`Not installed: ${missing.map(a => a.name).join(', ')}`] : [])]}
        />
        <Menu
          title="Use a crew" label={<><Icon name="users" size={14} />Crew</>}
          items={[
            ...crews.map((c, i) => ({ key: `${i}`, name: c.name, note: c.members.map(m => `${m.count && m.count > 1 ? `${m.count}× ` : ''}${m.agent}`).join(', '), run: () => setMembers(c.members.map(m => ({ ...m, count: Math.min(6, Math.max(1, m.count ?? 1)) }))) })),
            ...(members.length ? [{ key: 'save', name: 'Save this crew', icon: 'save' as const, run: () => {
              const name = `Crew ${prefs.value.crews.length + 1}`
              setPref('crews', [...prefs.value.crews, { name, members }])
              tell(`Saved as ${name}. Rename it under Settings, Agents`)
            } }] : []),
          ]}
        />
        <label class="chip toggle" title={isolate ? 'Threads cannot overwrite each other, and you can go back to any checkpoint' : 'Agents edit your checkout directly. No checkpoints, nothing to merge'}>
          <input type="checkbox" checked={isolate} onChange={e => setIsolate(e.currentTarget.checked)} />
          <Icon name="branch" size={14} />{isolate ? 'Own worktree each' : 'In your checkout'}
        </label>
        <AttachButton to={files} />
        <Mic add={text => setTask(now => (now ? `${now} ${text}` : text))} />
        <span class="row go">
        {conduct && <button type="button" disabled={busy} title="One agent splits this up, starts others and reports back. You approve each step." onClick={() => void go(true)}><Icon name="sparkles" size={15} />Conduct</button>}
        <button class="primary" disabled={!total || busy} title={`${mac ? '⌘' : 'Ctrl'}+Enter`}>
          {busy ? 'Starting…' : total > 1 ? `Start ${total} threads` : 'Start thread'}<Icon name="up" size={15} />
        </button>
        </span>
      </div>
      {isolate && <SetupOffer key={project.value!.path} dir={project.value!.path} />}
      {!usable.some(a => a.task) && <p class="hint">No agent is installed yet. Install Claude Code, Codex, Gemini CLI or OpenCode, then reopen the app.</p>}
      {task.trim() && members.some(m => m.agent === 'shell') && <p class="hint">A shell starts empty. The task is only used as its name.</p>}
    </form>
  )
  return inline ? form : (
    <dialog ref={box} class="sheet" aria-label="New thread" onClose={() => (composing.value = null)}>
      <header><Icon name="edit" size={18} /><div><h2>New thread</h2><p>Each agent works on its own copy of {project.value?.name}</p></div><span class="grow" /><button class="ghost" title="Cancel" aria-label="Cancel" onClick={() => (composing.value = null)}><Icon name="x" /></button></header>
      {form}
    </dialog>
  )
}

import { signal } from '@preact/signals'
import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useState } from 'preact/hooks'
import { shrink } from './attach'
import { chord, mac, useCall } from './bits'
import { call } from './heddle'
import { Icon, type IconName, Mark } from './icons'
import { type Action, actions, combo, refuse, standard } from './keys'
import { Glide, reveal } from './motion'
import { accounts, agents, asking, askUpdate, attempt, chime, choosingKeys, type Prefs, prefs, project, projects, setPref, show, tell, type Thread, update } from './state'

export const settingsPage = signal('looks')
const pages: [string, string, IconName][] = [
  ['looks', 'Appearance', 'palette'], ['agents', 'Agents', 'terminal'], ['keys', 'Shortcuts', 'command'], ['accounts', 'Accounts', 'user'], ['limits', 'Limits', 'gauge'], ['voice', 'Voice', 'mic'], ['notify', 'Alerts and power', 'bell'],
]

function Row({ name, note, children }: { name: string; note?: ComponentChildren; children: ComponentChildren }) {
  return <div class="setting"><div class="words"><b>{name}</b>{note && <small>{note}</small>}</div><div class="control">{children}</div></div>
}
function Switch({ of, label }: { of: 'notify' | 'sound' | 'hear' | 'speakAsks' | 'keepAwake' | 'conductorTrusted' | 'autoContinue' | 'updates'; label: string }) {
  return <input type="checkbox" role="switch" aria-label={label} checked={prefs.value[of]} onChange={e => setPref(of, e.currentTarget.checked)} />
}
function Pick<K extends keyof Prefs>({ of, options, label }: { of: K; label: string; options: [Prefs[K], string][] }) {
  return <div class="segments" role="group" aria-label={label}><Glide of="[aria-pressed='true']" />{options.map(([v, name]) => <button key={name} aria-pressed={prefs.value[of] === v} onClick={() => setPref(of, v)}>{name}</button>)}</div>
}

function Looks() {
  return (
    <>
      <Row name="Theme">
        <div class="themes">
          {([['mercury', 'Liquid metal'], ['indigo', 'Indigo'], ['ink', 'Ink'], ['moss', 'Moss'], ['paper', 'Paper']] as const).map(([id, name]) => (
            <button key={id} data-theme={id} aria-pressed={prefs.value.theme === id} onClick={e => reveal(e, () => setPref('theme', id))}><i><em /><em /><em /></i>{name}</button>
          ))}
        </div>
      </Row>
      <Row name="Accent" note="By thread, the whole window takes on the colour of the thread you are in">
        <div class="tints">
          <button class="chip" aria-pressed={prefs.value.tint === 'thread'} onClick={() => setPref('tint', 'thread')}>By thread</button>
          {['Coral', 'Iris', 'Jade', 'Saffron', 'Rose', 'Sky'].map((name, i) => <button key={i} class="dot" style={{ background: `var(--dye-${i})` }} title={name} aria-label={name} aria-pressed={prefs.value.tint === i} onClick={() => setPref('tint', i)} />)}
        </div>
      </Row>
      <Row name="Wallpaper" note={prefs.value.wallpaper ? 'It shows behind the whole window' : 'A picture of yours behind the window. It stays on this computer'}>
        <label class="file"><Icon name="image" />{prefs.value.wallpaper ? 'Change' : 'Choose a picture'}<input class="sr" type="file" accept="image/*" onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (file) void attempt(hang(file)) }} /></label>
        {prefs.value.wallpaper > 0 && <button class="ghost" title="Remove the wallpaper" aria-label="Remove the wallpaper" onClick={() => attempt(call('wallpaper.set', { text: '' }))}><Icon name="trash" /></button>}
      </Row>
      {prefs.value.wallpaper > 0 && <Row name="Show through" note="How much of the picture you see behind the panels"><Pick of="veil" label="Show through" options={[[0, 'Edges only'], [15, 'A little'], [30, 'Some'], [50, 'A lot']]} /></Row>}
      <Row name="Motion" note="Calm also applies by itself on battery, and when your system asks for less motion"><Pick of="motion" label="Motion" options={[['full', 'Full'], ['calm', 'Calm']]} /></Row>
      <Row name="Density"><Pick of="density" label="Density" options={[['roomy', 'Roomy'], ['compact', 'Compact']]} /></Row>
      <Row name="Corners"><Pick of="corners" label="Corners" options={[['soft', 'Soft'], ['square', 'Square']]} /></Row>
      <Row name="Terminal text size"><Pick of="fontSize" label="Terminal text size" options={[[11, '11'], [12, '12'], [13, '13'], [14, '14'], [16, '16']]} /></Row>
    </>
  )
}

/** Made smaller first: a photo straight from a phone is far bigger than any window. */
async function hang(file: File) {
  await call('wallpaper.set', { text: await shrink(file, 2200) })
}

function Keys() {
  const [action, setAction] = useState<Action | null>(null)
  const [why, setWhy] = useState('')
  const own = prefs.value.keys
  // At once, so that not even the first key reaches the shortcuts.
  useLayoutEffect(() => {
    if (!action) return
    choosingKeys.value = true
    const stop = () => setAction(null)
    const listen = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') return stop()
      const pressed = combo(e)
      if (!pressed) return
      const no = refuse(action, pressed, own, mac)
      if (no) return setWhy(no)
      setPref('keys', { ...own, [action]: pressed })
      stop()
    }
    addEventListener('keydown', listen, true)
    addEventListener('blur', stop)
    return () => {
      choosingKeys.value = false
      removeEventListener('keydown', listen, true)
      removeEventListener('blur', stop)
    }
  }, [action, own])
  const reset = (id: Action) => {
    const { [id]: _, ...rest } = own
    const no = refuse(id, standard(id, mac), rest, mac)
    if (no) tell(no, true)
    else setPref('keys', rest)
  }
  return (
    <>
      {actions.map(([id, name]) => (
        <Row key={id} name={name} note={action === id ? <span role="status">{why || 'Press the keys you want, or Esc to keep it as it is'}</span> : undefined}>
          {own[id] && action !== id && <button class="ghost" title="Back to the standard shortcut" aria-label={`Reset ${name}`} onClick={() => reset(id)}><Icon name="back" size={14} /></button>}
          <button class="shortcut" aria-label={`Change the shortcut for ${name}, now ${chord(id)}`} aria-pressed={action === id} onClick={() => { setWhy(''); setAction(action === id ? null : id) }} onBlur={() => action === id && setAction(null)}>{action === id ? 'Press keys…' : <kbd>{chord(id)}</kbd>}</button>
        </Row>
      ))}
      <p class="hint">{mac ? '⌥' : 'Alt+'}1 to 9 always go to a thread, with Shift beside the others.</p>
    </>
  )
}

/** The command each project runs in a new worktree. */
function SetupRows() {
  const own = prefs.value.setup
  const list = projects.value.filter(p => p.path in own || p.path === project.value?.path)
  const set = (path: string, run: string) => {
    const { [path]: _, ...rest } = own
    setPref('setup', { ...rest, ...(run.trim() ? { [path]: run.trim() } : {}) })
  }
  return (
    <>
      <p class="hint">A command that runs in every new worktree before the agent starts, such as one that installs packages.</p>
      {list.map(p => (
        <Row key={p.path} name={p.name}>
          <input aria-label={`Set-up command for ${p.name}`} placeholder="None" spellcheck={false} defaultValue={own[p.path] ?? ''} key={own[p.path]} onChange={e => set(p.path, e.currentTarget.value)} />
        </Row>
      ))}
    </>
  )
}

function AgentsPage() {
  return (
    <>
      {agents.value.map(a => <Row key={a.id} name={a.name} note={a.choices.map(c => c.name).join(', ') || undefined}><Mark agent={a.id} />{a.found ? 'Installed' : <span class="hint">Not on your PATH</span>}</Row>)}
      <p class="hint">Add your own agents in agents.json in the data folder. Run “anonymously doctor” in a terminal to see where that is.</p>
      <h2>New worktrees</h2>
      <SetupRows />
      <h2>Conductor</h2>
      <Row name="Let conductors act without asking" note="Otherwise you approve every thread a conductor starts and every message it sends"><Switch of="conductorTrusted" label="Let conductors act without asking" /></Row>
      <h2>Crews</h2>
      {!prefs.value.crews.length && <p class="hint">Put a crew together in the New thread form and save it there. A repository can bring its own in .anonymously/crew.json.</p>}
      {prefs.value.crews.map((c, i) => (
        <Row key={i} name="" note={c.members.map(m => `${m.count && m.count > 1 ? `${m.count}× ` : ''}${m.agent}${m.options?.model ? ` ${m.options.model}` : ''}`).join(', ')}>
          <input aria-label="Name of the crew" value={c.name} onChange={e => setPref('crews', prefs.value.crews.map((x, n) => (n === i ? { ...x, name: e.currentTarget.value || x.name } : x)))} />
          <button class="ghost" aria-label={`Delete ${c.name}`} title="Delete" onClick={() => setPref('crews', prefs.value.crews.filter((_, n) => n !== i))}><Icon name="trash" /></button>
        </Row>
      ))}
    </>
  )
}

function AccountsPage() {
  const [names, setNames] = useState<Record<string, string>>({})
  const update = (work: Promise<[string, string][]>) => attempt(work.then(list => (accounts.value = list)))
  return (
    <>
      <p class="hint">Keep separate sign-ins for work and personal use. Each account has its own folder, and the agent stores its sign-in there itself. Anonymously never reads it.</p>
      {agents.value.filter(a => a.accounts).map(a => (
        <section key={a.id}>
          <h2>{a.name}</h2>
          <Row name="Default" note="The sign-in you already use in your own terminal"><Mark agent={a.id} /></Row>
          {accounts.value.filter(x => x[0] === a.id).map(([, name]) => (
            <Row key={name} name={name}>
              <button disabled={!a.found || !project.value} title={project.value ? '' : 'Open a repository first'} onClick={() => attempt(call<Thread>('thread.create', { project: project.value!.path, task: '', agent: a.id, account: name }).then(t => { localStorage.setItem('mode', 'terminal'); show(t.id) }))}>Open to sign in</button>
              <button class="ghost" aria-label={`Remove ${name}`} title="Remove" onClick={() => (asking.value = {
                title: `Remove the account “${name}”?`, body: `Its folder is deleted: the sign-in, settings and every ${a.name} conversation kept in it.`, yes: 'Delete account folder',
                run: () => call<[string, string][]>('account.remove', { agent: a.id, name }).then(list => (accounts.value = list)),
              })}><Icon name="trash" /></button>
            </Row>
          ))}
          <form class="row" onSubmit={e => { e.preventDefault(); if (names[a.id]?.trim()) void update(call('account.add', { agent: a.id, name: names[a.id] })).then(() => setNames({ ...names, [a.id]: '' })) }}>
            <input aria-label={`New ${a.name} account`} placeholder="Name, such as work" value={names[a.id] ?? ''} onInput={e => setNames({ ...names, [a.id]: e.currentTarget.value })} /><button>Add account</button>
          </form>
        </section>
      ))}
    </>
  )
}

function Limits() {
  return (
    <>
      <Row name="Warn me at" note="Once for each limit, when an account passes this"><Pick of="guardWarn" label="Warn me at" options={[[50, '50%'], [70, '70%'], [80, '80%'], [90, '90%'], [101, 'Never']]} /></Row>
      <Row name="Do not start work above" note="Threads already running are left alone"><Pick of="guardStop" label="Do not start work above" options={[[0, 'Off'], [80, '80%'], [90, '90%'], [95, '95%']]} /></Row>
      <Row name="Continue by itself after a limit resets" note="Every thread that hits a limit goes on then, even if the app was closed meanwhile. That uses up more of the new limit"><Switch of="autoContinue" label="Continue by itself after a limit resets" /></Row>
      <p class="hint">When a thread does hit a limit, you can also hand it to another agent or account, or choose this for that one thread.</p>
    </>
  )
}

function Voice() {
  const [state, error, again] = useCall<{ recorder: string | null; whisper: string | null; model: string | null; speaker: string | null; models: string }>('voice.state', {}, [prefs.value.voiceModel])
  const have = (what: string | null | undefined, missing: string) => (what ? <span class="clip">{what}</span> : <span class="hint">{missing}</span>)
  return (
    <>
      <p class="hint">Dictation runs on this computer with whisper.cpp. No audio leaves it.</p>
      {error && <p class="error">{error}</p>}
      <Row name="Recorder">{have(state?.recorder, 'Install arecord, sox or ffmpeg')}</Row>
      <Row name="whisper.cpp">{have(state?.whisper, 'Install whisper-cli on your PATH')}</Row>
      <Row name="Model" note={state && !state.model ? `Put a ggml-*.bin model in ${state.models}, or give its path` : state?.model}>
        <input aria-label="Path of the Whisper model" placeholder="Found automatically" value={prefs.value.voiceModel} onChange={e => setPref('voiceModel', e.currentTarget.value.trim())} /><button onClick={again}>Check again</button>
      </Row>
      <Row name="Reading aloud">{have(state?.speaker, 'Install speech-dispatcher or espeak-ng')}</Row>
    </>
  )
}

function Alerts() {
  useEffect(() => void askUpdate(), [prefs.value.updates])
  return (
    <>
      <Row name="Desktop notifications" note="When an agent is done or needs you while you look at something else"><Switch of="notify" label="Desktop notifications" /></Row>
      <Row name="Pluck a note when an agent needs you" note="Each thread has its own pitch"><button class="ghost" aria-label="Listen" title="Listen" onClick={() => chime(1)}><Icon name="play" size={14} /></button><Switch of="sound" label="Pluck a note when an agent needs you" /></Row>
      <Row name="Listen to the loom" note="A string hums while its agent works, goes slack when it needs you, and resolves when it is merged"><Switch of="hear" label="Listen to the loom" /></Row>
      <Row name="Say which agent it is"><Switch of="speakAsks" label="Say which agent it is" /></Row>
      <Row name="Keep the computer awake while agents work" note="The screen can still turn off"><Switch of="keepAwake" label="Keep the computer awake while agents work" /></Row>
      <Row name="Tell me about new versions" note={`You have ${update.value.version}. Asks GitHub about twice a day for the latest version, and sends nothing about you`}><Switch of="updates" label="Tell me about new versions" /></Row>
    </>
  )
}

export function Settings() {
  const page = settingsPage.value
  const Body = { looks: Looks, agents: AgentsPage, keys: Keys, accounts: AccountsPage, limits: Limits, voice: Voice, notify: Alerts }[page]!
  return (
    <div class="page settings">
      <nav aria-label="Settings"><Glide of="[aria-current]" /><h1>Settings</h1>{pages.map(([id, name, icon]) => <button key={id} aria-current={page === id ? 'page' : undefined} onClick={() => (settingsPage.value = id)}><Icon name={icon} />{name}</button>)}</nav>
      <div class="body"><h1>{pages.find(p => p[0] === page)![1]}</h1><Body /></div>
    </div>
  )
}

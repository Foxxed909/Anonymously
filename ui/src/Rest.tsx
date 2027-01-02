/** Putting threads out of sight for a while, or away as done. */
import { useEffect, useRef } from 'preact/hooks'
import { type MenuItem, until } from './bits'
import { call } from './heddle'
import { Icon } from './icons'
import { allThreads, attempt, snoozing, tell, type Thread } from './state'
import { snoozes } from './strings'

export const wake = (t: Thread) => attempt(call('thread.snooze', { id: t.id, until: null }))
export const settle = (t: Thread, yes: boolean) =>
  attempt(call('thread.settle', { id: t.id, yes }).then(() => tell(yes ? 'Settled. You find it under Settled in the sidebar' : 'Back in the list')))

/** The choices that fit how a thread rests now. A side chat goes along with its thread. */
export function restItems(t: Thread): MenuItem[] {
  if (t.side !== null) return []
  if (t.settled !== null) return [{ key: 'back', name: 'Bring back', icon: 'undo', run: () => void settle(t, false) }]
  return [
    t.snoozed !== null
      ? { key: 'wake', name: 'Wake', icon: 'bell', run: () => void wake(t) }
      : { key: 'snooze', name: 'Snooze…', icon: 'clock', run: () => (snoozing.value = t.id) },
    { key: 'settle', name: 'Settle', note: 'Put it away. Everything is kept', icon: 'check', run: () => void settle(t, true) },
  ]
}

export function Snooze() {
  const box = useRef<HTMLDialogElement>(null)
  const t = allThreads.value.find(x => x.id === snoozing.value)
  useEffect(() => box.current?.showModal(), [])
  if (!t) return null
  const go = (at: number) => {
    snoozing.value = null
    void attempt(call('thread.snooze', { id: t.id, until: at }).then(() => tell(at ? `Snoozed for ${until(at)}` : 'Snoozed until it needs you')))
  }
  const when = (at: number) => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })
  return (
    <dialog ref={box} class="sheet small" aria-labelledby="snooze" onClose={() => (snoozing.value = null)}>
      <header><Icon name="clock" size={18} /><div><h2 id="snooze">Snooze “{t.title}”</h2><p>It moves out of the way and keeps working. A question or an error brings it back early.</p></div></header>
      <div class="choices">
        {snoozes(new Date(), t.limited).map(([name, at]) => <button key={name} onClick={() => go(at)}>{name}{at > 0 && <small>{when(at)}</small>}</button>)}
      </div>
      <div class="row end"><button onClick={() => (snoozing.value = null)}>Cancel</button></div>
    </dialog>
  )
}

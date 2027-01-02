/** The pull request of a thread, and whether its agent looks after it. */
import { useEffect, useState } from 'preact/hooks'
import { call } from './heddle'
import { Icon } from './icons'
import { attempt, tell, type Thread } from './state'
import { pullState } from './strings'

export const watchPull = (t: Thread, yes: boolean) =>
  attempt(call('thread.watch', { id: t.id, yes }).then(() => tell(yes ? 'The agent now looks after the pull request' : 'No longer watching the pull request')))

export function PullLine({ t }: { t: Thread }) {
  const [busy, setBusy] = useState(false)
  const p = t.pull!
  const open = p.state === 'open'
  useEffect(() => { if (open && !p.watched) void call('thread.look', { id: t.id }).catch(() => {}) }, [t.id])
  const toggle = async () => {
    setBusy(true)
    await watchPull(t, !p.watched)
    setBusy(false)
  }
  return (
    <div class="foot pull-line" data-checks={p.conflicts ? 'failing' : p.checks}>
      <div class="row">
        <Icon name="pull" size={15} />
        <span class="grow"><a href={p.url} target="_blank" rel="noreferrer">Pull request #{p.number}</a><small title={p.failing.join(', ')}>{pullState(p)}</small></span>
        {open && t.status !== 'merged' && <button class="chip" disabled={busy} aria-pressed={p.watched} title={p.watched ? 'Stop sending the agent back to it' : 'When checks fail, files conflict or a member asks for changes, the agent is told to fix it'} onClick={toggle}>{busy ? 'Asking GitHub…' : p.watched ? 'Watching' : 'Watch'}</button>}
      </div>
      {p.error && <p class="hint">{p.error}</p>}
    </div>
  )
}

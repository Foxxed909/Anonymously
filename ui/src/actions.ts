import { call, openTab, type } from './heddle'
import { agentName, allThreads, asking, attempt, focused, onStage, projects, renaming, show, sidebar, tell, type Thread, version, view, zen } from './state'

export const stop = (t: Thread) => attempt(call('thread.stop', { id: t.id }))
export const resume = (t: Thread) => attempt(call('thread.resume', { id: t.id }).then(() => true))
/** Names are changed in the sidebar, so it has to be there. */
export function rename(t: Thread) {
  sidebar.value = true
  zen.value = false
  renaming.value = t.id
}
/** Move a thread out of this window into one of its own. */
export async function popOut(t: Thread) {
  if ('heddleWindow' in window) {
    if ((await attempt(call('thread.window', { id: t.id }).then(() => true))) !== true) return
  } else openTab(`?thread=${t.id}`)
  onStage.value = onStage.value.filter(id => id !== t.id)
  if (focused.value === t.id) focused.value = onStage.value[0] ?? null
  if (view.value === 'threads' && focused.value === null) view.value = 'home'
}
export const checkpoint = async (t: Thread) => {
  const made = await attempt(call<boolean>('thread.checkpoint', { id: t.id }))
  if (made !== undefined) tell(made ? 'Checkpoint saved' : 'Nothing changed since the last checkpoint')
}

export function remove(t: Thread) {
  const sides = allThreads.value.filter(x => x.side === t.id).length
  const loses = t.branch && t.status !== 'merged' && t.knots.length > 0
  asking.value = {
    title: `Remove “${t.title}”?`,
    body: (sides ? `${sides === 1 ? 'Its side chat goes' : `Its ${sides} side chats go`} with it. ` : '') + (t.side !== null
      ? 'The side chat ends. Files stay as they are.'
      : !t.branch
      ? 'The agent stops and the thread leaves the loom. Files in your repository stay as they are.'
      : loses
        ? 'Its changes have not been merged. The worktree, its branch and every checkpoint will be deleted.'
        : 'The worktree, its branch and its checkpoints will be deleted.'),
    yes: t.side !== null ? 'Remove side chat' : loses ? 'Delete unmerged changes' : 'Remove thread',
    run: () => call('thread.remove', { id: t.id }),
  }
}

export function merge(t: Thread, into: string) {
  asking.value = {
    title: `Merge into ${into}?`,
    body: `The agent stops, its changes are committed as “${t.title}”, and that commit is merged into ${into} in ${projects.value.find(p => p.path === t.project)?.name}. If files conflict, nothing changes.`,
    yes: `Merge into ${into}`,
    run: () => call('thread.merge', { id: t.id, into }).then(() => tell(`Merged into ${into}`)),
  }
}

/** Merge one answer and put the others to the same task away. */
export function choose(t: Thread, into: string, others: Thread[]) {
  const rest = others.filter(o => o.settled === null && o.status !== 'merged')
  asking.value = {
    title: `Merge ${agentName(t.agent)}’s answer into ${into}?`,
    body: `It is committed as “${t.title}” and merged into ${into}. If files conflict, nothing changes.${rest.length ? ` The ${rest.length === 1 ? 'other answer is' : `other ${rest.length} answers are`} settled: put away with everything they have, so you can still bring them back.` : ''}`,
    yes: `Merge into ${into}`,
    run: async () => {
      const left = await call<number>('thread.choose', { id: t.id, into, others: rest.map(o => o.id) })
      tell(left ? `Merged into ${into}. ${left} still busy ${left === 1 ? 'answer stays' : 'answers stay'} in the list` : `Merged into ${into}`)
    },
  }
}

export function undo(t: Thread, path: string) {
  asking.value = {
    title: `Undo the changes to ${path.split('/').at(-1)}?`,
    body: `${path} goes back to how it was when the thread started. A checkpoint is saved first, so you can still get the changes back.`,
    yes: 'Undo changes',
    run: () => call('thread.revert', { id: t.id, path }).then(() => tell(`Undid the changes to ${path.split('/').at(-1)}`)),
  }
}

export function goBack(t: Thread, knot: number) {
  asking.value = {
    title: `Go back to checkpoint ${knot}?`,
    body: 'Files in this worktree return to how they were then. The current state is saved as a checkpoint first, so you can come back.',
    yes: 'Go back',
    run: () =>
      call('thread.restore', { id: t.id, knot }).then(() => {
        version.value = null
        tell(`Back at checkpoint ${knot}`)
      }),
  }
}

export const queue = (t: Thread, text: string, after = 0) =>
  attempt(call<boolean>('thread.queue', { id: t.id, text, after }).then(sent => {
    if (!sent && after) tell('It will be sent when the limit resets')
    return true
  }))

/** Types a key into the agent's terminal, to answer its question. */
export const press = (t: Thread, key: string) => t.pty !== null && type(t.pty, key)

export async function copy(text: string, what = 'Copied') {
  await attempt(navigator.clipboard.writeText(text), what)
}

export const exportThread = (t: Thread) =>
  attempt(call<{ path: string }>('thread.export', { id: t.id }).then(r => tell(`Saved to ${r.path}`)))
export const digest = (dir: string) =>
  attempt(call<{ path: string; text: string }>('digest', { dir }).then(async r => {
    await navigator.clipboard.writeText(r.text).catch(() => {})
    tell(`Digest copied, and saved to ${r.path}`)
  }))

export function quitAll() {
  asking.value = {
    title: 'Stop everything?',
    body: 'Every agent in every repository stops. To keep them working, just close the window instead.',
    yes: 'Stop every agent and quit',
    run: () => call('quit'),
  }
}

/** Ask something next to a thread. Its agent carries on undisturbed. */
export const askAside = (t: Thread, text: string) =>
  attempt(call<Thread>('thread.side', { id: t.id, text }).then(made => {
    // The news of it may arrive after this answer.
    if (!allThreads.value.some(x => x.id === made.id)) allThreads.value = [...allThreads.value, made]
    show(made.id, true)
    return true
  }))

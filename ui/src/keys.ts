/** Keyboard shortcuts as text, such as `Ctrl+Shift+K` or `Meta+K`. */

export interface Pressed { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }

export const actions = [
  ['find', 'Find anything', 'K'], ['new', 'New thread', 'N'], ['open', 'Open a repository', 'O'], ['changes', 'Show or hide changes', 'D'], ['sidebar', 'Show or hide the sidebar', 'B'],
  ['next', 'Go to the next agent that needs you', 'U'], ['window', 'Open the thread in its own window', 'P'], ['zen', 'Zen mode', 'E'], ['search', 'Find in this conversation', 'F'],
] as const
export type Action = (typeof actions)[number][0]

/** What was pressed, or nothing while only modifiers are down. */
export function combo(e: Pressed): string | null {
  const key = /^(?:Key|Digit)(.)$/.exec(e.code)?.[1] ?? (/^(F\d+|Comma|Period|Slash|Semicolon|Quote|BracketLeft|BracketRight|Backslash|Minus|Equal|Space|Enter|Arrow\w+)$/.test(e.code) ? e.code : null)
  if (!key) return null
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', key].filter(Boolean).join('+')
}

export const standard = (action: Action, mac: boolean) => `${mac ? 'Meta' : 'Ctrl+Shift'}+${actions.find(a => a[0] === action)![2]}`
export const bound = (action: Action, own: Record<string, string>, mac: boolean) => own[action] ?? standard(action, mac)
export const find = (pressed: string, own: Record<string, string>, mac: boolean) => actions.find(a => bound(a[0], own, mac) === pressed)?.[0]

/** Why a shortcut cannot be used for this action, or null if it can. */
export function refuse(action: Action, pressed: string, own: Record<string, string>, mac: boolean): string | null {
  const parts = pressed.split('+')
  const key = parts.pop()!
  const has = (m: string) => parts.includes(m)
  const enough = /^F\d+$/.test(key) || (mac ? has('Meta') || (has('Ctrl') && parts.length > 1) : has('Alt') !== has('Ctrl') && (has('Alt') || has('Shift')))
  // Plain letters and Ctrl with a letter belong to the terminal, and Ctrl+Alt types characters on many keyboards.
  if (!enough) return mac ? 'Use ⌘, or ⌃ with another modifier' : 'Use Ctrl+Shift or Alt with a key, or a function key'
  if (has('Alt') && !has('Ctrl') && !has('Meta') && /^[1-9]$/.test(key)) return 'That goes to a thread'
  if (mac ? parts.join() === 'Meta' && 'CVXAZQWHM'.includes(key) : pressed === 'Ctrl+Shift+C' || pressed === 'Ctrl+Shift+V' || pressed === 'Alt+F4') return 'Your system uses that'
  const other = find(pressed, own, mac)
  return other && other !== action ? `Already used for “${actions.find(a => a[0] === other)![1]}”` : null
}

const signs: Record<string, string> = { Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Minus: '-', Equal: '=', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }
export function print(pressed: string, mac: boolean): string {
  const parts = pressed.split('+').map(p => signs[p] ?? p)
  return mac ? parts.map(p => ({ Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' })[p] ?? p).join('') : parts.join('+').replace('Meta', 'Win')
}

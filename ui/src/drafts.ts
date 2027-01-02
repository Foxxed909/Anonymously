/** Text you have not sent or saved yet. It survives switching threads and closing the window. */
import { useState } from 'preact/hooks'

const slot = (key: string) => `draft:${key}`
export const dropDraft = (key: string) => localStorage.removeItem(slot(key))

export function useDraft(key: string, first?: string): [string, (next: string | ((now: string) => string)) => void] {
  const [text, setText] = useState(() => first ?? localStorage.getItem(slot(key)) ?? '')
  return [text, next => setText(now => {
    const then = typeof next === 'function' ? next(now) : next
    try {
      if (then) localStorage.setItem(slot(key), then)
      else dropDraft(key)
    } catch { /* Storage is full. The text is still on screen. */ }
    return then
  })]
}

/** Edits to files that are not saved yet, until the window closes. */
export const edits = new Map<string, { was: string; text: string }>()

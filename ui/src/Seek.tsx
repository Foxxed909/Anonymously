import { useEffect, useRef, useState } from 'preact/hooks'
import { Icon } from './icons'
import { seeking } from './state'

/** Finds text in the conversation and marks it without touching the page's elements. */
export function Seek({ within, changed }: { within: { current: HTMLElement | null }; changed: unknown }) {
  const field = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [hits, setHits] = useState<Range[]>([])
  const [at, setAt] = useState(0)
  const marks = typeof CSS !== 'undefined' && 'highlights' in CSS

  useEffect(() => { field.current?.focus() }, [])
  useEffect(() => {
    const words = text.toLowerCase()
    const found: Range[] = []
    if (words.trim() && within.current) {
      const walk = document.createTreeWalker(within.current, NodeFilter.SHOW_TEXT)
      // Lines are split into elements by colour, so look through whole blocks.
      let block: Element | null = null
      let nodes: Text[] = []
      const search = () => {
        const all = nodes.map(n => n.data).join('')
        const place = (offset: number): [Text, number] => {
          for (const n of nodes) {
            if (offset <= n.length) return [n, offset]
            offset -= n.length
          }
          return [nodes.at(-1)!, nodes.at(-1)!.length]
        }
        for (let i = all.toLowerCase().indexOf(words); i >= 0; i = all.toLowerCase().indexOf(words, i + words.length)) {
          const range = new Range()
          range.setStart(...place(i))
          range.setEnd(...place(i + words.length))
          // Folded steps have no place on the page to go to.
          if (range.getClientRects().length) found.push(range)
        }
        nodes = []
      }
      for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
        const own = n.parentElement!.closest('p, li, h3, pre > div, pre, td, th, blockquote, summary, figcaption, div')
        if (own !== block) search()
        block = own
        nodes.push(n)
      }
      search()
    }
    setHits(found)
    setAt(now => (found.length ? Math.min(now, found.length - 1) : 0))
  }, [text, changed])
  useEffect(() => {
    const now = hits[at]
    if (now) {
      const box = within.current!
      const [a, b] = [now.getBoundingClientRect(), box.getBoundingClientRect()]
      if (a.top < b.top + 60 || a.bottom > b.bottom - 20) box.scrollBy({ top: a.top - b.top - box.clientHeight / 3 })
    }
    if (!marks) return
    CSS.highlights.set('found', new Highlight(...hits))
    CSS.highlights.set('found-now', new Highlight(...(now ? [now] : [])))
    return () => {
      CSS.highlights.delete('found')
      CSS.highlights.delete('found-now')
    }
  }, [hits, at])

  const go = (by: number) => hits.length && setAt((at + by + hits.length) % hits.length)
  return (
    <div class="seek" role="search">
      <Icon name="search" size={14} />
      <input
        ref={field} value={text} placeholder="Find in this conversation" aria-label="Find in this conversation" spellcheck={false}
        onInput={e => { setText(e.currentTarget.value); setAt(0) }}
        onKeyDown={e => {
          if (e.key === 'Enter') go(e.shiftKey ? -1 : 1)
          else if (e.key === 'Escape') seeking.value = null
          else return
          e.preventDefault()
        }}
      />
      <small role="status">{text.trim() ? (hits.length ? `${at + 1} of ${hits.length}` : 'Not found') : ''}</small>
      <button class="ghost" title="Previous (Shift+Enter)" aria-label="Previous" disabled={!hits.length} onClick={() => go(-1)}><Icon name="up" size={14} /></button>
      <button class="ghost flipped" title="Next (Enter)" aria-label="Next" disabled={!hits.length} onClick={() => go(1)}><Icon name="up" size={14} /></button>
      <button class="ghost" title="Close (Esc)" aria-label="Close" onClick={() => (seeking.value = null)}><Icon name="x" size={14} /></button>
    </div>
  )
}

/** Enough Markdown for what agents write. Builds elements, never HTML strings. */
import type { ComponentChildren } from 'preact'
import { copy } from './actions'
import { Icon } from './icons'
import { parse } from './strings'

export function inline(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = []
  const pattern = /(`+)(.+?)\1|\*\*(.+?)\*\*|(?<![\w*])\*([^*\s][^*]*?)\*(?!\w)|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s<>)]+[^\s<>).,;:])/g
  let at = 0
  for (const m of text.matchAll(pattern)) {
    if (m.index > at) out.push(text.slice(at, m.index))
    if (m[2]) out.push(<code>{m[2]}</code>)
    else if (m[3]) out.push(<b>{inline(m[3])}</b>)
    else if (m[4]) out.push(<em>{m[4]}</em>)
    else out.push(<a href={m[6] ?? m[7]} target="_blank" rel="noreferrer">{m[5] ?? m[7]}</a>)
    at = m.index + m[0].length
  }
  if (at < text.length) out.push(text.slice(at))
  return out
}

const words = /\b(?:async|await|break|case|class|const|continue|def|do|elif|else|enum|export|extends|false|fn|for|from|func|function|if|impl|import|in|interface|let|loop|match|mod|mut|new|nil|none|None|null|of|package|pub|return|self|static|struct|super|switch|this|throw|trait|true|True|False|try|type|undefined|use|var|void|while|with|yield)\b/
const tokens = new RegExp(`(//.*|(?<=^|\\s)#(?!\\[).*|/\\*.*?\\*/)|("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(${words.source})|(\\b\\d[\\w.]*\\b)|(\\b[A-Za-z_]\\w*(?=\\())`, 'g')
const kinds = ['comment', 'string', 'word', 'number', 'call']

/** Colours one line of code. Good for most languages, exact for none. */
export function Code({ text }: { text: string }) {
  if (text.length > 600) return <>{text}</>
  const out: ComponentChildren[] = []
  let at = 0
  for (const m of text.matchAll(tokens)) {
    if (m.index > at) out.push(text.slice(at, m.index))
    out.push(<i class={`t-${kinds[m.slice(1).findIndex(Boolean)]}`}>{m[0]}</i>)
    at = m.index + m[0].length
  }
  out.push(text.slice(at) || (at ? '' : ' '))
  return <>{out}</>
}

export function Markdown({ text }: { text: string }) {
  return (
    <div class="md">
      {parse(text).map((b, i) => {
        if (b.kind === 'h') return <h3 key={i} data-level={b.level}>{inline(b.text)}</h3>
        if (b.kind === 'hr') return <hr key={i} />
        if (b.kind === 'quote') return <blockquote key={i}>{inline(b.text)}</blockquote>
        if (b.kind === 'code') {
          return (
            <figure key={i}>
              <figcaption>{b.lang || 'text'}<button class="ghost" title="Copy code" aria-label="Copy code" onClick={() => copy(b.text)}><Icon name="copy" size={13} /></button></figcaption>
              <pre>{b.text.split('\n').map((l, n) => <div key={n}><Code text={l} /></div>)}</pre>
            </figure>
          )
        }
        if (b.kind === 'list') {
          const Tag = b.ordered ? 'ol' : 'ul'
          return <Tag key={i} start={b.start === 1 ? undefined : b.start}>{b.items.map((it, n) => <li key={n} style={{ marginLeft: `${it.depth * 18}px` }}>{inline(it.text.replace(/^\[([ x])\]\s/, (_, x) => (x === 'x' ? '☑ ' : '☐ ')))}</li>)}</Tag>
        }
        if (b.kind === 'table') {
          return (
            <div class="scroll" key={i}>
              <table>
                <thead><tr>{b.rows[0].map((c, n) => <th key={n}>{inline(c)}</th>)}</tr></thead>
                <tbody>{b.rows.slice(1).map((r, n) => <tr key={n}>{r.map((c, m) => <td key={m}>{inline(c)}</td>)}</tr>)}</tbody>
              </table>
            </div>
          )
        }
        return <p key={i}>{inline(b.text)}</p>
      })}
    </div>
  )
}

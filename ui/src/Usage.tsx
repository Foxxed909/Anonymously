import { useState } from 'preact/hooks'
import { ago, Empty, Ring, short, until, useCall } from './bits'
import { Icon, Mark } from './icons'
import { agentName, limitNames, limits } from './state'

interface Sum { input: number; output: number; read: number; written: number; cost: number; unpriced: number }
interface Report { days: Record<string, Sum>; models: Record<string, Sum>; projects: Record<string, Sum>; since: number }

const money = (n: number) => (n >= 100 ? `$${Math.round(n).toLocaleString()}` : `$${n.toFixed(2)}`)
const tokens = (s: Sum) => s.input + s.output + s.read + s.written

function Days({ days, count }: { days: Record<string, Sum>; count: number }) {
  const [at, setAt] = useState<number | null>(null)
  const list = Array.from({ length: count }, (_, i) => {
    const key = new Date(Date.now() - (count - 1 - i) * 86_400_000).toISOString().slice(0, 10)
    return { key, sum: days[key] as Sum | undefined }
  })
  const most = Math.max(0.01, ...list.map(d => d.sum?.cost ?? 0))
  const [w, h] = [720, 170]
  const slot = w / count
  const bar = Math.min(24, slot - 2)
  const name = (key: string) => new Date(`${key}T12:00:00`).toLocaleDateString([], { day: 'numeric', month: 'short' })
  const pick = at === null ? null : list[at]
  return (
    <div class="days">
      <svg viewBox={`0 0 ${w} ${h + 22}`} role="img" aria-label={`Cost per day over ${count} days, up to ${money(most)}`} onPointerLeave={() => setAt(null)}>
        {[0, 0.5, 1].map(y => <line key={y} x1="0" x2={w} y1={h - y * (h - 20)} y2={h - y * (h - 20)} />)}
        <text x="0" y="14">{money(most)}</text>
        {list.map((d, i) => {
          const tall = ((d.sum?.cost ?? 0) / most) * (h - 20)
          const x = i * slot + (slot - bar) / 2
          const r = Math.min(4, bar / 2, tall)
          return (
            <g key={d.key} data-on={at === i || undefined}>
              {tall > 0 && <path d={`M${x} ${h}V${h - tall + r}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}V${h}z`} />}
              <rect x={i * slot} y="0" width={slot} height={h} onPointerEnter={() => setAt(i)} />
            </g>
          )
        })}
        {list.map((d, i) => (i === 0 || i === count - 1 || i === Math.floor(count / 2)) && <text key={d.key} class="x" x={i === 0 ? 0 : i === count - 1 ? w : (i + 0.5) * slot} y={h + 17} text-anchor={i === 0 ? 'start' : i === count - 1 ? 'end' : 'middle'}>{name(d.key)}</text>)}
      </svg>
      {pick && at !== null && (
        <div class="tip" style={{ left: `${Math.min(88, Math.max(12, ((at + 0.5) / count) * 100))}%` }}>
          <b>{money(pick.sum?.cost ?? 0)}</b><small>{name(pick.key)}{pick.sum ? `, ${short(tokens(pick.sum))} tokens` : ''}</small>
        </div>
      )}
    </div>
  )
}

function Table({ title, rows, name }: { title: string; rows: Record<string, Sum>; name: (key: string) => string }) {
  const list = Object.entries(rows).sort((a, b) => b[1].cost - a[1].cost || tokens(b[1]) - tokens(a[1]))
  return (
    <div class="scroll">
      <table>
        <thead><tr><th>{title}</th><th>Input</th><th>Output</th><th>Cache read</th><th>Cache write</th><th>Cost</th></tr></thead>
        <tbody>
          {list.slice(0, 40).map(([key, s]) => (
            <tr key={key}><td title={key}>{name(key)}</td><td>{short(s.input)}</td><td>{short(s.output)}</td><td>{short(s.read)}</td><td>{short(s.written)}</td><td>{s.cost === 0 && s.unpriced ? 'No price known' : money(s.cost)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Usage() {
  const [days, setDays] = useState(30)
  const [by, setBy] = useState<'models' | 'projects' | 'days'>('models')
  const [report, error] = useCall<Report>('usage', { days }, [days])
  const known = Object.entries(limits.value).filter(([, l]) => Object.values(l.windows).some(w => w.resets * 1000 > Date.now()))
  const total = report ? Object.values(report.days).reduce((n, s) => n + s.cost, 0) : 0
  return (
    <div class="page usage">
      <h1>Usage</h1>
      <section>
        <h2>Limits</h2>
        {!known.length && <p class="hint">Nothing reported yet. Claude Code reports its limits after its first reply in a thread, if you are on a subscription. Codex does when you open its conversation.</p>}
        <div class="limits">
          {known.map(([who, l]) => {
            const [agent, account] = who.split('/')
            return (
              <div class="panel-card" key={who}>
                <div class="row"><Mark agent={agent} /><span class="words"><b>{agentName(agent)}</b><small>{account || 'Default account'}</small></span></div>
                <div class="row wide">
                  {Object.entries(l.windows).filter(([, w]) => w.resets * 1000 > Date.now()).map(([name, w]) => (
                    <div class="limit" key={name}><Ring share={w.used / 100} size={64}><b>{Math.round(w.used)}%</b></Ring><span><b>{limitNames[name] ?? name}</b><small>Resets in {until(w.resets * 1000)}</small></span></div>
                  ))}
                </div>
                <small>Reported {ago(l.at)}</small>
              </div>
            )
          })}
        </div>
      </section>
      <section>
        <div class="row">
          <h2>Claude Code, at API prices</h2><span class="grow" />
          <div class="segments" role="group" aria-label="Time range">{[7, 30, 90].map(d => <button key={d} aria-pressed={days === d} onClick={() => setDays(d)}>{d} days</button>)}</div>
        </div>
        {error && <p class="error">{error}</p>}
        {!report && !error && <p class="hint">Reading transcripts…</p>}
        {report && !Object.keys(report.days).length && <Empty icon="chart" title="No usage in this period" />}
        {report && Object.keys(report.days).length > 0 && (
          <div class="panel-card">
            <p class="hero"><b>{money(total)}</b><span>over {days} days</span></p>
            <Days days={report.days} count={days} />
            <div class="segments" role="group" aria-label="Break down by">{(['models', 'projects', 'days'] as const).map(k => <button key={k} aria-pressed={by === k} onClick={() => setBy(k)}>{{ models: 'Models', projects: 'Projects', days: 'Days' }[k]}</button>)}</div>
            <Table title={{ models: 'Model', projects: 'Project', days: 'Day' }[by]} rows={report[by]} name={k => (by === 'projects' ? k.split(/[\\/]/).at(-1)! : k)} />
          </div>
        )}
        <p class="hint"><Icon name="file" size={13} /> Added up on this computer from Claude Code’s own transcripts. This is what the tokens would cost through the API, not what a subscription charges you.</p>
      </section>
    </div>
  )
}

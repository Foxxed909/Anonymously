import { useEffect, useRef, useState } from 'preact/hooks'
import { lasted, worked } from './strings'
import { bands, fray, over } from './weave'
import { call } from './heddle'
import { Icon } from './icons'
import { dyes } from './Loom'
import { agentName, attempt, calm, describe, dye, prefs, project, show, tell, threads } from './state'

const CELL = 6
const BEAM = 16
const FRINGE = 30
/** A picture can only be so tall, and older work is further back anyway. */
const MOST = 90

/** One crossing, lit from above, in the colour of its yarn. */
function yarn(colour: string, across: boolean, scale: number) {
  const el = document.createElement('canvas')
  el.width = el.height = CELL * scale
  const g = el.getContext('2d')!
  g.scale(scale, scale)
  g.fillStyle = colour
  g.fillRect(0, 0, CELL, CELL)
  const light = across ? g.createLinearGradient(0, 0, 0, CELL) : g.createLinearGradient(0, 0, CELL, 0)
  for (const [at, shade] of [[0, 'rgb(0 0 0 / 0.5)'], [0.22, 'rgb(255 255 255 / 0.2)'], [0.45, 'rgb(255 255 255 / 0.06)'], [0.8, 'rgb(0 0 0 / 0.16)'], [1, 'rgb(0 0 0 / 0.55)']] as const) light.addColorStop(at, shade)
  g.fillStyle = light
  g.fillRect(0, 0, CELL, CELL)
  // It dips under its neighbours at both ends.
  const dip = across ? g.createLinearGradient(0, 0, CELL, 0) : g.createLinearGradient(0, 0, 0, CELL)
  for (const [at, shade] of [[0, 'rgb(0 0 0 / 0.3)'], [0.25, 'transparent'], [0.75, 'transparent'], [1, 'rgb(0 0 0 / 0.3)']] as const) dip.addColorStop(at, shade)
  g.fillStyle = dip
  g.fillRect(0, 0, CELL, CELL)
  return el
}

/** Everything the agents of this project did, as one piece of cloth. */
export function Cloth() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const edges = useRef<{ id: number; from: number; to: number }[]>([])
  const woven = useRef(false)
  const [width, setWidth] = useState(0)
  const [over_, setOver] = useState<number | null>(null)
  const list = threads.value.filter(t => t.side === null).slice(-MOST)
  const look = list.map(t => `${t.id}${t.status}${t.knots.length}${Math.round(Math.log2(1 + worked(t.spans) / 20_000))}`).join()

  useEffect(() => {
    const size = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)))
    size.observe(canvas.current!.parentElement!)
    return () => size.disconnect()
  }, [])

  useEffect(() => {
    const el = canvas.current!
    if (width < CELL * 12) return
    const scale = Math.min(2, devicePixelRatio)
    const css = getComputedStyle(document.documentElement)
    const ink = css.getPropertyValue('--ink').trim()
    const colours = dyes()
    const made = bands(list, Date.now())
    const columns = Math.floor(width / CELL)
    const rows = made.reduce((n, b) => n + b.rows + 2, 2)
    const height = BEAM + rows * CELL + FRINGE
    const sheet = document.createElement('canvas')
    sheet.width = columns * CELL * scale
    sheet.height = height * scale
    const g = sheet.getContext('2d')!
    g.scale(scale, scale)
    const room = css.getPropertyValue('--room').trim()
    const grey = (share: number) => `color-mix(in srgb, ${ink} ${share}%, ${room})`
    const warp = yarn(grey(30), false, scale)
    const plain = yarn(grey(56), true, scale)
    const gold = yarn(css.getPropertyValue('--alarm').trim(), true, scale)
    // No two lengths of yarn take the dye alike.
    const wefts = colours.map(c => [`color-mix(in oklab, ${c}, white 9%)`, c, `color-mix(in oklab, ${c}, black 12%)`].map(shade => yarn(shade, true, scale)))
    const put = (what: HTMLCanvasElement, x: number, y: number) => g.drawImage(what, x * CELL, BEAM + y * CELL, CELL, CELL)
    let y = 0
    const border = () => {
      for (let n = 0; n < 2; n++, y++) for (let x = 0; x < columns; x++) put(over('plain', x, y) ? plain : warp, x, y)
    }
    border()
    edges.current = made.map(b => {
      const from = BEAM + y * CELL
      const flecks = new Set(b.flecks.map(f => Math.min(columns - 2, Math.round(f * columns))))
      for (let r = 0; r < b.rows; r++, y++) {
        const end = b.reach === 1 ? columns : Math.round(b.reach * columns) - fray(b.id, r)
        for (let x = 0; x < columns; x++) {
          const shines = r > 0 && r < b.rows - 1 && (flecks.has(x) || flecks.has(x - 1))
          put(x < end && (shines || over(b.weave, x, y)) ? (shines ? gold : wefts[dye(b.id)][fray(b.id, r) % 3]) : warp, x, y)
        }
      }
      border()
      return { id: b.id, from, to: BEAM + y * CELL }
    })
    // Light falls across it, and it does not hang perfectly flat.
    const sheen = g.createLinearGradient(0, 0, columns * CELL, rows * CELL * 0.6)
    for (let i = 0; i <= 8; i++) sheen.addColorStop(i / 8, i % 2 ? 'rgb(0 0 0 / 0.2)' : `rgb(255 255 255 / ${i === 2 ? 0.16 : 0.07})`)
    g.fillStyle = sheen
    g.fillRect(0, BEAM, columns * CELL, rows * CELL)
    // The warp hangs out below, knotted in bundles.
    g.lineCap = 'round'
    g.strokeStyle = grey(46)
    g.lineWidth = 1.6
    for (let x = 0; x < columns; x++) {
      const [at, knot] = [(x + 0.5) * CELL, (Math.floor(x / 4) * 4 + 2) * CELL]
      g.beginPath()
      g.moveTo(at, BEAM + rows * CELL)
      g.quadraticCurveTo(at, BEAM + rows * CELL + 6, knot, BEAM + rows * CELL + 9)
      g.lineTo(knot + (at - knot) * 0.7, height - 3 - fray(x, 3) * 0.7)
      g.stroke()
    }
    const wood = g.createLinearGradient(0, 0, 0, BEAM)
    for (const [at, share] of [[0, 90], [0.35, 55], [0.6, 25], [1, 50]] as const) wood.addColorStop(at, `color-mix(in srgb, ${ink} ${share}%, ${css.getPropertyValue('--back').trim()})`)
    g.fillStyle = wood
    g.beginPath()
    g.roundRect(0, 2, columns * CELL, BEAM - 4, 6)
    g.fill()

    el.width = sheet.width
    el.height = sheet.height
    el.style.width = `${columns * CELL}px`
    el.style.height = `${height}px`
    const to = el.getContext('2d')!
    let frame = 0
    const since = performance.now()
    const quick = calm.value || woven.current
    woven.current = true
    // Woven from the top down the first time you look.
    const reveal = (now: number) => {
      const share = quick ? 1 : 1 - Math.pow(1 - Math.min(1, (now - since) / 1100), 3)
      to.clearRect(0, 0, el.width, el.height)
      const upTo = Math.round(sheet.height * share)
      if (upTo) to.drawImage(sheet, 0, 0, sheet.width, upTo, 0, 0, sheet.width, upTo)
      if (share < 1) frame = requestAnimationFrame(reveal)
    }
    reveal(since)
    return () => cancelAnimationFrame(frame)
  }, [width, look, prefs.value.theme])

  const at = (e: MouseEvent) => {
    const y = e.clientY - canvas.current!.getBoundingClientRect().top
    return edges.current.find(b => y >= b.from && y < b.to)?.id ?? null
  }
  const t = list.find(x => x.id === over_)
  const merged = list.filter(x => x.status === 'merged').length
  const save = () => attempt(call<{ path: string }>('picture.save', { name: `${project.value?.name ?? 'my'} cloth`, data: canvas.current!.toDataURL('image/png').split(',')[1] }).then(r => tell(`Saved to ${r.path}`)))
  return (
    <figure class="cloth">
      <div class="row">
        <figcaption class="grow">{t ? <><b>{t.title}</b> <small>{agentName(t.agent)}, {describe(t).toLowerCase()}, worked {lasted(worked(t.spans))}</small></> : <small>{list.length} {list.length === 1 ? 'thread' : 'threads'}, {merged} woven in. Each agent has its own pattern, gold marks a checkpoint, and unfinished work frays.</small>}</figcaption>
        <button onClick={save}><Icon name="download" size={14} />Save as picture</button>
      </div>
      <div>
        <canvas
          ref={canvas} role="img" aria-label={`Cloth woven from ${list.length} threads, ${merged} of them merged`} data-over={over_ !== null || undefined}
          onPointerMove={e => setOver(at(e))} onPointerLeave={() => setOver(null)} onClick={e => { const id = at(e); if (id !== null) show(id) }}
        />
      </div>
    </figure>
  )
}

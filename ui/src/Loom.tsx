import { signal } from '@preact/signals'
import { useEffect, useRef } from 'preact/hooks'
import { on } from './heddle'
import { Cloth } from './Cloth'
import { calm as still, describe, dye, focused, onStage, panel, prefs, project, ring, setPref, show, type Thread, threads, tool, version } from './state'
import { Icon, Mark } from './icons'
import { Glide } from './motion'
import { makeClock, Sway } from './strings'

const ROW = 46
const TRUNK = 24
const LABELS = 310
const calm = { get matches() { return still.value } }

export const dyes = () => {
  const css = getComputedStyle(document.documentElement)
  return Array.from({ length: 6 }, (_, i) => css.getPropertyValue(`--dye-${i}`).trim())
}

interface Extra { sway: Sway; born: number; tied: number }

export function Loom() {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const extras = useRef(new Map<number, Extra>())
  const wake = useRef(() => {})
  const list = threads.value

  useEffect(() => {
    const el = canvas.current!
    const g = el.getContext('2d')!
    const known = extras.current
    let frame = 0
    let last = 0
    let first = true

    const extra = (t: Thread): Extra => {
      let e = known.get(t.id)
      if (!e) {
        const settled = first || calm.matches
        e = { sway: new Sway(), born: settled ? 0 : performance.now(), tied: t.status === 'merged' ? 0 : -1 }
        e.sway.settle(t.mood === 'asking' && t.status === 'live')
        known.set(t.id, e)
      }
      if (t.status === 'merged' && e.tied < 0) e.tied = calm.matches ? 0 : performance.now()
      return e
    }

    const draw = (stamp: number) => {
      frame = 0
      const dt = Math.min(0.05, last ? (stamp - last) / 1000 : 0.016)
      const rows = threads.value
      const width = el.clientWidth
      const height = el.clientHeight
      const dpr = devicePixelRatio
      if (el.width !== Math.round(width * dpr) || el.height !== Math.round(height * dpr)) {
        el.width = Math.round(width * dpr)
        el.height = Math.round(height * dpr)
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, width, height)
      const css = getComputedStyle(document.documentElement)
      const ink = css.getPropertyValue('--ink').trim()
      const alarm = css.getPropertyValue('--alarm').trim()
      const colours = dyes()
      const now = Date.now()
      const clock = makeClock(rows.flatMap(t => [t.created, t.finished ?? now, ...t.spans.flat(), ...t.knots.map(k => k.at)]), now)
      const left = 14
      const span = Math.max(60, width - left - 34)
      const x = (t: number) => left + clock(t) * span
      let moving = false
      g.lineCap = 'round'
      g.lineJoin = 'round'

      rows.forEach((t, i) => {
        const e = extra(t)
        const live = t.status === 'live'
        const slack = live && t.mood === 'asking'
        if (calm.matches) e.sway.settle(slack)
        else moving = e.sway.step(dt, slack) || moving
        const y = TRUNK + (i + 1) * ROW
        // A new thread shoots out of the trunk; an old one is simply there.
        const grown = e.born ? 1 - Math.pow(1 - Math.min(1, (stamp - e.born) / 700), 4) : 1
        if (grown < 1) moving = true
        const from = x(t.created)
        const bend = 26
        const start = from + bend
        const tip = Math.max(start + 16, x(t.finished ?? now)) * grown + from * (1 - grown)
        const knots = t.knots.map(k => Math.min(tip, Math.max(start + 6, x(k.at))))
        const pin = live ? Math.min(knots.at(-1) ?? start, tip - 90) : tip
        const free = Math.max(pin, start)
        const spans = t.spans.map(s => [Math.max(start, x(s[0])), Math.min(tip, Math.max(x(s[1]), x(s[0]) + 3))])

        g.strokeStyle = colours[dye(t.id)]
        g.globalAlpha = t.status === 'ended' ? 0.55 : 1
        g.lineWidth = focused.value === t.id ? 3 : 2.2
        g.beginPath()
        g.moveTo(from, TRUNK)
        if (grown > 0.12) {
          g.bezierCurveTo(from + 15, TRUNK, from + 6, y, start, y)
          let s = 0
          for (let px = start; px <= tip; px += 1) {
            // Worked stretches are coiled, quiet ones run straight. They come in order, so each is looked at once.
            while (s < spans.length && px > spans[s][1]) s++
            const worked = s < spans.length && px >= spans[s][0]
            const coil = worked && px < free ? Math.sin((px - start) * 0.8) * 3.4 : 0
            const sway = px > free ? e.sway.offset((px - free) / Math.max(1, tip - free)) : 0
            g.lineTo(px, y + coil + sway)
          }
        }
        if (t.status === 'merged') {
          const tie = e.tied ? Math.min(1, (stamp - e.tied) / 800) : 1
          if (tie < 1) moving = true
          const pull = 1 - Math.pow(1 - tie, 3)
          const end = tip + 26
          if (pull > 0) g.bezierCurveTo(tip + 14, y, tip + 14, y - (y - TRUNK) * pull, tip + (end - tip) * pull, y - (y - TRUNK) * pull)
        }
        g.stroke()

        if (t.status === 'ended') {
          // A cut string frays.
          g.lineWidth = 1.3
          for (const d of [-5, 0, 5]) {
            g.beginPath()
            g.moveTo(tip, y)
            g.quadraticCurveTo(tip + 5, y, tip + 9, y + d)
            g.stroke()
          }
        }
        g.globalAlpha = 1
        if (live && grown === 1) {
          g.beginPath()
          g.arc(tip, y, slack ? 6 : 4, 0, 7)
          g.fillStyle = slack ? alarm : colours[dye(t.id)]
          g.fill()
        }
        box.current?.querySelectorAll<HTMLElement>(`[data-thread="${t.id}"]`).forEach((b, k) => {
          const px = knots[k]
          // Where knots crowd together only the newest stays clickable here.
          const crowded = k < knots.length - 1 && knots[k + 1] - px < 13
          // A knot rides on its string when the string moves.
          const lift = px > free ? e.sway.offset((px - free) / Math.max(1, tip - free)) : 0
          b.style.transform = `translate(${px}px, ${lift}px)`
          b.hidden = crowded || grown < 1
        })
      })

      // The trunk, with every merged thread wound into it.
      g.strokeStyle = ink
      g.lineWidth = 5
      g.beginPath()
      g.moveTo(left - 8, TRUNK)
      g.lineTo(width - 8, TRUNK)
      g.stroke()
      rows.filter(t => t.status === 'merged').forEach((t, i) => {
        const e = extra(t)
        const pull = e.tied ? Math.min(1, Math.max(0, (stamp - e.tied - 500) / 1100)) : 1
        if (pull < 1) moving = true
        const a = x(t.finished ?? now) + 26
        const b = a + (width - 8 - a) * (1 - Math.pow(1 - pull, 3))
        g.strokeStyle = colours[dye(t.id)]
        g.lineWidth = 2.2
        g.beginPath()
        for (let px = a; px <= b; px += 1.5) {
          const wind = Math.sin((px - a) * 0.21 + i * 2.1) * 5.5 * Math.min(1, (px - a) / 12)
          if (px === a) g.moveTo(px, TRUNK)
          else g.lineTo(px, TRUNK + wind)
        }
        g.stroke()
      })
      first = false
      last = moving ? stamp : 0
      if (moving) frame = requestAnimationFrame(draw)
    }

    wake.current = () => {
      if (!frame) frame = requestAnimationFrame(draw)
    }
    const offPulse = on('pulse', (bytes: Record<string, number>) => {
      for (const [id, n] of Object.entries(bytes)) known.get(+id)?.sway.pluck(Math.min(0.5, 0.12 * Math.log10(n + 1)))
      wake.current()
    })
    // Nothing is redrawn while nothing happens, beyond the slow march of time.
    const timer = setInterval(() => {
      if (!document.hidden && threads.value.some(t => t.status === 'live')) wake.current()
    }, 2000)
    const size = new ResizeObserver(() => wake.current())
    size.observe(el)
    wake.current()
    return () => {
      cancelAnimationFrame(frame)
      clearInterval(timer)
      size.disconnect()
      offPulse()
    }
  }, [])

  useEffect(() => wake.current(), [list, focused.value, prefs.value])

  // Follow the newest thread when the loom is taller than its box.
  useEffect(() => {
    box.current?.querySelector('.strand[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [focused.value, list.length])

  const strum = (e: PointerEvent) => {
    const y = e.clientY - canvas.current!.getBoundingClientRect().top
    const before = y - e.movementY
    threads.value.forEach((t, i) => {
      const line = TRUNK + (i + 1) * ROW
      if (t.status === 'live' && y >= line !== before >= line) {
        extras.current.get(t.id)?.sway.pluck(0.35)
        // Faster hands play louder.
        ring(t.id, Math.min(0.9, 0.22 + Math.abs(e.movementY) / 60))
        wake.current()
      }
    })
  }

  return (
    <div class="loom" ref={box} aria-label="Timeline of threads" onPointerMove={strum}>
      <div class="weave" style={{ height: `${TRUNK + list.length * ROW + 24}px`, '--labels': `${LABELS}px` }}>
        <div class="trunk">{project.value?.branch}</div>
        {list.map((t, i) => (
          <div class="line" key={t.id} style={{ top: `${TRUNK + (i + 0.5) * ROW}px`, height: `${ROW}px`, '--dye': `var(--dye-${dye(t.id)})` }}>
            <button
              class="strand"
              aria-current={focused.value === t.id || undefined}
              data-staged={onStage.value.includes(t.id) || undefined}
              data-mood={t.status === 'live' ? t.mood : t.status}
              onClick={e => show(t.id, e.shiftKey || e.metaKey || e.ctrlKey)}
              title={`${t.task || t.title}\nShift-click to show it beside the others`}
            >
              <Mark agent={t.agent} size={22} />
              <span class="name">{t.title}</span>
              <span class="mood">{t.status === 'ended' ? 'Stopped' : describe(t)}</span>
            </button>
            <div class="knots">
              {t.knots.map(k => (
                <button
                  key={k.n}
                  class="knot"
                  data-thread={t.id}
                  aria-pressed={focused.value === t.id && version.value === k.n}
                  aria-label={`${t.title}, checkpoint ${k.n}`}
                  title={`Checkpoint ${k.n}, ${new Date(k.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}\n${k.files} ${k.files === 1 ? 'file' : 'files'} changed so far`}
                  onClick={() => {
                    show(t.id)
                    version.value = k.n
                    tool.value = 'changes'
                    panel.value = true
                  }}
                />
              ))}
            </div>
          </div>
        ))}
        <canvas ref={canvas} aria-hidden="true" />
      </div>
    </div>
  )
}

const cloth = signal(false)
/** The loom, as the strings that are running or as the cloth they have made so far. */
export function LoomPage() {
  const hear = prefs.value.hear
  return (
    <div class="page wide">
      <div class="row loom-bar">
        <div class="segments" role="group" aria-label="Show as">
          <Glide of="[aria-pressed='true']" />
          <button aria-pressed={!cloth.value} onClick={() => (cloth.value = false)}>Strings</button>
          <button aria-pressed={cloth.value} onClick={() => (cloth.value = true)}>Cloth</button>
        </div>
        <span class="grow" />
        {hear && !cloth.value && <small>Move across the strings to play them</small>}
        <button class="chip" aria-pressed={hear} title="A string hums while its agent works, and goes slack when it needs you" onClick={() => setPref('hear', !hear)}><Icon name="music" size={14} />{hear ? 'Listening' : 'Listen'}</button>
      </div>
      {cloth.value ? <Cloth /> : <Loom />}
    </div>
  )
}

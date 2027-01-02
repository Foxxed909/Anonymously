import { useEffect, useRef } from 'preact/hooks'
import { dyes } from './Loom'
import { allThreads, calm, dye, frugal, prefs, pulses } from './state'

const STRANDS = frugal ? 9 : 16
const PAUSE = frugal ? 80 : 30
const STEP = frugal ? 28 : 14

/**
 * A length of silk, one ribbon for each running agent. A ribbon ripples while
 * its agent prints; with nothing running it settles and stops drawing.
 */
export function Silk() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const el = canvas.current!
    const g = el.getContext('2d')!
    let frame = 0
    let last = 0
    let time = 40
    // Runs down to a standstill unless something keeps it going.
    let drive = calm.value ? 0 : 1
    const force: number[] = []
    const pointer = { x: -1, pull: 0 }

    const draw = (stamp: number) => {
      frame = 0
      if (last && stamp - last < PAUSE) return void (frame = requestAnimationFrame(draw))
      const dt = last ? Math.min(0.12, (stamp - last) / 1000) : 0.03
      last = stamp
      const [w, h, dpr] = [el.clientWidth, el.clientHeight, frugal ? 1 : Math.min(2, devicePixelRatio)]
      if (el.width !== Math.round(w * dpr)) el.width = Math.round(w * dpr)
      if (el.height !== Math.round(h * dpr)) el.height = Math.round(h * dpr)
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, w, h)
      g.globalCompositeOperation = prefs.value.theme === 'paper' ? 'multiply' : 'lighter'
      const live = allThreads.value.filter(t => t.status === 'live')
      const list = live.length ? live.slice(0, 6).map(t => ({ slot: dye(t.id), id: t.id, on: t.mood === 'working' })) : [0, 1, 2, 3, 4].map(slot => ({ slot, id: 0, on: false }))
      const busy = list.some(r => r.on)
      drive += ((busy ? 1 : 0) - drive) * dt * (busy ? 2 : 0.28)
      time += dt * drive
      const colours = dyes()
      list.forEach((r, i) => {
        const beat = r.id ? (pulses.value[r.id] ?? []).slice(-6).reduce((a, b) => a + b, 0) / 18 : 0.35
        force[i] = (force[i] ?? beat) + (beat - (force[i] ?? beat)) * dt * 2
        const seed = i * 1.7
        const amp = h * (0.13 + 0.12 * force[i])
        g.strokeStyle = colours[r.slot]
        g.lineWidth = 1
        for (let s = 0; s < STRANDS; s++) {
          const k = s / (STRANDS - 1)
          g.globalAlpha = 0.16 + 0.42 * Math.pow(Math.abs(k - 0.5) * 2, 3)
          g.beginPath()
          for (let x = -10; x <= w + STEP; x += STEP) {
            const u = x / w
            const middle = h * (0.5 + 0.16 * Math.sin(seed * 2.1)) + amp * Math.sin(u * 4.2 + seed + time * 0.35)
            // The ribbon narrows where it twists.
            const width = h * 0.3 * Math.sin(u * 3.1 + seed * 1.3 - time * 0.24) + amp * 0.35 * Math.cos(u * 7 - time * 0.5 + seed)
            const near = pointer.x < 0 ? 0 : Math.exp(-(((x - pointer.x) / 90) ** 2)) * pointer.pull
            g.lineTo(x, middle + (k - 0.5) * width * (1 + near))
          }
          g.stroke()
        }
      })
      g.globalAlpha = 1
      pointer.pull *= Math.exp(-dt * 1.6)
      if (drive > 0.02 || pointer.pull > 0.02) frame = requestAnimationFrame(draw)
      else last = 0
    }
    const wake = () => {
      if (!frame && !document.hidden) frame = requestAnimationFrame(draw)
    }
    const move = (e: PointerEvent) => {
      if (calm.value) return
      pointer.x = e.clientX - el.getBoundingClientRect().left
      pointer.pull = Math.min(1.4, pointer.pull + Math.abs(e.movementX) / 120)
      wake()
    }
    const home = el.parentElement!
    home.addEventListener('pointermove', move)
    const size = new ResizeObserver(() => { last = 0; wake() })
    size.observe(el)
    const nudge = setInterval(() => !calm.value && allThreads.value.some(t => t.status === 'live' && t.mood === 'working') && wake(), 500)
    const recolour = prefs.subscribe(() => setTimeout(wake))
    wake()
    return () => {
      cancelAnimationFrame(frame)
      clearInterval(nudge)
      recolour()
      size.disconnect()
      home.removeEventListener('pointermove', move)
    }
  }, [])
  return <canvas class="silk" ref={canvas} aria-hidden="true" />
}

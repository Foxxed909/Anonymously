/** Movement that shows what changed. All of it rests when motion is calm. */
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import { dyes } from './Loom'
import { calm, frugal, woven } from './state'

const spring = 'cubic-bezier(0.25, 1.25, 0.4, 1)'

/** A plate that slides under whichever element in its parent matches `of`. */
export function Glide({ of }: { of: string }) {
  const plate = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = plate.current!
    const box = el.parentElement!
    const place = () => {
      const to = box.querySelector<HTMLElement>(of)
      if (!to?.offsetWidth) return void delete el.dataset.on
      const a = box.getBoundingClientRect()
      const b = to.getBoundingClientRect()
      const x = b.left - a.left - box.clientLeft + box.scrollLeft
      const y = b.top - a.top - box.clientTop + box.scrollTop
      el.style.cssText = `--tint: ${getComputedStyle(to).getPropertyValue('--tint')}; width: ${b.width}px; height: ${b.height}px; transform: translate(${x}px, ${y}px)`
      // Where nothing was marked before, it appears in place instead of flying in.
      if (!el.dataset.on) requestAnimationFrame(() => (el.dataset.on = 'yes'))
    }
    place()
    const marks = new MutationObserver(place)
    marks.observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current', 'aria-pressed'] })
    const size = new ResizeObserver(place)
    size.observe(box)
    return () => {
      marks.disconnect()
      size.disconnect()
    }
  }, [])
  return <span class="glide" ref={plate} aria-hidden="true" />
}

/** Lets children marked `data-flip` travel from where they were to where they are now. */
export function useFlip<T extends HTMLElement>() {
  const box = useRef<T>(null)
  const seen = useRef<Map<string, [number, number]> | null>(null)
  useLayoutEffect(() => {
    const now = new Map<string, [number, number]>()
    for (const el of box.current?.querySelectorAll<HTMLElement>('[data-flip]') ?? []) {
      // Layout offsets, which a running animation does not disturb.
      let [x, y] = [0, 0]
      for (let e: HTMLElement | null = el; e && e !== box.current; e = e.offsetParent as HTMLElement | null) {
        x += e.offsetLeft
        y += e.offsetTop
      }
      now.set(el.dataset.flip!, [x, y])
      if (!seen.current || calm.peek()) continue
      const old = seen.current.get(el.dataset.flip!)
      if (!old) el.animate([{ opacity: 0, transform: 'scale(0.94)' }, {}], { duration: 260, easing: spring })
      else if (Math.abs(old[0] - x) + Math.abs(old[1] - y) > 3) {
        el.animate([{ transform: `translate(${old[0] - x}px, ${old[1] - y}px)`, zIndex: 3 }, { transform: 'none', zIndex: 3 }], { duration: 520, easing: spring })
      }
    }
    seen.current = now
  })
  return box
}

/** A number that rolls over when it changes. */
export const Roll = ({ n }: { n: number }) => <span class="roll"><span key={n}>{n}</span></span>

/** Changes the look in a circle that grows from where you clicked. */
export function reveal(e: MouseEvent, change: () => void) {
  if (calm.peek() || frugal || !document.startViewTransition) return change()
  const root = document.documentElement
  root.style.setProperty('--x', `${e.clientX || innerWidth / 2}px`)
  root.style.setProperty('--y', `${e.clientY || innerHeight / 2}px`)
  document.startViewTransition(change)
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const STRANDS = 15
const LASTS = 1500

/** After a merge, loose strands run across the window and become one cord. */
export function Weave() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const now = woven.value
  useEffect(() => {
    if (!now) return
    if (calm.peek()) return void (woven.value = null)
    const el = canvas.current!
    const g = el.getContext('2d')!
    const scale = frugal ? 1 : Math.min(2, devicePixelRatio)
    const [w, h] = [innerWidth, innerHeight]
    el.width = w * scale
    el.height = h * scale
    g.scale(scale, scale)
    const colours = dyes()
    const ink = getComputedStyle(document.documentElement).getPropertyValue('--ink')
    const step = frugal ? 26 : 9
    let start = 0
    let frame = 0
    const draw = (at: number) => {
      start ||= at
      const p = (at - start) / LASTS
      if (p >= 1) return void (woven.value = null)
      g.clearRect(0, 0, w, h)
      const head = smooth(0, 0.75, p) * w * 1.15
      const tail = smooth(0.35, 1, p) * w * 1.15
      for (let i = 0; i < STRANDS; i++) {
        const own = i % 3 === 0
        const loose = (i / (STRANDS - 1) - 0.5) * h * 0.95
        g.beginPath()
        for (let x = Math.max(0, tail - 20); x <= Math.min(w, head); x += step) {
          const tight = smooth(0.05, 0.62, x / w)
          g.lineTo(x, h / 2 + loose * (1 - tight) + Math.sin(x / 30 + i * 2.1) * (5 + 14 * (1 - tight)))
        }
        g.strokeStyle = own ? colours[now.dye] : ink
        g.globalAlpha = (own ? 0.95 : 0.3) * (1 - smooth(0.8, 1, p))
        g.lineWidth = own ? 2.4 : 1.2
        g.stroke()
      }
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [now])
  return now ? <canvas class="weaving" ref={canvas} aria-hidden="true" /> : null
}

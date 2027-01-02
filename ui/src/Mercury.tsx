import { useEffect, useRef, useState } from 'preact/hooks'
import { dyes } from './Loom'
import { allThreads, calm, dye, frugal } from './state'

const DROPS = 9

/** What polished metal shows you is the room around it: a dark floor, a hard horizon, a bright sky. */
const metal = `
precision highp float;
uniform vec2 size; uniform float time; uniform vec3 tint;
vec3 room(vec3 n) {
  vec3 r = reflect(vec3(0., 0., -1.), n);
  float y = r.y + 0.22 * r.x + 0.10 * sin(r.x * 5.0);
  float sky = smoothstep(-0.05, 0.07, y);
  vec3 c = mix(vec3(0.30, 0.33, 0.37), vec3(0.015, 0.02, 0.03), smoothstep(-0.95, -0.08, y));
  c = mix(c, mix(vec3(0.93, 0.96, 0.98), vec3(0.24, 0.28, 0.33), smoothstep(0.02, 0.72, y)), sky);
  c += vec3(0.9) * smoothstep(0.80, 0.97, y);
  c += tint * 0.30 * smoothstep(0.35, 0.0, abs(y + 0.32));
  return c;
}
`

const pool = metal + `
uniform vec3 finger;
float rise(vec2 p) {
  vec2 q = p;
  for (float i = 1.; i < 5.; i++) {
    q.x += 0.62 / i * sin(i * 1.25 * q.y + time * 0.23 + i * 1.7);
    q.y += 0.52 / i * cos(i * 1.10 * q.x - time * 0.19 + i * 0.9);
  }
  float d = distance(p, finger.xy);
  return 0.5 * sin(q.x * 1.3 + q.y) + 0.28 * cos(q.y * 1.7 - q.x * 0.6)
    + finger.z * 0.16 * cos(d * 9. - time * 5.) * exp(-d * d * 2.2);
}
void main() {
  vec2 p = (gl_FragCoord.xy - size * 0.5) / size.y * 3.4;
  vec2 e = vec2(0.012, 0.);
  float h = rise(p);
  vec3 n = normalize(vec3((h - rise(p + e.xy)) / e.x, (h - rise(p + e.yx)) / e.x, 1.05));
  gl_FragColor = vec4(room(n) * 0.80, 1.);
}
`

const bead = metal + `
uniform vec4 drops[${DROPS}]; uniform vec3 hues[${DROPS}];
float field(vec2 p) {
  float f = 0.;
  for (int i = 0; i < ${DROPS}; i++) {
    vec2 d = p - drops[i].xy;
    float a = atan(d.y, d.x);
    float r = drops[i].z * (1. + drops[i].w * 0.07 * sin(a * 3. + time * 3.1 + float(i)));
    f += r * r / (dot(d, d) + 0.0004);
  }
  return f;
}
float dome(vec2 p) { return sqrt(max(0., 1. - 1. / max(field(p), 1.))); }
void main() {
  vec2 p = gl_FragCoord.xy / size.y;
  float px = 1.5 / size.y;
  float f = field(p);
  float slope = length(vec2(field(p + vec2(px, 0.)) - f, field(p + vec2(0., px)) - f));
  float a = smoothstep(-0.5, 0.5, (f - 1.) / max(slope, 0.0001));
  if (a <= 0.) { gl_FragColor = vec4(0.); return; }
  vec2 e = vec2(0.004, 0.);
  vec2 g = vec2(dome(p - e.xy) - dome(p + e.xy), dome(p - e.yx) - dome(p + e.yx)) / (2. * e.x);
  vec3 n = normalize(vec3(g * 0.17, 0.12 + dome(p)));
  vec3 hue = vec3(0.); float sum = 0.;
  for (int i = 0; i < ${DROPS}; i++) {
    vec2 d = p - drops[i].xy;
    float w = drops[i].z * drops[i].z / (dot(d, d) + 0.0004); w *= w;
    hue += hues[i] * w; sum += w;
  }
  vec3 c = room(n);
  c = mix(c, c * (0.45 + 1.1 * hue / max(sum, 0.0001)), 0.42);
  gl_FragColor = vec4(c * a, a);
}
`

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.trim().slice(i, i + 2), 16) / 255 || 0)

function start(el: HTMLCanvasElement, source: string) {
  const g = el.getContext('webgl', { alpha: true, antialias: false, depth: false, powerPreference: 'low-power' })
  if (!g) return null
  const program = g.createProgram()!
  for (const [kind, text] of [[g.VERTEX_SHADER, 'attribute vec2 at; void main() { gl_Position = vec4(at, 0., 1.); }'], [g.FRAGMENT_SHADER, source]] as const) {
    const shader = g.createShader(kind)!
    g.shaderSource(shader, text)
    g.compileShader(shader)
    g.attachShader(program, shader)
  }
  g.linkProgram(program)
  if (!g.getProgramParameter(program, g.LINK_STATUS)) return null
  g.useProgram(program)
  g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer())
  g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW)
  g.enableVertexAttribArray(0)
  g.bindAttribLocation(program, 0, 'at')
  g.vertexAttribPointer(g.getAttribLocation(program, 'at'), 2, g.FLOAT, false, 0, 0)
  // Drawn by the processor it would eat what the agents need.
  const card = g.getExtension('WEBGL_debug_renderer_info')
  const slow = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(card ? String(g.getParameter(card.UNMASKED_RENDERER_WEBGL)) : '')
  return { g, slow, at: (name: string) => g.getUniformLocation(program, name) }
}

/**
 * Liquid metal. `pool` is the surface behind the window; `drops` are beads, one
 * for each running agent, which run together when they touch. It flows while you
 * or an agent do something, then comes to rest and costs nothing.
 */
export function Mercury({ kind }: { kind: 'pool' | 'drops' }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  // The window on Linux has no graphics card to draw with, and only trying costs 100 MB. It shows a picture of the same metal.
  const [flat, setFlat] = useState(frugal)
  useEffect(() => {
    if (flat) return
    const el = canvas.current!
    const gl = start(el, kind === 'pool' ? pool : bead)
    if (!gl) return setFlat(true)
    const { g, at } = gl
    let slow = gl.slow
    let late = 0
    const spots = { size: at('size'), time: at('time'), tint: at('tint'), finger: at('finger'), drops: at('drops'), hues: at('hues') }
    // The pool lies behind glass, so while it moves it needs few pixels.
    const scale = kind === 'pool' ? (slow ? 1 : 0.7) : slow ? 1 : Math.min(2, devicePixelRatio)
    const pause = kind === 'pool' ? 32 : 15
    let [frame, last, time, drive, stirred] = [0, 0, kind === 'pool' ? 11 : 3, 0, performance.now()]
    let drawn = ''
    const finger = { x: 0, y: 0, pull: 0 }

    const draw = (stamp: number) => {
      frame = 0
      if (last && stamp - last < pause) return void (frame = requestAnimationFrame(draw))
      // Frames that keep coming late mean the card is too weak for this.
      if (last) late = Math.max(0, late + (stamp - last > 90 ? 1 : -0.5))
      if (late > 25) slow = true
      const dt = last ? Math.min(0.1, (stamp - last) / 1000) : 0.016
      last = stamp
      const [w, h] = [Math.round(el.clientWidth * scale), Math.round(el.clientHeight * scale)]
      if (!w || !h || g.isContextLost()) return
      const live = allThreads.peek().filter(t => t.status === 'live')
      const still = calm.peek() || slow
      const tint = getComputedStyle(document.documentElement).getPropertyValue('--tint')
      // At rest, only draw again what would look different.
      const looks = [w, h, tint, kind === 'drops' && live.map(t => t.id)].join()
      if (still && looks === drawn) return void (last = 0)
      drawn = looks
      if (el.width !== w || el.height !== h) [el.width, el.height] = [w, h]
      const lively = !still && (stamp - stirred < 9000 || live.some(t => t.mood === 'working'))
      drive += ((lively ? 1 : 0) - drive) * Math.min(1, dt * (lively ? 2 : 0.7))
      time += dt * drive
      finger.pull *= Math.exp(-dt * 1.5)
      g.viewport(0, 0, w, h)
      g.uniform2f(spots.size, w, h)
      g.uniform1f(spots.time, time)
      g.uniform3fv(spots.tint, rgb(tint))
      if (kind === 'pool') g.uniform3f(spots.finger, finger.x, finger.y, finger.pull)
      else {
        const colours = dyes()
        const wide = w / h
        const [places, hues] = [new Float32Array(DROPS * 4), new Float32Array(DROPS * 3)]
        // With nothing running, a few plain beads lie there.
        const list = live.length ? live.slice(0, DROPS - 3) : [null, null, null]
        const each = [...list.map(t => ({ t, r: t ? 0.15 : 0.13 })), ...[0.055, 0.04, 0.03].map(r => ({ t: null, r }))]
        each.forEach(({ t, r }, i) => {
          const own = i / each.length * 6.28
          const busy = t?.mood === 'working' ? 1 : 0
          const x = wide * (0.74 + 0.19 * Math.cos(own + time * 0.16) + 0.05 * Math.sin(time * 0.31 + i * 2.4))
          const y = 0.7 + 0.13 * Math.sin(own * 1.6 + time * 0.21) + 0.03 * Math.cos(time * 0.43 + i)
          const [dx, dy] = [finger.x - x, finger.y - y]
          const near = finger.pull * Math.exp(-(dx * dx + dy * dy) * 5) * 0.4
          places.set([x + dx * near, y + dy * near, r * 0.86, 0.35 + busy], i * 4)
          hues.set(t ? rgb(colours[dye(t.id)]) : [0.72, 0.75, 0.78], i * 3)
        })
        g.uniform4fv(spots.drops, places)
        g.uniform3fv(spots.hues, hues)
      }
      g.drawArrays(g.TRIANGLES, 0, 3)
      if (!still && (drive > 0.01 || finger.pull > 0.01) && !document.hidden) frame = requestAnimationFrame(draw)
      else last = 0
    }
    const wake = () => {
      if (!frame && !document.hidden) frame = requestAnimationFrame(draw)
    }
    const move = (e: PointerEvent) => {
      if (calm.peek() || slow) return
      stirred = performance.now()
      const b = el.getBoundingClientRect()
      const [x, y] = [e.clientX - b.left, b.bottom - e.clientY]
      if (kind === 'pool') [finger.x, finger.y] = [(x - b.width / 2) / b.height * 3.4, (y - b.height / 2) / b.height * 3.4]
      else [finger.x, finger.y] = [x / b.height, y / b.height]
      finger.pull = Math.min(1, finger.pull + Math.hypot(e.movementX, e.movementY) / 260)
      wake()
    }
    addEventListener('pointermove', move, { passive: true })
    document.addEventListener('visibilitychange', wake)
    const size = new ResizeObserver(wake)
    size.observe(el)
    // The colour of the thread you look at shines in the metal.
    const look = new MutationObserver(wake)
    look.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-motion'] })
    const threads = allThreads.subscribe(wake)
    wake()
    return () => {
      cancelAnimationFrame(frame)
      removeEventListener('pointermove', move)
      document.removeEventListener('visibilitychange', wake)
      size.disconnect()
      look.disconnect()
      threads()
      g.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }, [])
  const name = kind === 'pool' ? 'pool' : 'silk beads'
  return flat ? <span class={name} data-flat aria-hidden="true" /> : <canvas class={name} ref={canvas} aria-hidden="true" />
}

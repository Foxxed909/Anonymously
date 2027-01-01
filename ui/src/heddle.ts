/** Browser side of Heddle: commands, events and terminal streams on one socket. */

type Reply = { resolve: (v: any) => void; reject: (e: Error) => void }
type Sink = (data: Uint8Array, done: () => void) => void

const encoder = new TextEncoder()
const listeners = new Map<string, Set<(data: any) => void>>()
const sinks = new Map<number, Sink>()
const waiting = new Map<number, Reply>()
let socket: WebSocket | null = null
let nextId = 1
let retry = 0

function token(): string {
  const fresh = location.hash.slice(1)
  if (/^[0-9a-f]{64}$/.test(fresh)) {
    sessionStorage.setItem('heddle', fresh)
    history.replaceState(null, '', `/${location.search}`)
  }
  return sessionStorage.getItem('heddle') ?? ''
}

function fire(event: string, data: unknown) {
  listeners.get(event)?.forEach(fn => fn(data))
}

export function on(event: string, fn: (data: any) => void): () => void {
  const set = listeners.get(event) ?? new Set()
  listeners.set(event, set.add(fn))
  return () => set.delete(fn)
}

/** Show another page of the app in a new browser tab, signed in like this one. */
export const openTab = (page: string) => open(`/${page}#${token()}`, '_blank', 'noopener')

/** Fires `open` and `closed`, and keeps trying to reconnect. */
export function connect() {
  const ws = new WebSocket(`ws://${location.host}/_heddle/socket?${token()}`)
  ws.binaryType = 'arraybuffer'
  ws.onopen = () => {
    socket = ws
    retry = 0
    fire('open', null)
  }
  ws.onmessage = ({ data }) => {
    if (typeof data !== 'string') return receive(data)
    const message = JSON.parse(data)
    if (message.event) return fire(message.event, message.data)
    const reply = waiting.get(message.id)
    waiting.delete(message.id)
    if (message.error !== undefined) reply?.reject(new Error(message.error))
    else reply?.resolve(message.ok)
  }
  ws.onclose = () => {
    socket = null
    sinks.clear()
    waiting.forEach(r => r.reject(new Error('Lost the connection to the core')))
    waiting.clear()
    fire('closed', null)
    setTimeout(connect, Math.min(4000, 250 * 2 ** retry++))
  }
}

export function call<T = void>(cmd: string, args: object = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!socket) return reject(new Error('Not connected to the core'))
    const id = nextId++
    waiting.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, cmd, args }))
  })
}

function send(op: number, number: number, data = new Uint8Array()) {
  const out = new Uint8Array(5 + data.length)
  out[0] = op
  new DataView(out.buffer).setUint32(1, number)
  out.set(data, 5)
  socket?.send(out)
}

function receive(buffer: ArrayBuffer) {
  const id = new DataView(buffer).getUint32(0)
  const data = new Uint8Array(buffer, 4)
  const from = socket
  // Acknowledged once drawn, so a flood pauses the program, not the window.
  const done = () => from === socket && send(1, data.length)
  const sink = sinks.get(id)
  if (sink) sink(data, done)
  else done()
}

/** Replay a terminal's output, then follow it live. */
export async function attach(id: number, sink: Sink) {
  // `waiting` resolves in a microtask, which runs before the next message.
  await call('heddle.attach', { id })
  sinks.set(id, sink)
}

export function detach(id: number) {
  sinks.delete(id)
  if (socket) void call('heddle.detach', { id }).catch(() => {})
}

export function type(id: number, text: string) {
  send(0, id, encoder.encode(text))
}

export function resize(id: number, cols: number, rows: number) {
  if (socket) void call('heddle.resize', { id, cols, rows }).catch(() => {})
}

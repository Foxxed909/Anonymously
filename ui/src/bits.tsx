/** Small shared pieces. */
import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { call } from './heddle'
import { Icon, type IconName } from './icons'
import { type Action, bound, print } from './keys'
import { attempt, prefs, pulses, type Thread, moodOf, describe } from './state'

export const mac = navigator.platform.startsWith('Mac')
/** The shortcut for an action, as it is written on this system. */
export const chord = (action: Action) => print(bound(action, prefs.value.keys, mac), mac)

export interface MenuItem { key: string; name: string; note?: string; icon?: IconName; on?: boolean; bad?: boolean; run: () => void }

/** A button that opens a list of choices. */
export function Menu({ label, title, items, up, className = 'chip', align = 'left', free }: {
  label: ComponentChildren; title: string; items: (MenuItem | string)[]; up?: boolean; className?: string; align?: 'left' | 'right'
  free?: { value: string; hint: string; set: (value: string) => void }
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // Above everything, so that no scrolling panel around it can cut it off.
  useLayoutEffect(() => {
    const el = list.current
    if (!open || !el) return
    el.showPopover?.()
    const from = box.current!.getBoundingClientRect()
    const [w, h] = [el.offsetWidth, el.offsetHeight]
    const below = innerHeight - from.bottom - 14
    const above = from.top - 14
    const rises = up ? above >= h || above > below : below < h && above > below
    el.style.maxHeight = `${Math.min(420, rises ? above : below)}px`
    el.style.top = `${rises ? from.top - 6 - Math.min(h, above, 420) : from.bottom + 6}px`
    el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, align === 'right' ? from.right - w : from.left))}px`
    el.style.transformOrigin = `${align} ${rises ? 'bottom' : 'top'}`
  }, [open])
  useEffect(() => {
    if (!open) return
    // Only when what it hangs on moves, not when some other panel scrolls.
    const gone = (e: Event) => (e.type === 'resize' || (e.target as Node).contains(box.current)) && setOpen(false)
    addEventListener('resize', gone)
    addEventListener('scroll', gone, true)
    return () => {
      removeEventListener('resize', gone)
      removeEventListener('scroll', gone, true)
    }
  }, [open])
  useEffect(() => {
    if (!open) return
    box.current?.querySelector<HTMLElement>('[role=menu] [aria-checked=true], [role=menu] button, [role=menu] input')?.focus({ preventScroll: true })
    const away = (e: Event) => !box.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [open])
  const keys = (e: KeyboardEvent) => {
    if (!open) return
    if (e.key === 'Escape') {
      setOpen(false)
      box.current?.querySelector('button')?.focus()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const all = [...box.current!.querySelectorAll<HTMLElement>('[role=menu] button')]
      all[(all.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <div class="menu" ref={box} onKeyDown={keys}>
      <button type="button" class={className} aria-haspopup="menu" aria-expanded={open} title={title} aria-label={title} onClick={() => setOpen(!open)}>{label}</button>
      {open && (
        <div role="menu" class="pop" ref={list} popover="manual">
          {items.map(item => typeof item === 'string' ? <h4 key={item}>{item}</h4> : (
            <button
              type="button" role={item.on === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.on} key={item.key} class={item.bad ? 'bad' : ''}
              onClick={() => {
                setOpen(false)
                item.run()
              }}
            >
              {item.icon && <Icon name={item.icon} size={15} />}
              <span>{item.name}{item.note && <small>{item.note}</small>}</span>
              {item.on && <Icon name="check" size={14} />}
            </button>
          ))}
          {free && (
            <input
              value={free.value} placeholder={free.hint} aria-label={free.hint} spellcheck={false}
              onKeyDown={e => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                free.set(e.currentTarget.value.trim())
                setOpen(false)
              }}
            />
          )}
        </div>
      )}
    </div>
  )
}

/** The thread's own string: flat while quiet, ringing while it prints. */
export function Pulse({ t, width = 46, height = 16 }: { t: Thread; width?: number; height?: number }) {
  const mood = moodOf(t)
  const beats = pulses.value[t.id] ?? []
  const mid = height / 2
  const step = width / 20
  let path = `M0 ${mid}`
  if (mood === 'working') beats.forEach((b, i) => (path += ` Q${(i + 0.5) * step} ${mid + (i % 2 ? 1 : -1) * Math.min(height, b * 3.4)} ${(i + 1) * step} ${mid}`))
  else if (mood === 'asking') path += ` Q${width / 2} ${height * 1.5} ${width} ${mid}`
  else path += ` H${width}`
  return <svg class="pulse" data-mood={mood} width={width} height={height} aria-hidden="true"><path d={path} /></svg>
}

export function State({ t }: { t: Thread }) {
  return <span class="state" data-mood={moodOf(t)}><i />{describe(t)}</span>
}

export function Ring({ share, size = 16, children }: { share: number; size?: number; children?: ComponentChildren }) {
  const r = size / 2 - Math.max(1.5, size / 14)
  const round = 2 * Math.PI * r
  const level = share >= 0.9 ? 'high' : share >= 0.7 ? 'mid' : 'low'
  return (
    <span class="ring" data-level={level} style={{ width: `${size}px`, height: `${size}px` }}>
      <svg width={size} height={size} aria-hidden="true" style={{ strokeWidth: Math.max(2, size / 9) }}>
        <circle cx={size / 2} cy={size / 2} r={r} />
        <circle class="fill" cx={size / 2} cy={size / 2} r={r} stroke-dasharray={`${Math.min(1, share) * round} ${round}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      {children}
    </span>
  )
}

export const short = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : `${n}`)

export function ago(at: number, now = Date.now()) {
  const s = Math.max(0, (now - at) / 1000)
  return s < 45 ? 'just now' : s < 3600 ? `${Math.max(1, Math.round(s / 60))}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`
}
export function until(at: number, now = Date.now()) {
  const m = Math.max(0, Math.round((at - now) / 60000))
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`
}

/** Loads something from the core, again whenever `deps` change. */
export function useCall<T>(cmd: string, args: object, deps: unknown[]): [T | null, string | null, () => void] {
  const [state, set] = useState<[T | null, string | null]>([null, null])
  const [turn, again] = useState(0)
  useEffect(() => {
    let stale = false
    call<T>(cmd, args).then(v => !stale && set([v, null])).catch(e => !stale && set([null, e.message]))
    return () => void (stale = true)
  }, [...deps, turn])
  return [...state, () => again(turn + 1)]
}

/** Hold a thought: records with the system's recorder, transcribed on this computer. */
export function Mic({ add }: { add: (text: string) => void }) {
  const [state, set] = useState<'off' | 'on' | 'busy'>('off')
  const live = useRef(state)
  live.current = state
  const stop = async (keep: boolean) => {
    set('busy')
    const text = await attempt(call<string>('voice.stop', { keep }))
    set('off')
    if (text) add(text)
  }
  useEffect(() => {
    if (state !== 'on') return
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      void stop(false)
    }
    addEventListener('keydown', esc, true)
    return () => removeEventListener('keydown', esc, true)
  }, [state])
  useEffect(() => () => void (live.current === 'on' && call('voice.stop', { keep: false }).catch(() => {})), [])
  const name = state === 'on' ? 'Stop and write it down (Esc cancels)' : state === 'busy' ? 'Writing it down…' : 'Dictate'
  return (
    <button
      type="button" class="ghost mic" data-state={state} title={name} aria-label={name} disabled={state === 'busy'}
      onClick={async () => (state === 'on' ? stop(true) : (await attempt(call('voice.start').then(() => true))) && set('on'))}
    >
      <Icon name="mic" />
    </button>
  )
}

export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: ComponentChildren }) {
  return <div class="none"><Icon name={icon} size={22} /><b>{title}</b>{children && <p>{children}</p>}</div>
}

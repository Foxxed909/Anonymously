/** The cloth that finished threads add up to. Pure, so it can be tested without a canvas. */
import { type Span, worked } from './strings'

export type Weave = 'plain' | 'twill' | 'basket' | 'diamond' | 'herringbone' | 'satin'
const weaves: Record<string, Weave> = { claude: 'twill', codex: 'basket', gemini: 'diamond', opencode: 'herringbone', shell: 'plain' }

/** Does the weft lie on top of the warp here? */
export function over(weave: Weave, x: number, y: number): boolean {
  switch (weave) {
    case 'plain': return (x + y) % 2 === 0
    case 'twill': return (x + y) % 4 < 2
    case 'basket': return ((x >> 1) + (y >> 1)) % 2 === 0
    case 'diamond': return (Math.abs((x % 16) - 8) + Math.abs((y % 16) - 8)) % 4 < 2
    case 'herringbone': return ((x >> 3) % 2 ? x - y + 4096 : x + y) % 4 < 2
    case 'satin': return (x * 2 + y) % 5 > 1
  }
}

export interface Band {
  id: number; weave: Weave; rows: number
  /** How far across it was woven, from 0 to 1. Only merged work goes all the way. */
  reach: number
  /** Where its checkpoints shine, from 0 to 1. */
  flecks: number[]
}
interface Yarn { id: number; agent: string; status: string; created: number; finished: number | null; spans: Span[]; knots: { at: number }[] }

/** One band for each thread, oldest first. The longer an agent worked, the wider. */
export function bands(threads: Yarn[], now: number): Band[] {
  return threads.map(t => {
    const minutes = worked(t.spans) / 60_000
    const end = t.finished ?? now
    const reach = t.status === 'merged' ? 1 : t.status === 'live' ? 0.25 + 0.6 * (1 - Math.exp(-minutes / 12)) : 0.45 + ((t.id * 37) % 30) / 100
    return {
      id: t.id,
      weave: weaves[t.agent] ?? 'satin',
      rows: Math.min(20, Math.round(4 + 2.6 * Math.log2(1 + minutes))),
      reach,
      flecks: t.knots.map(k => Math.min(1, Math.max(0, (k.at - t.created) / Math.max(1, end - t.created))) * reach),
    }
  })
}

/** Where a cut thread ends in one row: every one a little different, and always the same. */
export const fray = (id: number, row: number) => ((id * 31 + row * 17) * 2654435761 >>> 0) % 9

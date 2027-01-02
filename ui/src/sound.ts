/** The loom as an instrument: a plucked string for each thread, and a low hum while its agent works. */

/** A minor pentatonic, so that any of them sound well together. */
const notes = [220, 261.63, 293.66, 329.63, 392, 440]
let audio: AudioContext | null = null
let out: GainNode
const strings = new Map<string, AudioBuffer>()
const drones = new Map<number, GainNode>()
const humming = new Set<number>()
let idle = 0

function desk(): AudioContext {
  // Even silence costs power, so it is switched off once the last note has died away.
  clearTimeout(idle)
  idle = window.setTimeout(() => { if (!humming.size) void audio?.suspend() }, 7000)
  if (audio) {
    // A page may only make a sound once it has been touched.
    if (audio.state === 'suspended') void audio.resume()
    return audio
  }
  const a = (audio = new AudioContext())
  out = a.createGain()
  out.gain.value = 0.8
  const limit = a.createDynamicsCompressor()
  // A room around it, made of fading noise.
  const room = a.createConvolver()
  const length = Math.round(a.sampleRate * 2.4)
  const echo = a.createBuffer(2, length, a.sampleRate)
  for (const side of [0, 1]) {
    const wave = echo.getChannelData(side)
    for (let i = 0; i < length; i++) wave[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3.5
  }
  room.buffer = echo
  const wet = a.createGain()
  wet.gain.value = 0.2
  out.connect(limit)
  out.connect(room).connect(wet).connect(limit)
  limit.connect(a.destination)
  return a
}

/** Karplus and Strong's string: a burst of noise that goes round and is smoothed a little each time. */
function string(a: AudioContext, pitch: number): AudioBuffer {
  const period = Math.round(a.sampleRate / pitch)
  const buffer = a.createBuffer(1, Math.round(a.sampleRate * 2.2), a.sampleRate)
  const wave = buffer.getChannelData(0)
  for (let i = 0; i < wave.length; i++) {
    wave[i] = i < period ? Math.random() * 0.8 - 0.4 : 0.4985 * (wave[i - period] + wave[Math.max(0, i - period - 1)])
  }
  return buffer
}

/** A slack string sinks below its note, which is how you hear that somebody waits for you. */
export function pluck(slot: number, force = 1, slack = false, octave = 0, after = 0) {
  const a = desk()
  const key = `${slot} ${octave}`
  let buffer = strings.get(key)
  if (!buffer) strings.set(key, (buffer = string(a, notes[slot] * 2 ** octave)))
  const source = a.createBufferSource()
  source.buffer = buffer
  const at = a.currentTime + after
  if (slack) {
    source.playbackRate.setValueAtTime(1, at)
    source.playbackRate.exponentialRampToValueAtTime(0.84, at + 0.7)
  }
  const gain = a.createGain()
  gain.gain.value = 0.55 * force
  const pan = a.createStereoPanner()
  pan.pan.value = (slot - 2.5) / 3.4
  source.connect(gain).connect(pan).connect(out)
  source.start(at)
}

/** A thread is tied back in: its note, and the ones that resolve it. */
export const resolve = (slot: number) => [0, 2, 4, 5].forEach((step, i) => pluck((slot + step) % 6, 0.5, false, i > 1 ? 1 : 0, i * 0.11))

/** Keep one string humming, or let it fade at level 0. */
export function hum(slot: number, level: number) {
  let gain = drones.get(slot)
  if (!gain && !level) return
  const a = desk()
  if (!gain) {
    gain = a.createGain()
    gain.gain.value = 0
    const soft = a.createBiquadFilter()
    soft.type = 'lowpass'
    soft.frequency.value = 420
    for (const off of [-5, 4]) {
      const tone = a.createOscillator()
      tone.type = 'triangle'
      tone.frequency.value = notes[slot] / 2
      tone.detune.value = off
      tone.connect(soft)
      tone.start()
    }
    soft.connect(gain).connect(out)
    drones.set(slot, gain)
  }
  if (level) humming.add(slot)
  else humming.delete(slot)
  gain.gain.setTargetAtTime(level * 0.07, a.currentTime, level ? 0.9 : 0.35)
}

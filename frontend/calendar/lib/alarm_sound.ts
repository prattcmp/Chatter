/**
 * Plays an alarm tone in the app (browsers, and previews in Settings): the
 * tone loops at its volume, and with "gradually louder" rises to full over
 * 20 seconds. The apps' notifications
 * play their own copy of the tone (lib/alarm_notifications.ts).
 */
import type { AlarmSound, AlarmVolume } from '@shared/calendar/alarms'

const TONES = import.meta.glob<string>('../sounds/*.wav', {
  eager: true,
  query: '?url',
  import: 'default',
})

const LEVEL: Record<AlarmVolume, number> = { soft: 0.3, medium: 0.6, full: 1 }
const ESCALATE_SECONDS = 20

let context: AudioContext | null = null
const buffers = new Map<string, Promise<AudioBuffer>>()
let playing: { source: AudioBufferSourceNode; gain: GainNode; timer?: number } | null = null

function audio() {
  context ??= new AudioContext()
  return context
}

function load(sound: AlarmSound) {
  // "System default" has no file of its own; in the app it plays the chime.
  const name = sound === 'system' ? 'chime' : sound
  let buffer = buffers.get(name)
  if (!buffer) {
    buffer = fetch(TONES[`../sounds/${name}.wav`])
      .then((r) => {
        if (!r.ok) throw new Error(`No tone ${name}`)
        return r.arrayBuffer()
      })
      .then((data) => audio().decodeAudioData(data))
    buffers.set(name, buffer)
    buffer.catch(() => buffers.delete(name))
  }
  return buffer
}

export function stopTone() {
  if (!playing) return
  clearTimeout(playing.timer)
  try {
    playing.source.stop()
  } catch {
    // Already stopped.
  }
  playing = null
}

/**
 * Plays a tone until stopTone() or `seconds` pass. Browsers allow sound only
 * after the page has been tapped or clicked once; before that this quietly
 * does nothing (the alarm still shows).
 */
export async function playTone(
  sound: AlarmSound,
  volume: AlarmVolume,
  options: { escalates?: boolean; seconds?: number; loop?: boolean } = {}
) {
  stopTone()
  try {
    const ctx = audio()
    if (ctx.state === 'suspended') await ctx.resume()
    const buffer = await load(sound)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.loop = options.loop ?? true
    const gain = ctx.createGain()
    const start = LEVEL[volume]
    gain.gain.setValueAtTime(start, ctx.currentTime)
    if (options.escalates && start < 1) {
      gain.gain.linearRampToValueAtTime(1, ctx.currentTime + ESCALATE_SECONDS)
    }
    source.connect(gain).connect(ctx.destination)
    source.start()
    const current: NonNullable<typeof playing> = { source, gain }
    playing = current
    const seconds = options.seconds ?? 60
    current.timer = window.setTimeout(() => {
      if (playing === current) stopTone()
    }, seconds * 1000)
  } catch (error) {
    console.warn('Alarm tone', error)
  }
}

/** Lets later alarms make sound: call from a tap or click. */
export function unlockAudio() {
  try {
    const ctx = audio()
    if (ctx.state === 'suspended') void ctx.resume()
  } catch {
    // No Web Audio here.
  }
}

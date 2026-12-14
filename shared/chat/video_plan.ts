/**
 * How big to make a video so it fits what can be sent. The limit is on the
 * file we make, not the one picked: a long or 4K clip gets a lower bitrate,
 * then a smaller size, until it fits. Only a very long one can't.
 */
import { MAX_VIDEO_BYTES } from './protocol.js'

/** Room for the MP4's own boxes, and an encoder that overshoots a little. */
const HEADROOM = 0.92
/** Kept for sound, whether it's re-encoded or copied as it is. */
export const AUDIO_BITS = 192_000

/** Longest side, the best bitrate there, and the least that still looks right. */
const RUNGS = [
  { side: 1920, best: 4_000_000, least: 1_500_000 },
  { side: 1280, best: 2_500_000, least: 800_000 },
  { side: 854, best: 1_200_000, least: 300_000 },
] as const

export type VideoPlan = { width: number; height: number; bitrate: number }

/** Even sizes: H.264 needs them. */
const even = (value: number) => Math.max(2, Math.round(value / 2) * 2)

/**
 * The size and video bitrate for a clip of `duration` seconds shown at
 * `width`×`height`, or null if it's too long to fit at any of them.
 */
export function planVideo(
  duration: number,
  width: number,
  height: number,
  hasAudio: boolean,
  maxBytes = MAX_VIDEO_BYTES
): VideoPlan | null {
  if (!(duration > 0) || !(width > 0) || !(height > 0)) return null
  const budget = (maxBytes * 8 * HEADROOM) / duration - (hasAudio ? AUDIO_BITS : 0)
  const longest = Math.max(width, height)
  // A small clip starts at the smallest rung that holds it, so it isn't
  // given a 1080p bitrate; it's never made larger than it was.
  const holds = RUNGS.findLastIndex((rung) => rung.side >= longest)
  for (const rung of RUNGS.slice(Math.max(0, holds))) {
    const bitrate = Math.floor(Math.min(rung.best, budget))
    if (bitrate < rung.least) continue
    const scale = Math.min(1, rung.side / longest)
    return { width: even(width * scale), height: even(height * scale), bitrate }
  }
  return null
}

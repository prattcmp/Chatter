/**
 * Videos on this side of the encryption: re-encoded small enough to send,
 * and handed back to the person to keep.
 *
 * Re-encoding writes a new MP4 with only the picture and the sound, so
 * where it was filmed, the camera and any other tags stay behind, the same
 * way images are redrawn. The size limit is on what this makes, so any clip
 * someone picks is fine unless it's very long.
 */
import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  CanvasSink,
  Conversion,
  ConversionCanceledError,
  CustomSource,
  Input,
  type InputVideoTrack,
  Mp4OutputFormat,
  Output,
  Quality,
  canEncodeVideo,
} from 'mediabunny'
import type { OutgoingVideo } from '@shared/chat/client'
import { MAX_POSTER_BYTES, MAX_VIDEO_BYTES } from '@shared/chat/protocol'
import { planVideo } from '@shared/chat/video_plan'
import { fileName, saveFile } from '~/lib/images'
import { type SharedVideo, canSaveToPhotos, saveVideoToPhotoLibrary } from '~/lib/native'

/** Picked here, or shared from another app (read a piece at a time). */
export type VideoFile = Blob | SharedVideo

const sourceOf = (file: VideoFile) =>
  file instanceof Blob
    ? new BlobSource(file)
    : new CustomSource({
        getSize: () => file.size,
        read: (start, end) => file.read(start, end),
        prefetchProfile: 'network',
      })

/** Longest side of the still shown before it plays. */
const POSTER_SIDE = 640

export class VideoError extends Error {}

const unsupported = () => new VideoError("This browser can't prepare videos. Try another browser.")

/** Whether this browser can re-encode a video at all. */
export const canPrepareVideos = () =>
  typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined'

async function jpeg(canvas: HTMLCanvasElement | OffscreenCanvas) {
  for (const quality of [0.82, 0.7, 0.55]) {
    const blob =
      'convertToBlob' in canvas
        ? await canvas.convertToBlob({ type: 'image/jpeg', quality })
        : await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (blob && blob.size <= MAX_POSTER_BYTES) return new Uint8Array(await blob.arrayBuffer())
  }
  throw new VideoError("That video's preview couldn't be made.")
}

/**
 * Re-encodes a picked video to H.264 and AAC in a fresh MP4 of at most
 * 200 MB, choosing the bitrate (and if need be a smaller size) from its
 * length so it fits. `onProgress` gets 0 to 1. Aborting `signal` stops it.
 */
export async function prepareVideo(
  file: VideoFile,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal
): Promise<OutgoingVideo> {
  if (!canPrepareVideos()) throw unsupported()
  const input = new Input({ source: sourceOf(file), formats: ALL_FORMATS })
  try {
    return await prepare(input, onProgress, signal)
  } finally {
    input.dispose()
  }
}

type Plan = NonNullable<ReturnType<typeof planVideo>>

async function prepare(
  input: Input,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal
): Promise<OutgoingVideo> {
  let track: InputVideoTrack | null
  let duration: number
  let hasAudio: boolean
  try {
    track = await input.getPrimaryVideoTrack()
    duration = await input.computeDuration()
    hasAudio = Boolean(await input.getPrimaryAudioTrack())
  } catch {
    throw new VideoError("That file isn't a video this browser can open.")
  }
  if (!track || !(await track.canDecode())) {
    throw new VideoError("That file isn't a video this browser can open.")
  }

  const plan = planVideo(duration, track.displayWidth, track.displayHeight, hasAudio)
  if (!plan) throw new VideoError('That video is too long to send. Try a shorter one.')
  if (!(await canEncodeVideo('avc', { width: plan.width, height: plan.height }))) {
    throw unsupported()
  }

  const poster = await posterOf(track)

  // An encoder can overshoot its bitrate: one more go a little lower.
  for (const factor of [1, 0.85]) {
    const bytes = await encode({ ...plan, bitrate: Math.floor(plan.bitrate * factor) })
    if (bytes.length <= MAX_VIDEO_BYTES) {
      onProgress?.(1)
      return { bytes, poster, width: plan.width, height: plan.height, duration }
    }
  }
  throw new VideoError('That video is too long to send. Try a shorter one.')

  async function encode({ width, height, bitrate }: Plan) {
    const target = new BufferTarget()
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
      target,
    })
    const conversion = await Conversion.init({
      input,
      output,
      // Just the picture and the sound: no timed metadata, chapters or depth.
      tracks: 'primary',
      video: {
        width,
        height,
        fit: 'fill',
        codec: 'avc',
        quality: new Quality({ bitrate }),
        // Turned upright in the pixels, not by a flag some players ignore.
        allowTransformationMetadata: false,
        forceTranscode: true,
      },
      // AAC is copied as it is (an iPhone's already is), so a browser
      // without an AAC encoder can still send it. Its size is in AUDIO_BITS.
      audio: { codec: 'aac' },
      // No title, place, date or camera from the original.
      tags: {},
      showWarnings: false,
    })
    if (!conversion.isValid) throw unsupported()
    // Sound this browser can't encode would leave a silent video.
    if (hasAudio && !conversion.utilizedTracks.some((t) => t.isAudioTrack())) {
      throw new VideoError("This browser can't prepare this video's sound. Try another browser.")
    }
    conversion.onProgress = (fraction) => onProgress?.(Math.min(0.99, fraction))
    const cancel = () => void conversion.cancel()
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      signal?.throwIfAborted()
      await conversion.execute()
    } catch (error) {
      if (error instanceof ConversionCanceledError) throw signal?.reason ?? error
      if (error instanceof VideoError || signal?.aborted) throw error
      throw new VideoError("That video couldn't be prepared. Try another one.")
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
    return new Uint8Array(target.buffer!)
  }
}

/** The first frame, as a small JPEG. */
async function posterOf(track: InputVideoTrack) {
  const scale = Math.min(1, POSTER_SIDE / Math.max(track.displayWidth, track.displayHeight))
  const sink = new CanvasSink(track, {
    width: Math.max(2, Math.round(track.displayWidth * scale)),
    height: Math.max(2, Math.round(track.displayHeight * scale)),
    fit: 'fill',
  })
  const frame = await sink.getCanvas(await track.getFirstTimestamp())
  if (!frame) throw new VideoError("That video's preview couldn't be made.")
  return jpeg(frame.canvas)
}

/** "850 KB", "48 MB", "1.4 GB". */
export function formatBytes(bytes: number) {
  if (bytes < 1e6) return `${Math.max(1, Math.round(bytes / 1e3))} KB`
  if (bytes < 1e9) return `${Math.round(bytes / 1e6)} MB`
  return `${(bytes / 1e9).toFixed(1)} GB`
}

/** "1:05", "12:00", "1:02:03". */
export function formatDuration(seconds: number) {
  const total = Math.max(0, Math.round(seconds))
  const [h, m, s] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60]
  const pad = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

/** Like saveImage, for a video: Photos in the app, else share or download. */
export async function saveVideo(
  video: Blob,
  sentAt: string
): Promise<'photos' | 'shared' | 'downloaded' | 'denied' | 'cancelled'> {
  if (canSaveToPhotos()) return (await saveVideoToPhotoLibrary(video)) ? 'photos' : 'denied'
  return saveFile(new File([video], fileName(sentAt, 'video/mp4'), { type: 'video/mp4' }))
}

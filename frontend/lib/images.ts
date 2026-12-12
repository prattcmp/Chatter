/**
 * Images on this side of the encryption: made small enough to send, and
 * handed back to the person to keep.
 */
import type { OutgoingImage } from '@shared/chat/client'
import { MAX_IMAGE_BYTES } from '@shared/chat/protocol'
import { canSaveToPhotos, saveToPhotoLibrary } from '~/lib/native'

/**
 * Longest side, in pixels: full-screen sharp on any phone or laptop, and
 * about half the pixels of a 12-megapixel photo.
 */
const MAX_SIDE = 3072
/** Tried in turn until the image fits; most photos go out at the first. */
const QUALITIES = [0.92, 0.88, 0.82, 0.75, 0.65, 0.5]

type Drawable = ImageBitmap | HTMLCanvasElement

function draw(source: Drawable, width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  // Transparent areas would turn black in a JPEG.
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  context.drawImage(source, 0, 0, width, height)
  return canvas
}

/**
 * Shrinks in halves, then to the exact size. One big step skips most of
 * the pixels and looks soft and jagged; halving averages them all.
 */
function resize(bitmap: ImageBitmap, width: number, height: number) {
  let source: Drawable = bitmap
  let [w, h] = [bitmap.width, bitmap.height]
  while (w / 2 >= width && h / 2 >= height) {
    ;[w, h] = [Math.round(w / 2), Math.round(h / 2)]
    source = draw(source, w, h)
  }
  return draw(source, width, height)
}

/**
 * Redraws a picked image as a JPEG of at most 3072px. Drawing it anew also
 * leaves out everything else the file carried, like where it was taken.
 * Turned the way the camera held it, then saved upright.
 */
export async function prepareImage(file: Blob): Promise<OutgoingImage> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error("That file isn't an image this browser can open.")
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = resize(bitmap, width, height)
  bitmap.close()

  for (const quality of QUALITIES) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality)
    )
    if (!blob) break
    // Leaves room for the padding added when it's sealed.
    if (blob.size < MAX_IMAGE_BYTES - 128 * 1024) {
      return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg', width, height }
    }
  }
  throw new Error('That image is too large to send.')
}

/** A file name for a saved image, by when it was sent. */
const fileName = (sentAt: string, mime: string) =>
  `Chatter ${sentAt.slice(0, 19).replace('T', ' ').replaceAll(':', '-')}.${mime.split('/')[1]}`

function toBase64(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/**
 * Keeps an image outside the chat: in the iPhone's photo library in the
 * app, through the share sheet ("Save Image") where there is one, or as a
 * download. Returns what happened, for the message to show.
 */
export async function saveImage(
  bytes: Uint8Array,
  mime: string,
  sentAt: string
): Promise<'photos' | 'shared' | 'downloaded' | 'denied' | 'cancelled'> {
  if (canSaveToPhotos()) {
    return (await saveToPhotoLibrary(toBase64(bytes))) ? 'photos' : 'denied'
  }
  const file = new File([bytes as BlobPart], fileName(sentAt, mime), { type: mime })
  if (navigator.canShare?.({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ files: [file] })
      return 'shared'
    } catch (error) {
      if ((error as Error).name === 'AbortError') return 'cancelled'
    }
  }
  const url = URL.createObjectURL(file)
  const link = Object.assign(document.createElement('a'), { href: url, download: file.name })
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return 'downloaded'
}

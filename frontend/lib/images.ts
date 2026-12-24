/**
 * Images on this side of the encryption: made small enough to send, and
 * handed back to the person to keep.
 */
import type { OutgoingImage } from '@shared/chat/client'
import { imageDataUrl } from '@shared/safe_url'
import { MAX_IMAGE_BYTES, MAX_PHOTO_BYTES, PHOTO_SIZE, type Photo } from '@shared/chat/protocol'
import { toB64 } from '@shared/e2ee/bytes'
import { canSaveToPhotos, saveToPhotoLibrary, toBase64 } from '~/lib/native'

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

/**
 * A profile picture or group photo: the middle square of the picked image,
 * redrawn as a small JPEG (which also drops where it was taken). It goes
 * inside messages, so it's kept to a few kilobytes.
 */
export async function preparePhoto(file: Blob): Promise<Photo> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error("That file isn't an image this browser can open.")
  }
  const side = Math.min(bitmap.width, bitmap.height)
  const square = await createImageBitmap(
    bitmap,
    Math.floor((bitmap.width - side) / 2),
    Math.floor((bitmap.height - side) / 2),
    side,
    side
  )
  bitmap.close()
  const size = Math.min(PHOTO_SIZE, side)
  const canvas = resize(square, size, size)
  square.close()
  for (const quality of [0.85, 0.75, 0.6, 0.45]) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality)
    )
    if (!blob) break
    if (blob.size <= MAX_PHOTO_BYTES) {
      return { mime: 'image/jpeg', data: toB64(new Uint8Array(await blob.arrayBuffer())) }
    }
  }
  throw new Error("That picture couldn't be made small enough.")
}

/** Where an `<img>` can show a photo from, or undefined if it isn't a plain picture. */
export function photoUrl(photo: Photo) {
  return imageDataUrl(photo.mime, photo.data)
}

/** A file name for a saved image or video, by when it was sent. */
export const fileName = (sentAt: string, mime: string) =>
  `Chatter ${sentAt.slice(0, 19).replace('T', ' ').replaceAll(':', '-')}.${mime.split('/')[1]}`

export type Saved = 'photos' | 'shared' | 'downloaded' | 'denied' | 'cancelled'

/**
 * Keeps an image outside the chat: in the iPhone's photo library in the
 * app, through the share sheet ("Save Image") where there is one, or as a
 * download. Returns what happened, for the message to show.
 */
export async function saveImage(bytes: Uint8Array, mime: string, sentAt: string): Promise<Saved> {
  if (canSaveToPhotos()) {
    return (await saveToPhotoLibrary(toBase64(bytes))) ? 'photos' : 'denied'
  }
  return saveFile(new File([bytes as BlobPart], fileName(sentAt, mime), { type: mime }))
}

/** Through the share sheet on a phone, or else as a download. */
export async function saveFile(file: File): Promise<Saved> {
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

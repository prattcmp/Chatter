/**
 * Images on this side of the encryption: made small enough to send, and
 * handed back to the person to keep.
 */
import type { OutgoingImage } from '@shared/chat/client'
import { MAX_IMAGE_BYTES } from '@shared/chat/protocol'
import { canSaveToPhotos, saveToPhotoLibrary } from '~/lib/native'

/** Longest side, in pixels: sharp on a phone, a fraction of a camera's size. */
const MAX_SIDE = 2048
const QUALITIES = [0.85, 0.75, 0.6, 0.45]

/**
 * Redraws a picked image as a JPEG of at most 2048px. Drawing it anew also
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
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  // Transparent areas would turn black in a JPEG.
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  context.drawImage(bitmap, 0, 0, width, height)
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

/** Telling a message's files apart: a picture inside it, an invite, or a file to list. */

/** Pictures sent inside a message up to this size are shown in it (as data: URLs). */
const INLINE_IMAGE_BYTES = 2 * 1024 * 1024

export type FileInfo = {
  filename: string
  contentType: string
  size: number
  contentId: string | null
}

/** Whether a file is a picture shown inside its message, rather than listed below it. */
export function isInlineImage(file: FileInfo) {
  return (
    Boolean(file.contentId) &&
    file.size <= INLINE_IMAGE_BYTES &&
    file.contentType.startsWith('image/')
  )
}

/** A calendar file sent with a message (an invite), if there is one. */
export function inviteFile<F extends Pick<FileInfo, 'filename' | 'contentType'>>(
  files: F[]
): F | null {
  return (
    files.find(
      (file) =>
        /^(text\/calendar|application\/ics)/i.test(file.contentType) ||
        file.filename.toLowerCase().endsWith('.ics')
    ) ?? null
  )
}

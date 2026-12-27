/**
 * A device's own copy of the vault (VaultStore), as pieces written one after
 * the other: what changed last is in the last one that has it. Sealed with the
 * vault's own key, so what's on the disk says nothing to whoever only has that.
 *
 * Reading it all takes a few large pieces, not one for each message. When most
 * of what's there is out of date, it's written anew.
 */
import { concat, fromUtf8, utf8 } from '../../e2ee/bytes.js'
import { type MailVaultKeys, openPiece, sealPiece } from './seal.js'
import type { Kept, Row, VaultStore } from './vault.js'

/** Where the pieces go. */
export interface Log {
  /** All of them, in order. One that was cut short (the app was stopped) may be left out. */
  read(): Promise<Uint8Array[]>
  add(piece: Uint8Array): Promise<void>
  /** These instead of all there are, or if that fails, as it was. */
  replace(pieces: Uint8Array[]): Promise<void>
}

/** A file, for a log in one. */
export interface LogFile {
  /** Null: it isn't there. */
  read(): Promise<Uint8Array | null>
  append(bytes: Uint8Array): Promise<void>
  /** Anew, or not at all. Null: it goes. */
  write(bytes: Uint8Array | null): Promise<void>
}

/** Pieces one after the other in a file, each with its length before it. */
export class FileLog implements Log {
  private readonly file: LogFile

  constructor(file: LogFile) {
    this.file = file
  }

  async read() {
    const all = await this.file.read()
    if (!all) return []
    const pieces: Uint8Array[] = []
    const view = new DataView(all.buffer, all.byteOffset, all.byteLength)
    let at = 0
    while (at + 4 <= all.length) {
      const end = at + 4 + view.getUint32(at)
      if (end > all.length) break
      pieces.push(all.slice(at + 4, end))
      at = end
    }
    // Cut short when the app was stopped: what's added next mustn't follow that.
    if (at < all.length) await this.replace(pieces)
    return pieces
  }

  add(piece: Uint8Array) {
    return this.file.append(framed(piece))
  }

  replace(pieces: Uint8Array[]) {
    return this.file.write(pieces.length ? concat(...pieces.map(framed)) : null)
  }
}

function framed(piece: Uint8Array) {
  const out = new Uint8Array(4 + piece.length)
  new DataView(out.buffer).setUint32(0, piece.length)
  out.set(piece, 4)
  return out
}

/** Where blobs are kept, sealed as they are on the server. */
export type Blobs = Pick<VaultStore, 'blob' | 'keepBlob' | 'dropBlobs'>

/** For an app's mail engine: the page keeps those that are read there. */
export const NO_BLOBS: Blobs = {
  blob: async () => null,
  keepBlob: async () => {},
  dropBlobs: async () => {},
}

type Piece = { rows: Row[]; seq: number; syncedAt: number }

const ROWS_IN_A_PIECE = 500
/** Out-of-date rows it puts up with, besides as many as are in use. */
const SPARE = 1000

export class LogStore implements VaultStore {
  readonly blob: Blobs['blob']
  readonly keepBlob: Blobs['keepBlob']
  readonly dropBlobs: Blobs['dropBlobs']
  private readonly keys: MailVaultKeys
  private readonly log: Log
  private rows = new Map<string, Row>()
  private written = 0
  private got = { seq: 0, syncedAt: 0 }

  constructor(keys: MailVaultKeys, log: Log, blobs: Blobs = NO_BLOBS) {
    this.keys = keys
    this.log = log
    this.blob = (id) => blobs.blob(id)
    this.keepBlob = (id, sealed) => blobs.keepBlob(id, sealed)
    this.dropBlobs = (ids) => blobs.dropBlobs(ids)
  }

  /** Null if there's nothing, or nothing these keys open: it comes from the server again. */
  async load(): Promise<Kept | null> {
    const pieces = await this.log.read()
    if (!pieces.length) return null
    let last: Piece
    try {
      for (const sealed of pieces) {
        last = JSON.parse(fromUtf8(await openPiece(this.keys, 'local', 'rows', sealed))) as Piece
        this.count(last.rows)
      }
    } catch {
      this.rows.clear()
      this.written = 0
      await this.log.replace([])
      return null
    }
    const { seq, syncedAt } = last!
    this.got = { seq, syncedAt }
    return { rows: [...this.rows.values()], ...this.got }
  }

  private count(rows: Row[]) {
    for (const row of rows) this.rows.set(row.id, row)
    this.written += rows.length
  }

  async save(rows: Row[], seq: number, syncedAt: number, whole = false) {
    if (whole) this.rows.clear()
    this.count(rows)
    const anew = whole || this.written > this.rows.size * 2 + SPARE
    const all = anew ? [...this.rows.values()] : rows
    const pieces: Uint8Array[] = []
    for (let at = 0; at === 0 || at < all.length; at += ROWS_IN_A_PIECE) {
      // How far it got counts only with everything up to there, so with the last one.
      const got = at + ROWS_IN_A_PIECE >= all.length ? { seq, syncedAt } : this.got
      const some: Piece = { rows: all.slice(at, at + ROWS_IN_A_PIECE), ...got }
      pieces.push(await sealPiece(this.keys, 'local', 'rows', utf8(JSON.stringify(some))))
    }
    this.got = { seq, syncedAt }
    if (anew) {
      this.written = this.rows.size
      return this.log.replace(pieces)
    }
    for (const piece of pieces) await this.log.add(piece)
  }
}

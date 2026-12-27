import { appendFile, readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { LogFile } from '../../shared/mail/vault/log_store.js'

/** In the app's own folder, which is there by now. Only the person can read it. */
export const logFile = (path: string): LogFile => ({
  read: () =>
    readFile(path)
      .then((file) => new Uint8Array(file))
      .catch(() => null),
  append: (bytes) => appendFile(path, bytes, { mode: 0o600 }),
  async write(bytes) {
    if (!bytes) return rm(path, { force: true })
    await writeFile(`${path}.tmp`, bytes, { mode: 0o600 })
    await rename(`${path}.tmp`, path)
  },
})

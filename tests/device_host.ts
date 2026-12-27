import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { type NodeSocket, nodeHost as hostOnNode } from '#shared/mail/device/node_host'

/** The certificate Hoodiecrow comes with, made for localhost: for test servers only. */
const folder = join(dirname(createRequire(import.meta.url).resolve('hoodiecrow-imap')), 'cert')
const read = (name: string) => {
  for (const at of [folder, join(folder, '..', '..', 'cert')]) {
    try {
      return readFileSync(join(at, name))
    } catch {}
  }
  throw new Error(`Hoodiecrow has no ${name}`)
}
export const testCertificate = { key: read('server.key'), cert: read('server.crt') }

/** What the mail code runs on, trusting the test servers. `opened`: every connection made, newest last. */
export function nodeHost() {
  const opened: NodeSocket[] = []
  const host = hostOnNode({
    ca: testCertificate.cert,
    opened: (socket) => void opened.push(socket),
  })
  return { host, opened }
}

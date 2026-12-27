/**
 * Where Proton Mail Bridge keeps the key to everything it stores: `pass`,
 * locked with a GnuPG key of its own, in Bridge's folder. Without a place like
 * that, Bridge would keep its accounts unencrypted.
 *
 * The GnuPG key's passphrase comes from APP_KEY, so the folder by itself
 * opens nothing. It's handed to GnuPG over a pipe, never on a command line,
 * and forgotten again once Bridge has started.
 */
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
/** Something to open at each start, to see that the passphrase still fits. */
const CHECK = 'chatter/check'

export type Keys = {
  /** What Bridge has to know to find them. */
  vars: Record<string, string>
  /** Ready for Bridge to use, until lock(). */
  unlock(): Promise<void>
  lock(): Promise<void>
}

export class BridgeKeysError extends Error {}

export default class BridgeKeys implements Keys {
  private home: string
  private store: string

  constructor(
    folder: string,
    private passphrase: string,
    private env: NodeJS.ProcessEnv
  ) {
    this.home = join(folder, 'gnupg')
    this.store = join(folder, 'pass')
    this.env = { ...env, ...this.vars }
  }

  /** What Bridge has to know to find them. */
  get vars() {
    return { GNUPGHOME: this.home, PASSWORD_STORE_DIR: this.store }
  }

  /** Ready for Bridge to use, until lock(). */
  async unlock() {
    try {
      if (!existsSync(join(this.store, `${CHECK}.gpg`))) await this.make()
      await this.preset()
      await this.run('pass', ['show', CHECK])
    } catch (error) {
      await this.lock()
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
      throw new BridgeKeysError(
        missing
          ? 'Proton Mail Bridge needs the packages "pass" and "gnupg" on this server.'
          : 'The keys of Proton Mail Bridge can’t be opened. Was APP_KEY changed? Then delete its folder, and everyone signs in to Proton again.',
        { cause: error }
      )
    }
  }

  /** Forgets the passphrase. */
  async lock() {
    await this.run('gpgconf', ['--kill', 'gpg-agent']).catch(() => undefined)
  }

  private async make() {
    // Left over from a first start that didn't finish: nothing was kept with it yet.
    await rm(this.home, { recursive: true, force: true })
    await rm(this.store, { recursive: true, force: true })
    await mkdir(this.home, { recursive: true, mode: 0o700 })
    // Longer than Bridge takes to start. lock() ends it sooner.
    const forever = 34560000
    await writeFile(
      join(this.home, 'gpg-agent.conf'),
      `allow-preset-passphrase\nmax-cache-ttl ${forever}\ndefault-cache-ttl ${forever}\n`
    )
    const name = 'Chatter Proton Mail Bridge'
    await this.run(
      'gpg',
      [
        ...['--batch', '--pinentry-mode', 'loopback', '--passphrase-fd', '0'],
        ...['--quick-generate-key', name, 'rsa3072', 'encrypt,sign', 'never'],
      ],
      this.passphrase
    )
    const { fingerprint } = await this.key()
    await this.run('pass', ['init', fingerprint])
    await this.preset()
    await this.run('pass', ['insert', '--echo', '--force', CHECK], 'ok\n')
  }

  /** Its key's fingerprint, and the "keygrip" the agent knows it by. */
  private async key() {
    const listing = await this.run('gpg', [
      ...['--batch', '--with-colons', '--with-keygrip', '--list-secret-keys'],
    ])
    const find = (kind: string) =>
      listing
        .split('\n')
        .find((line) => line.startsWith(`${kind}:`))
        ?.split(':')[9]
    const [fingerprint, grip] = [find('fpr'), find('grp')]
    if (!fingerprint || !grip) throw new Error('GnuPG has no key for Bridge')
    return { fingerprint, grip }
  }

  private async preset() {
    const { grip } = await this.key()
    await this.run('gpg-connect-agent', ['/bye'])
    const programs = await this.run('gpgconf', ['--list-dirs', 'libexecdir'])
    await this.run(
      join(programs.trim(), 'gpg-preset-passphrase'),
      ['--preset', grip],
      this.passphrase
    )
  }

  private async run(command: string, args: string[], input?: string) {
    if (input === undefined) {
      const { stdout } = await exec(command, args, { env: this.env })
      return stdout
    }
    return new Promise<string>((resolve, reject) => {
      const child = spawn(command, args, { env: this.env, stdio: ['pipe', 'ignore', 'pipe'] })
      let said = ''
      child.stderr.on('data', (chunk) => (said += chunk))
      child.on('error', reject)
      child.on('close', (code) =>
        code === 0 ? resolve('') : reject(new Error(`${command} failed: ${said.trim()}`))
      )
      child.stdin.on('error', () => undefined)
      child.stdin.end(input)
    })
  }
}

export const bridgeKeys = (folder: string, passphrase: string, env: NodeJS.ProcessEnv): Keys =>
  new BridgeKeys(folder, passphrase, env)

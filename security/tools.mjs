/**
 * The two scanners, at fixed versions with fixed checksums:
 *
 *   pnpm security:install
 *
 * downloads them once into ~/.cache/chatter-security. Nothing else on the
 * computer changes. ZAP also needs Java 17 or newer, which this only checks for.
 *
 * To move to a newer version, change it here with its checksum: Opengrep's
 * releases are signed (cosign), ZAP lists its checksums in
 * github.com/zaproxy/zap-admin → ZapVersions.xml.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const OPENGREP = '2.2.0'
const ZAP = '2.17.1'
const OPENGREP_FILES = {
  'darwin-arm64': [
    'opengrep_osx_arm64',
    'd7883ca87e3f6370cf3c86719ac478c688bbc91a6a959b52ed513b4e55f26618',
  ],
  'darwin-x64': [
    'opengrep_osx_x86',
    '764387bef0eab6ce0ce211c4e7c515530a772c1bd08c28e6863963bbe77035fc',
  ],
  'linux-x64': [
    'opengrep_linux_x86',
    'c5c4eaa125fb86348107e90faedee4fb8dfcd69b02eede3d035a7dd798e73a74',
  ],
  'linux-arm64': [
    'opengrep_linux_aarch64',
    '135a399a546e555f386dec49fd66ccd4a569245d0e304b0109974c98d97470ca',
  ],
}
// The Linux package is plain Java and runs on macOS too.
const ZAP_HASH = '422ef5424c291a6ed7154894e83df3f4e6fbad511465c0ceaf0fc47b0eb24a58'

const cache = join(homedir(), '.cache/chatter-security')
export const opengrep = process.env.OPENGREP || join(cache, `opengrep-${OPENGREP}`)
export const zap = process.env.ZAP || join(cache, `ZAP_${ZAP}`, 'zap.sh')

/** Java's major version, or 0 without Java. */
function java() {
  const { stderr = '', stdout = '' } = spawnSync('java', ['-version'], { encoding: 'utf8' })
  return Number(`${stderr}${stdout}`.match(/version "(\d+)/)?.[1] ?? 0)
}

/** What's still missing, in words. */
export function missing({ app = true } = {}) {
  const list = []
  if (!existsSync(opengrep)) list.push('Opengrep is not installed: run `pnpm security:install`.')
  if (app && !existsSync(zap)) list.push('ZAP is not installed: run `pnpm security:install`.')
  if (app && !process.env.ZAP && java() < 17)
    list.push('ZAP needs Java 17 or newer (on a Mac: `brew install --cask temurin`).')
  return list
}

async function download(url, hash) {
  console.log(`… ${url}`)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  const found = createHash('sha256').update(bytes).digest('hex')
  if (found !== hash) throw new Error(`${url} isn't the expected file (its checksum is ${found})`)
  return bytes
}

async function install() {
  mkdirSync(cache, { recursive: true })
  if (!existsSync(opengrep)) {
    const file = OPENGREP_FILES[`${process.platform}-${process.arch}`]
    if (!file) throw new Error(`No Opengrep for ${process.platform} ${process.arch}`)
    const url = `https://github.com/opengrep/opengrep/releases/download/v${OPENGREP}/${file[0]}`
    writeFileSync(`${opengrep}.part`, await download(url, file[1]))
    chmodSync(`${opengrep}.part`, 0o755)
    renameSync(`${opengrep}.part`, opengrep)
  }
  if (!existsSync(zap)) {
    const url = `https://github.com/zaproxy/zaproxy/releases/download/v${ZAP}/ZAP_${ZAP}_Linux.tar.gz`
    const folder = mkdtempSync(join(cache, 'zap-'))
    try {
      writeFileSync(join(folder, 'zap.tgz'), await download(url, ZAP_HASH))
      const tar = spawnSync('tar', ['-xzf', 'zap.tgz'], { cwd: folder, stdio: 'inherit' })
      if (tar.status !== 0) throw new Error('ZAP could not be unpacked')
      renameSync(join(folder, `ZAP_${ZAP}`), join(cache, `ZAP_${ZAP}`))
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await install()
  const left = missing()
  for (const line of left) console.error(`✗ ${line}`)
  if (left.length) process.exit(1)
  console.log(`✓ Opengrep ${OPENGREP} and ZAP ${ZAP} are ready`)
}

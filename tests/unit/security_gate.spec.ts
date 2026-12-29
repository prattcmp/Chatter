import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import app from '@adonisjs/core/services/app'
import { test } from '@japa/runner'

/**
 * security/gate.mjs in a small project of its own, with stand-ins for Opengrep
 * and Claude Code. What matters is what the gate lets through: with nobody
 * watching, a "fix" that only hides a finding must never be deployed.
 */

/** Finds every line with BAD, and the bug the gate plants in its copy. */
const OPENGREP = `#!/usr/bin/env node
const { readFileSync, writeFileSync, globSync, existsSync } = require('node:fs')
const output = process.argv.find((arg) => arg.startsWith('--json-output=')).split('=')[1]
if (process.env.SCANNER === 'broken') process.exit(2)
const results = []
for (const path of globSync('{app,shared}/**/*.ts')) {
  readFileSync(path, 'utf8').split('\\n').forEach((lines, index) => {
    const planted = path === 'app/services/planted.ts' && lines.includes('rawQuery')
    if (planted ? process.env.SCANNER !== 'blind' : /BAD/.test(lines))
      results.push({ check_id: 'rules.bad', path, start: { line: index + 1 }, extra: { lines, message: 'Bad' } })
  })
}
writeFileSync(output, JSON.stringify({ results, errors: [] }))
const sarif = process.argv.find((arg) => arg.startsWith('--sarif-output='))
if (sarif) writeFileSync(sarif.split('=')[1], JSON.stringify({ runs: [] }))
process.exit(results.length ? 1 : 0)
`

/** Does what FIX says, in the folder it was started in. */
const CLAUDE = `#!/usr/bin/env node
const { writeFileSync, rmSync, mkdirSync, symlinkSync, existsSync } = require('node:fs')
if (existsSync('.env')) throw new Error('It can see .env')
new Function('writeFileSync', 'rmSync', 'mkdirSync', 'symlinkSync', process.env.FIX || '')(
  writeFileSync, rmSync, mkdirSync, symlinkSync)
console.log(JSON.stringify({ is_error: process.env.CLAUDE_FAILS === 'yes', result: 'Done' }))
`

const GOOD = `writeFileSync('app/one.ts', 'export const one = 1\\n')`

test.group('Security gate', (group) => {
  let root: string

  group.each.setup(() => {
    root = mkdtempSync(join(tmpdir(), 'gate-test-'))
    const write = (path: string, text: string) => {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    cpSync(app.makePath('security'), join(root, 'security'), { recursive: true })
    write('security/baseline.json', '[]\n')
    write('package.json', '{ "type": "module" }\n')
    write('.gitignore', 'tmp\n.env\n')
    write('.env', 'SECRET=1\n')
    write('app/one.ts', 'export const one = BAD\n')
    write('shared/e2ee/keys.ts', 'export const key = 1\n')
    write('tests/one.spec.ts', 'check()\n')
    for (const [name, source] of Object.entries({ opengrep: OPENGREP, claude: CLAUDE })) {
      write(`tmp/${name}.cjs`, source)
      chmodSync(join(root, `tmp/${name}.cjs`), 0o755)
    }
    git('init', '--quiet')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    git('config', 'commit.gpgsign', 'false')
    commit()
    return () => rmSync(root, { recursive: true, force: true })
  })

  const git = (...args: string[]) =>
    spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout.trim()
  const commit = () => {
    git('add', '--all')
    git('commit', '--quiet', '-m', 'Start')
  }
  const read = (path: string) => readFileSync(join(root, path), 'utf8')

  function gate(env: Record<string, string> = {}, ...args: string[]) {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ['security/gate.mjs', '--code-only', ...args],
      {
        cwd: root,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          HOME: root,
          OPENGREP: join(root, 'tmp/opengrep.cjs'),
          CLAUDE: join(root, 'tmp/claude.cjs'),
          SECURITY_CHECKS: 'true',
          ...env,
        },
      }
    )
    return { status, output: stdout + stderr }
  }

  test('a real fix is tested, committed on its own and let through', ({ assert }) => {
    const { status, output } = gate({ FIX: GOOD, SECURITY_CHECKS: '! grep -q BAD app/one.ts' })
    assert.equal(status, 0, output)
    assert.equal(read('app/one.ts'), 'export const one = 1\n')
    assert.equal(git('log', '--format=%s', '-1'), 'Fix what the security scan found')
    assert.equal(git('status', '--porcelain'), '')
    assert.lengthOf(git('worktree', 'list').split('\n'), 1)
  })

  test('nothing new needs no fix', ({ assert }) => {
    writeFileSync(join(root, 'app/one.ts'), 'export const one = 1\n')
    commit()
    const before = git('rev-parse', 'HEAD')
    assert.equal(gate({ CLAUDE_FAILS: 'yes' }).status, 0)
    assert.equal(git('rev-parse', 'HEAD'), before)
  })

  test('refused and undone: {name}')
    .with([
      {
        name: 'an ignore comment',
        fix: `writeFileSync('app/one.ts', 'export const one = 2 // nosemgrep\\n')`,
      },
      {
        name: 'an edited test',
        fix: `${GOOD}; writeFileSync('tests/one.spec.ts', '')`,
      },
      { name: 'a deleted test', fix: `${GOOD}; rmSync('tests/one.spec.ts')` },
      {
        name: 'a looser rule',
        fix: `writeFileSync('security/rules/chatter.yml', 'rules: []')`,
      },
      {
        name: 'an accepted finding',
        fix: `writeFileSync('security/baseline.json', '[1]')`,
      },
      {
        name: 'the encryption code',
        fix: `${GOOD}; writeFileSync('shared/e2ee/keys.ts', 'export const key = 2')`,
      },
      { name: 'a new script', fix: `${GOOD}; writeFileSync('install.sh', 'true')` },
      { name: 'a link out', fix: `${GOOD}; symlinkSync('/etc/hosts', 'app/hosts')` },
      {
        name: 'a rewrite',
        fix: `writeFileSync('app/one.ts', 'export const one = 1\\n'.repeat(500))`,
      },
    ])
    .run(({ assert }, { fix }) => {
      const before = git('rev-parse', 'HEAD')
      const { status, output } = gate({ FIX: fix })
      assert.equal(status, 1, output)
      assert.include(output, 'fix was refused')
      assert.equal(git('rev-parse', 'HEAD'), before)
      assert.equal(git('status', '--porcelain'), '')
      assert.include(read('app/one.ts'), 'BAD')
    })

  test('it stops, with nothing changed: {name}')
    .with([
      { name: 'the finding stays', env: {} as Record<string, string>, says: 'after 3 rounds' },
      {
        name: 'the fix fails the tests',
        env: { FIX: GOOD, SECURITY_CHECKS: 'false' } as Record<string, string>,
        says: 'after 3 rounds',
      },
      {
        name: 'Claude Code fails',
        env: { CLAUDE_FAILS: 'yes' } as Record<string, string>,
        says: 'Claude Code failed',
      },
      {
        name: 'Claude Code is missing',
        env: { CLAUDE: '/nowhere/claude' } as Record<string, string>,
        says: 'gave no answer',
      },
      {
        name: 'the scanner breaks',
        env: { SCANNER: 'broken' } as Record<string, string>,
        says: 'Opengrep failed',
      },
      {
        name: 'the scanner misses the planted bug',
        env: { SCANNER: 'blind' } as Record<string, string>,
        says: 'proves nothing',
      },
    ])
    .run(({ assert }, { env, says }) => {
      const before = git('rev-parse', 'HEAD')
      const { status, output } = gate(env)
      assert.equal(status, 1, output)
      assert.include(output, says)
      assert.equal(git('rev-parse', 'HEAD'), before)
      assert.equal(git('status', '--porcelain'), '')
    })

  test('with uncommitted changes it only reports', ({ assert }) => {
    writeFileSync(join(root, 'app/mine.ts'), 'export const mine = 1\n')
    const { status, output } = gate({ FIX: GOOD })
    assert.equal(status, 1)
    assert.include(output, 'Commit your changes')
    assert.include(read('app/one.ts'), 'BAD')
    assert.isTrue(existsSync(join(root, 'app/mine.ts')))
  })

  test('an accepted finding stays accepted when its line moves, not when it changes', ({
    assert,
  }) => {
    assert.equal(gate({}, '--accept', 'A false alarm').status, 0)
    assert.equal(JSON.parse(read('security/baseline.json'))[0].why, 'A false alarm')
    commit()
    writeFileSync(join(root, 'app/one.ts'), '\n\nexport const one = BAD\n')
    commit()
    assert.equal(gate({}, '--no-fix').status, 0)
    writeFileSync(join(root, 'app/one.ts'), 'export const other = BAD\n')
    commit()
    assert.equal(gate({}, '--no-fix').status, 1)
  })
})

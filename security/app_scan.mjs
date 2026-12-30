/**
 * Attacks a running copy of Chatter with ZAP. The copy is a production build in
 * a temporary folder, on 127.0.0.1 only, with an empty database, its own key and
 * none of your .env: no mail, no sign-in providers, no AI. Never point this at a
 * live server: ZAP writes to and breaks what it scans.
 */
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/** Minutes ZAP may attack for. It's usually done in three. */
const MINUTES = 10

/**
 * A page with a planted bug, only in the copy and only for someone signed in.
 * If ZAP doesn't find it, it was signed out or saw only the app's empty page,
 * and its "nothing found" means nothing.
 */
const PLANTED = '/planted-bug'
const PLANTED_ROUTE = `
router
  .get('${PLANTED}', ({ request, response }) => {
    response.type('html')
    return response.send('<h1>' + request.input('q') + '</h1>')
  })
  .use(middleware.auth())
`

/** These end the session ZAP is signed in with. */
const LEFT_OUT = ['/logout', '/start', '/settings/account', '/settings/sessions']

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer().on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

/** Findings as { tool, rule, path, line, code, message }. Throws when the scan itself failed. */
export async function scanApp({ root, folder, zap, report, run, start }) {
  const must = async (what, ...command) => {
    const { code, output } = await run(...command)
    if (code !== 0) throw new Error(`${what} failed\n${output.slice(-4000)}`)
    return output
  }

  await must('The build', process.execPath, ['ace', 'build'], { cwd: root })
  const app = join(folder, 'app')
  cpSync(join(root, 'build'), app, { recursive: true, filter: (path) => !/\/\.env/.test(path) })
  symlinkSync(join(root, 'node_modules'), join(app, 'node_modules'))
  mkdirSync(join(app, 'tmp'), { recursive: true })
  appendFileSync(join(app, 'start/routes.js'), PLANTED_ROUTE)

  const [port, zapPort] = [await freePort(), await freePort()]
  const url = `http://localhost:${port}`
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: 'production',
    TZ: 'UTC',
    HOST: '127.0.0.1',
    PORT: String(port),
    APP_URL: url,
    APP_KEY: randomBytes(24).toString('base64url'),
    // Everyone is the one local account, so ZAP needs no password.
    AUTH_ENABLED: 'false',
    DB_CONNECTION: 'sqlite',
    DB_DATABASE: 'scan.sqlite3',
    SESSION_DRIVER: 'database',
    LIMITER_STORE: 'memory',
    LOG_LEVEL: 'fatal',
    MAIL_FROM_NAME: 'Chatter',
    MAIL_FROM_ADDRESS: 'no-reply@example.com',
    EMAIL_PRIVATE_SERVERS: 'false',
    LOCAL_AI_ENABLED: 'false',
    LOCAL_AI_DOWNLOADS: 'false',
  }
  const inApp = { cwd: app, env }
  await must('The migration', process.execPath, ['ace', 'migration:run', '--force'], inApp)
  const listed = await must(
    'Listing the routes',
    process.execPath,
    ['ace', 'list:routes', '--json'],
    {
      ...inApp,
      errors: false,
    }
  )
  const routes = join(folder, 'routes.json')
  writeFileSync(routes, listed.slice(listed.indexOf('[')))
  const openapi = join(folder, 'openapi.json')
  const script = join(root, 'security/routes_to_openapi.mjs')
  await must(
    'Describing the routes',
    process.execPath,
    ['--import=@poppinss/ts-exec', script, routes, openapi, url],
    { cwd: root }
  )

  const described = JSON.parse(readFileSync(openapi, 'utf8'))
  described.paths[PLANTED].get.parameters = [
    { name: 'q', in: 'query', schema: { type: 'string' }, example: 'a' },
  ]
  writeFileSync(openapi, JSON.stringify(described))

  const server = start(process.execPath, ['bin/server.js'], inApp)
  try {
    const session = await signIn(url, server)
    await attack({ folder, zap, zapPort, url, openapi, session, must })
    if (!(await session.active()))
      throw new Error('ZAP was signed out while scanning, so this scan proves nothing')
  } finally {
    server.stop()
  }

  const result = JSON.parse(readFileSync(join(folder, 'zap.json'), 'utf8'))
  if (report && existsSync(join(folder, 'zap.html'))) cpSync(join(folder, 'zap.html'), report)
  const findings = result.site
    .flatMap((site) => site.alerts)
    // Medium and high, unless ZAP itself thinks it's a false positive.
    .filter((alert) => Number(alert.riskcode) >= 2 && Number(alert.confidence) > 0)
    .flatMap((alert) =>
      alert.instances.map((instance) => ({
        tool: 'zap',
        rule: `${alert.pluginid} ${alert.name}`,
        path: `${instance.method} ${new URL(instance.uri).pathname}`,
        line: 0,
        code: instance.param,
        message: [
          plain(alert.desc),
          instance.attack && `Attack: ${instance.attack}`,
          instance.evidence && `Evidence: ${instance.evidence}`,
          plain(alert.solution),
        ]
          .filter(Boolean)
          .join('\n'),
      }))
    )
  const planted = `GET ${PLANTED}`
  if (!findings.some(({ path, rule }) => path === planted && rule.startsWith('40012 ')))
    throw new Error('ZAP missed the bug planted in the copy, so this scan proves nothing')
  return findings.filter(({ path }) => path !== planted)
}

const plain = (html = '') =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** Waits for the copy and signs in as its one account. */
async function signIn(url, server) {
  let first
  for (let tries = 0; !first && tries < 60; tries++) {
    if (server.ended()) break
    first = await fetch(`${url}/health`).catch(() => sleep(500))
  }
  if (!first?.ok) throw new Error(`The copy of Chatter didn't start\n${server.output()}`)
  const read = (response) => ({
    cookie: response.headers
      .getSetCookie()
      .find((line) => line.startsWith('adonis-session='))
      ?.split(';')[0],
    csrf: response.headers.get('x-chatter-csrf'),
  })
  const before = read(await fetch(`${url}/app-state`, { headers: { Accept: 'application/json' } }))
  const { cookie, csrf } = read(
    await fetch(`${url}/start`, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Cookie': before.cookie,
        'X-CSRF-Token': before.csrf,
      },
      body: JSON.stringify({ fullName: 'Scan' }),
    })
  )
  const active = async () => {
    const headers = { Accept: 'application/json', Cookie: cookie }
    const response = await fetch(`${url}/app-state`, { headers })
    return Boolean((await response.json()).user)
  }
  if (!cookie || !csrf || !(await active())) throw new Error("Couldn't sign in to the copy")
  return { cookie, csrf, active }
}

async function attack({ folder, zap, zapPort, url, openapi, session, must }) {
  const header = (name, value) => ({
    description: name,
    matchType: 'req_header',
    matchString: name,
    matchRegex: false,
    replacementString: value,
  })
  const report = (template, file) => ({
    type: 'report',
    parameters: { template, reportDir: folder, reportFile: file },
  })
  // ZAP reads YAML, and JSON is YAML.
  const plan = {
    env: {
      contexts: [
        {
          name: 'chatter',
          urls: [url],
          includePaths: [`${url}.*`],
          excludePaths: LEFT_OUT.map((path) => `${url}${path}.*`),
        },
      ],
      parameters: { failOnError: true, progressToStdout: true },
    },
    jobs: [
      { type: 'passiveScan-config', parameters: { scanOnlyInScope: true, maxAlertsPerRule: 10 } },
      {
        type: 'replacer',
        parameters: { deleteAllRules: true },
        rules: [
          header('Cookie', session.cookie),
          header('X-CSRF-Token', session.csrf),
          // Asked for HTML, every address answers with the app's empty page.
          header('Accept', 'application/json'),
        ],
      },
      { type: 'openapi', parameters: { apiFile: openapi, targetUrl: url, context: 'chatter' } },
      { type: 'spider', parameters: { context: 'chatter', url, maxDuration: 1 } },
      { type: 'passiveScan-wait', parameters: { maxDuration: 2 } },
      {
        type: 'activeScan',
        parameters: { context: 'chatter', maxScanDurationInMins: MINUTES, threadPerHost: 10 },
        policyDefinition: {
          defaultStrength: 'low',
          defaultThreshold: 'medium',
          rules: [
            { id: 40026, threshold: 'off' }, // DOM XSS needs a browser.
            { id: 10104, threshold: 'off' }, // User agents: slow, and never a finding here.
            { id: 10106, threshold: 'off' }, // HTTP only: the copy is on 127.0.0.1; the VM's proxy serves HTTPS.
          ],
        },
      },
      { type: 'passiveScan-wait', parameters: { maxDuration: 2 } },
      report('traditional-json', 'zap.json'),
      report('traditional-html', 'zap.html'),
    ],
  }
  writeFileSync(join(folder, 'plan.yaml'), JSON.stringify(plan, null, 2))
  const home = join(folder, 'zap-home')
  await must(
    'ZAP',
    zap,
    [
      '-cmd',
      '-silent',
      '-port',
      String(zapPort),
      '-dir',
      home,
      // Its client add-on runs `firefox -CreateProfile` at start, which can hang
      // for good where Firefox is installed (a Mac). Nothing here needs a browser.
      '-config',
      'selenium.firefoxBinary=/usr/bin/false',
      '-autorun',
      join(folder, 'plan.yaml'),
    ],
    { cwd: folder, ok: [0, 2] } // 2: finished, with warnings.
  )
}

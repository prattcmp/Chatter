/**
 * Reads the code with Opengrep, following input from file to file.
 *
 * It scans a copy, for two reasons: Opengrep only follows imports like
 * `#services/…` when a tsconfig.json lists them under `paths`, and it can't
 * read the <script> of a .vue file. The copy has both, line for line, and
 * leaves the project's own settings alone.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const FOLDERS = ['app', 'config', 'frontend', 'proton', 'providers', 'shared', 'start']

/** The <script> parts of a .vue file as TypeScript, with every line where it was. */
export function vueScript(source) {
  let inside = false
  return source
    .split('\n')
    .map((line) => {
      if (/^<script\b/.test(line)) inside = true
      else if (/^<\/script>/.test(line)) inside = false
      else if (inside) return line
      return ''
    })
    .join('\n')
}

function copy(root, folder, files) {
  for (const file of files) {
    if (!/\.(ts|vue|js|mjs|cjs)$/.test(file) || !existsSync(join(root, file))) continue
    const vue = file.endsWith('.vue')
    const target = join(folder, vue ? `${file}.ts` : file)
    mkdirSync(dirname(target), { recursive: true })
    if (vue) writeFileSync(target, vueScript(readFileSync(join(root, file), 'utf8')))
    else copyFileSync(join(root, file), target)
  }
  const { imports = {} } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const paths = Object.fromEntries(
    Object.entries(imports).map(([name, path]) => [name, [path.replace(/\.js$/, '.ts')]])
  )
  // As in frontend/tsconfig.json.
  Object.assign(paths, { '~/*': ['./frontend/*'], '@shared/*': ['./shared/*'] })
  writeFileSync(
    join(folder, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { baseUrl: '.', paths } })
  )
}

/**
 * A planted bug in the copy, across two files as in the app. A scan that misses
 * it isn't reading the code as it should, so it doesn't count as clean.
 */
const PLANTED = {
  'app/controllers/planted_controller.ts': `import { planted } from '#services/planted'
export default class PlantedController {
  async show({ request }: { request: any }) {
    return planted(request.input('name'))
  }
}
`,
  'app/services/planted.ts': `const db: any = {}
export function planted(name: string) {
  return db.rawQuery('select * from users where name = ' + name)
}
`,
}

/** The same report with the real file names and without the planted bug, for an editor's SARIF viewer. */
function forEditors(file) {
  const report = JSON.parse(readFileSync(file, 'utf8').replaceAll('.vue.ts', '.vue'))
  for (const part of report.runs) {
    part.results = part.results.filter(
      ({ locations }) => !(locations[0].physicalLocation.artifactLocation.uri in PLANTED)
    )
  }
  writeFileSync(file, JSON.stringify(report))
}

/** Findings as { tool, rule, path, line, code, message }. Throws when the scan itself failed. */
export async function scanCode({ root, files, rules, opengrep, folder, sarif, run }) {
  copy(root, folder, files)
  for (const [file, source] of Object.entries(PLANTED)) {
    mkdirSync(dirname(join(folder, file)), { recursive: true })
    writeFileSync(join(folder, file), source)
  }
  const output = join(folder, 'opengrep.json')
  const targets = FOLDERS.filter((name) => existsSync(join(folder, name)))
  const { code, output: log } = await run(
    opengrep,
    [
      'scan',
      ...['--config', rules, '--enable-interfile', '--interfile-depth', '6'],
      // Ignore comments in the code don't count: accepting a finding is a person's call.
      ...['--disable-nosem', '--severity', 'ERROR', '--error', '--quiet'],
      `--project-root=${folder}`,
      `--json-output=${output}`,
      ...(sarif ? [`--sarif-output=${sarif}`] : []),
      ...targets,
    ],
    { cwd: folder }
  )
  if (code > 1 || !existsSync(output)) throw new Error(`Opengrep failed (${code})\n${log}`)
  const { results, errors = [] } = JSON.parse(readFileSync(output, 'utf8'))
  const broken = errors.filter((error) => error.level === 'error')
  if (broken.length) throw new Error(`Opengrep: ${broken[0].message}`)
  if (!results.some((result) => result.path in PLANTED))
    throw new Error('Opengrep missed the bug planted in the copy, so this scan proves nothing')
  if (sarif) forEditors(sarif)
  const found = results.filter((result) => !(result.path in PLANTED))
  return found.map((result) => ({
    tool: 'opengrep',
    rule: result.check_id.split('.').pop(),
    path: result.path.replace(/\.vue\.ts$/, '.vue'),
    line: result.start.line,
    code: result.extra.lines.trim(),
    message: result.extra.message,
  }))
}

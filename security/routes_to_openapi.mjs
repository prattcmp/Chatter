/**
 * Describes Chatter's own routes to ZAP as an OpenAPI file: each path and
 * method, with the fields its VineJS validator (or request.input) takes.
 *
 *   node --import=@poppinss/ts-exec security/routes_to_openapi.mjs <routes.json> <out.json> <url>
 */
import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [routesFile, target, url] = process.argv.slice(2)
const root = process.cwd()

const validators = {}
for (const file of globSync('app/validators/**/*.ts')) {
  for (const [name, value] of Object.entries(await import(pathToFileURL(join(root, file)).href))) {
    try {
      const schema = value?.toJSONSchema?.() ?? value?.schema?.toJSONSchema?.()
      if (schema) validators[name] = schema
    } catch {
      // No JSON schema for this one: its route is scanned without a body.
    }
  }
}

/** What a controller's method reads from the request, as a JSON schema. */
function bodyOf({ moduleNameOrPath, method }) {
  if (!moduleNameOrPath?.startsWith('#controllers/')) return null
  const file = moduleNameOrPath.replace('#controllers/', 'app/controllers/').replace(/\.js$/, '')
  let source
  try {
    source = readFileSync(join(root, `${file}.ts`), 'utf8')
  } catch {
    return null
  }
  const start = source.search(new RegExp(`async ${method}\\(`))
  if (start < 0) return null
  const rest = source.slice(start)
  const end = rest.slice(1).search(/\n {2}(?:private |static )*async \w+\(/)
  const text = end < 0 ? rest : rest.slice(0, end + 1)
  const validator = validators[text.match(/validateUsing\(\s*(\w+)/)?.[1]]
  if (validator) return validator
  const names = [...text.matchAll(/request\.input\('(\w+)'/g)].map((match) => match[1])
  if (!names.length) return null
  return {
    type: 'object',
    properties: Object.fromEntries(names.map((name) => [name, { type: 'string' }])),
  }
}

const paths = {}
const { routes } = JSON.parse(readFileSync(routesFile, 'utf8'))[0]
for (const route of routes) {
  const path = route.pattern.replace(/:(\w+)\??/g, '{$1}').replaceAll('*', 'x')
  const body = bodyOf(route.handler)
  for (const method of route.methods) {
    if (method === 'HEAD') continue
    const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: /id$/i.test(name) ? 'integer' : 'string' },
      example: 1,
    }))
    const operation = { parameters, responses: { 200: { description: 'OK' } } }
    if (body && method === 'GET') {
      for (const name of Object.keys(body.properties ?? {}))
        parameters.push({ name, in: 'query', schema: { type: 'string' }, example: 'a' })
    } else if (body) {
      operation.requestBody = { content: { 'application/json': { schema: body } } }
    }
    paths[path] = { ...paths[path], [method.toLowerCase()]: operation }
  }
}
writeFileSync(
  target,
  JSON.stringify({
    openapi: '3.0.0',
    info: { title: 'Chatter', version: '1' },
    servers: [{ url }],
    paths,
  })
)
process.exit(0)

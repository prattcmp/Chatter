import type { ApiClient } from '@japa/api-client'
import type User from '#models/user'

/**
 * JSON requests the way the app makes them: with a CSRF token, and as
 * `user` if given. `get` takes a query, the others a body.
 */
export function api(client: ApiClient, user?: User) {
  const caller = (method: 'get' | 'post' | 'put' | 'patch' | 'delete') => {
    return (path: string, data?: object) => {
      let request = (client as any)[method](path).accept('json')
      if (method !== 'get') request = request.withCsrfToken()
      if (user) request = request.loginAs(user)
      if (data) request = method === 'get' ? request.qs(data) : request.json(data)
      return request
    }
  }
  return {
    get: caller('get'),
    post: caller('post'),
    put: caller('put'),
    patch: caller('patch'),
    delete: caller('delete'),
  }
}

/**
 * A form sent the way the app's pages send one: with a CSRF token, and
 * stopping at the redirect it answers with. `as` signs someone in, and
 * `session` goes on from what's in it.
 */
export function submit(
  client: ApiClient,
  path: string,
  {
    as,
    session,
    form,
    json,
  }: { as?: User; session?: Record<string, any>; form?: object; json?: object } = {}
) {
  const request = client.post(path).withCsrfToken().redirects(0)
  if (as) request.loginAs(as)
  if (session) request.withSession(session)
  if (form) request.form(form)
  if (json) request.json(json)
  return request
}

/** One value of each thing in a list, to compare them all at once. */
export const pluck = (list: readonly any[], key: string): any[] => list.map((item) => item[key])

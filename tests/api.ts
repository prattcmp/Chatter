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

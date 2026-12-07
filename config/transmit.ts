import { defineConfig } from '@adonisjs/transmit'

/**
 * Server-sent events for chat. Events only ever carry ids and metadata
 * ("a message arrived in conversation 7"); clients fetch the encrypted
 * envelopes themselves. Single-server setup: add a Redis transport here
 * when running more than one instance.
 */
export default defineConfig({
  // Keeps idle connections alive through proxies.
  pingInterval: '30s',
  transport: null,
})

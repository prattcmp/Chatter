import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { api } from '#tests/api'
import config from '@adonisjs/core/services/config'
import LocalAi, { MODELS } from '#services/mail/local_ai'
import { freshMail, localUser } from '#tests/email_helpers'

/** Stands in for Hugging Face: a HEAD with the file's hash and size, then the file. */
function fakeHuggingFace(content: Buffer, options: { hash?: string; ranges?: boolean } = {}) {
  const hash = options.hash ?? createHash('sha256').update(content).digest('hex')
  const requests: { url: string; method: string; range: string | null }[] = []
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    requests.push({ url, method: init.method ?? 'GET', range: headers.get('range') })
    if (init.method === 'HEAD') {
      return new Response(null, {
        status: 302,
        headers: { 'x-linked-etag': `"${hash}"`, 'x-linked-size': String(content.length) },
      })
    }
    const range = headers.get('range')
    if (range && options.ranges !== false) {
      const from = Number(range.replace(/bytes=(\d+)-/, '$1'))
      return new Response(content.subarray(from), { status: 206 })
    }
    return new Response(content, { status: 200 })
  }) as unknown as typeof fetch
  return { fetcher, requests }
}

test.group('Local AI models', (group) => {
  freshMail(group)
  let folder = ''
  group.each.setup(async () => {
    folder = await mkdtemp(join(tmpdir(), 'mailbox-models-'))
    config.set('email.ai.modelsPath', folder)
    return async () => {
      config.set('email.ai.modelsPath', 'tmp/models')
      config.set('email.ai.downloads', true)
      await LocalAi.remove('qwen2.5-0.5b').catch(() => undefined)
      await rm(folder, { recursive: true, force: true })
    }
  })

  test('a download is checked against the published hash, and resumes where it stopped', async ({
    assert,
  }) => {
    const content = Buffer.from('pretend this is a gguf file')
    const { fetcher } = fakeHuggingFace(content)
    LocalAi.startDownload('qwen2.5-0.5b', fetcher)
    await LocalAi.waitForDownload('qwen2.5-0.5b')
    assert.isTrue(await LocalAi.isDownloaded('qwen2.5-0.5b'))
    assert.deepEqual(await readFile(join(folder, 'qwen2.5-0.5b-instruct-q4_k_m.gguf')), content)

    // A damaged download is thrown away.
    const { fetcher: secondFetcher } = fakeHuggingFace(Buffer.from('real'), {
      hash: 'a'.repeat(64),
    })
    LocalAi.startDownload('qwen2.5-0.5b', secondFetcher)
    await assert.rejects(() => LocalAi.waitForDownload('qwen2.5-0.5b'), /damaged/)
    assert.isFalse(await LocalAi.isDownloaded('qwen2.5-0.5b'))
    await assert.rejects(() => stat(join(folder, 'qwen2.5-0.5b-instruct-q4_k_m.gguf.part')))

    // A stopped download resumes where it stopped.
    const secondContent = Buffer.from('0123456789abcdefghij')
    await writeFile(
      join(folder, 'qwen2.5-0.5b-instruct-q4_k_m.gguf.part'),
      secondContent.subarray(0, 8)
    )
    const { fetcher: thirdFetcher, requests } = fakeHuggingFace(secondContent)
    LocalAi.startDownload('qwen2.5-0.5b', thirdFetcher)
    await LocalAi.waitForDownload('qwen2.5-0.5b')
    assert.equal(requests[1].range, 'bytes=8-')
    assert.deepEqual(
      await readFile(join(folder, 'qwen2.5-0.5b-instruct-q4_k_m.gguf')),
      secondContent
    )
  })

  test('every model is 4-bit, and a pinned one that changed is refused before it downloads', async ({
    assert,
  }) => {
    for (const model of MODELS) {
      assert.match(model.file, /q4_k_m\.gguf$/i)
      if (model.repo.startsWith('Qwen/')) continue
      assert.match(model.pinned!.revision, /^[0-9a-f]{40}$/)
      assert.match(model.pinned!.sha256, /^[0-9a-f]{64}$/)
    }

    // A pinned model that changed on Hugging Face is refused before it downloads.
    const { fetcher, requests } = fakeHuggingFace(Buffer.from('something else'))
    LocalAi.startDownload('qwen3-0.6b', fetcher)
    await assert.rejects(() => LocalAi.waitForDownload('qwen3-0.6b'), /isn't the one expected/)
    assert.lengthOf(requests, 1)
    assert.include(requests[0].url, '/resolve/f2d6f9ca53a254cc379437c49e4b2eb447f779df/')
  })

  test('the app lists the models; downloads can be turned off, and asking needs one', async ({
    client,
    assert,
  }) => {
    await localUser()
    const list = await api(client).get('/api/mail/ai/models')
    list.assertStatus(200)
    assert.isTrue(list.body().enabled)
    assert.isTrue(list.body().downloadsAllowed)
    assert.isTrue(
      list
        .body()
        .models.every((m: any) => /^https:\/\/huggingface\.co\/(Qwen|unsloth)\/Qwen/.test(m.source))
    )
    const unknown = await api(client).post('/api/mail/ai/models/not-a-model/download')
    unknown.assertStatus(404)

    // Downloads from the app can be turned off.
    config.set('email.ai.downloads', false)
    const response = await api(client).post('/api/mail/ai/models/qwen2.5-0.5b/download')
    response.assertStatus(403)

    // Asking needs the model downloaded.
    await assert.rejects(
      () =>
        LocalAi.ask('qwen2.5-0.5b', 'Is this spam?', { from: '', to: '', subject: '', body: '' }),
      /isn't downloaded/
    )
  })
})

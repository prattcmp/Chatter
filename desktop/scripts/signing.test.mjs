import assert from 'node:assert/strict'
import { test } from 'node:test'
import { signing } from './signing.mjs'

const MAC = {
  MAC_CERTIFICATE: 'certificate',
  MAC_CERTIFICATE_PASSWORD: ' pass word ',
  APPLE_API_KEY: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----',
  APPLE_API_KEY_ID: 'KEYID',
  APPLE_API_ISSUER_ID: 'issuer\n',
}
const WINDOWS = {
  AZURE_TENANT_ID: 'tenant',
  AZURE_CLIENT_ID: 'client',
  AZURE_CLIENT_SECRET: 'secret',
  AZURE_SIGNING_ENDPOINT: 'https://eus.codesigning.azure.net',
  AZURE_SIGNING_ACCOUNT: 'account',
  AZURE_SIGNING_PROFILE: 'profile',
}

/** As GitHub passes secrets that aren't there. */
const empty = (env) => Object.fromEntries(Object.keys(env).map((name) => [name, '']))

test('without keys nothing is signed, and a Mac app is only sealed', () => {
  for (const env of [{}, empty({ ...MAC, ...WINDOWS })]) {
    const mac = signing('darwin', env)
    assert.equal(mac.signed, false)
    assert.equal(mac.config.mac.identity, '-')
    assert.deepEqual(mac.files, {})
    for (const platform of ['win32', 'linux']) {
      const { signed, config } = signing(platform, env)
      assert.equal(signed, false)
      assert.deepEqual(config, {})
    }
  }
})

test('a Mac app is signed and notarized, or the build fails', () => {
  const { signed, config, env, files } = signing('darwin', { ...MAC, ...empty(WINDOWS) })
  assert.equal(signed, true)
  assert.equal(config.forceCodeSigning, true)
  // Left to electron-builder: the Developer ID in the certificate.
  assert.deepEqual(config.mac, { hardenedRuntime: true, notarize: true })
  assert.equal(env.CSC_LINK, 'certificate')
  assert.equal(env.CSC_KEY_PASSWORD, ' pass word ')
  assert.equal(env.APPLE_API_ISSUER, 'issuer')
  assert.equal(files.APPLE_API_KEY, `${MAC.APPLE_API_KEY}\n`)
})

test('a Windows app is signed by Azure, or the build fails', () => {
  const { signed, config } = signing('win32', { ...WINDOWS, ...empty(MAC) })
  assert.equal(signed, true)
  assert.equal(config.forceCodeSigning, true)
  assert.equal(config.win.azureSignOptions.endpoint, WINDOWS.AZURE_SIGNING_ENDPOINT)
  assert.equal(config.win.azureSignOptions.codeSigningAccountName, 'account')
  assert.equal(config.win.azureSignOptions.certificateProfileName, 'profile')
})

test('with some of the keys the build stops, and says which are missing', () => {
  assert.throws(
    () => signing('darwin', { ...MAC, APPLE_API_KEY: '', APPLE_API_ISSUER_ID: ' ' }),
    /also set APPLE_API_KEY, APPLE_API_ISSUER_ID$/
  )
  assert.throws(
    () => signing('win32', { ...WINDOWS, AZURE_CLIENT_SECRET: '' }),
    /also set AZURE_CLIENT_SECRET$/
  )
})

/**
 * How the installers are signed, by the names in the environment (as secrets
 * on GitHub; README, "Releasing the desktop app"). All of an OS's or none:
 * with some missing the build stops, rather than make an app that people's
 * computers refuse.
 */

/** Apple's: a Developer ID certificate, and a key to have Apple check the app ("notarize"). */
const MAC = [
  'MAC_CERTIFICATE',
  'MAC_CERTIFICATE_PASSWORD',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER_ID',
]

/** Microsoft's Azure Artifact Signing: a sign-in, and which certificate to use. */
const WINDOWS = [
  'AZURE_TENANT_ID',
  'AZURE_CLIENT_ID',
  'AZURE_CLIENT_SECRET',
  'AZURE_SIGNING_ENDPOINT',
  'AZURE_SIGNING_ACCOUNT',
  'AZURE_SIGNING_PROFILE',
]

/** Whether the names are set: all, or none. */
function complete(names, env) {
  const missing = names.filter((name) => !env[name]?.trim())
  if (missing.length > 0 && missing.length < names.length) {
    throw new Error(`To sign the app, also set ${missing.join(', ')}`)
  }
  return missing.length === 0
}

/**
 * For electron-builder: `config` goes on top of electron-builder.yml, `env` in
 * its environment, and so do the paths of `files`, by name.
 */
export function signing(platform, env) {
  const unsigned = { signed: false, config: {}, env: {}, files: {} }

  if (platform === 'darwin') {
    if (!complete(MAC, env)) {
      return {
        ...unsigned,
        // Signed "ad hoc", with no certificate: Apple silicon runs nothing without.
        config: { mac: { identity: '-', hardenedRuntime: false, notarize: false } },
        // It would skip even that when GitHub builds a pull request.
        env: { CSC_FOR_PULL_REQUEST: 'true' },
      }
    }
    return {
      signed: true,
      config: { mac: { hardenedRuntime: true, notarize: true }, forceCodeSigning: true },
      env: {
        CSC_LINK: env.MAC_CERTIFICATE,
        CSC_KEY_PASSWORD: env.MAC_CERTIFICATE_PASSWORD,
        APPLE_API_KEY_ID: env.APPLE_API_KEY_ID.trim(),
        APPLE_API_ISSUER: env.APPLE_API_ISSUER_ID.trim(),
      },
      files: { APPLE_API_KEY: `${env.APPLE_API_KEY.trim()}\n` },
    }
  }

  if (platform === 'win32' && complete(WINDOWS, env)) {
    return {
      signed: true,
      config: {
        win: {
          azureSignOptions: {
            endpoint: env.AZURE_SIGNING_ENDPOINT.trim(),
            codeSigningAccountName: env.AZURE_SIGNING_ACCOUNT.trim(),
            certificateProfileName: env.AZURE_SIGNING_PROFILE.trim(),
            // Asked for, but only used by apps that update themselves.
            publisherName: 'Chatter',
          },
        },
        forceCodeSigning: true,
      },
      env: {},
      files: {},
    }
  }

  return unsigned
}

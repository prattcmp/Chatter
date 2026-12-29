import { assert } from '@japa/assert'
import { apiClient } from '@japa/api-client'
import app from '@adonisjs/core/services/app'
import router from '@adonisjs/core/services/router'
import type { Config } from '@japa/runner/types'
import { pluginAdonisJS } from '@japa/plugin-adonisjs'
import { dbAssertions } from '@adonisjs/lucid/plugins/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { chromium } from 'playwright'
import { browserClient } from '@japa/browser-client'
import { shieldApiClient } from '@adonisjs/shield/plugins/api_client'
import { authApiClient } from '@adonisjs/auth/plugins/api_client'
import { authBrowserClient } from '@adonisjs/auth/plugins/browser_client'
import { sessionApiClient } from '@adonisjs/session/plugins/api_client'
import { sessionBrowserClient } from '@adonisjs/session/plugins/browser_client'
import { deriveLikeTheBrowser } from '#tests/helpers'
import { useNativeCrypto } from '#tests/native_crypto'
import { WAIT_MS, limitExit, limitTime } from '#tests/time_limits'

/**
 * This file is imported by the "bin/test.ts" entrypoint file
 */

/**
 * Configure Japa plugins in the plugins array.
 * Learn more - https://japa.dev/docs/runner-config#plugins-optional
 */
export const plugins: Config['plugins'] = [
  limitTime,
  assert(),
  pluginAdonisJS(app),
  dbAssertions(app),
  // HTTP requests for functional tests, with session, CSRF and login helpers.
  apiClient(),
  sessionApiClient(app),
  shieldApiClient(),
  authApiClient(app),
  /**
   * Browser tests use Playwright's Chromium (`npx playwright install chromium`).
   * Set PLAYWRIGHT_CHANNEL=chrome to use an installed Google Chrome instead.
   */
  browserClient({
    runInSuites: ['browser'],
    async launcher(config) {
      const channel = process.env.PLAYWRIGHT_CHANNEL
      const browser = await chromium.launch({ ...config, channel, timeout: WAIT_MS })
      const newContext = browser.newContext.bind(browser)
      browser.newContext = async (options) => {
        const context = await newContext(options)
        context.setDefaultTimeout(WAIT_MS)
        return context
      }
      return browser
    },
  }),
  sessionBrowserClient(app),
  authBrowserClient(app),
]

/**
 * Configure lifecycle function to run before and after all the
 * tests.
 *
 * The setup functions are executed before all the tests
 * The teardown functions are executed after all the tests
 */
export const runnerHooks: Required<Pick<Config, 'setup' | 'teardown'>> = {
  setup: [() => testUtils.db().migrate()],
  teardown: [limitExit],
}

/**
 * Configure suites by tapping into the test suite instance.
 * Learn more - https://japa.dev/docs/test-suites#lifecycle-hooks
 */
export const configureSuite: Config['configureSuite'] = (suite) => {
  if (suite.name === 'browser') suite.setup(deriveLikeTheBrowser)
  if (suite.name === 'functional') suite.setup(useNativeCrypto)
  if (['browser', 'functional', 'e2e'].includes(suite.name)) {
    return suite.setup(() => testUtils.httpServer().start())
  }

  // No HTTP server in unit tests, but services still build URLs from
  // route names (for example magic links), so register the routes.
  if (suite.name === 'unit') {
    return suite.setup(() => router.commit())
  }
}

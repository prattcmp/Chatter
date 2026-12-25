/**
 * The bridge as the desktop app loads it: bundled with its dependencies
 * into desktop/dist/proton_bridge.cjs (desktop/bridge.vite.config.mts), since
 * the app ships no node_modules. desktop/src/proton.ts uses it.
 */
export { ProtonBridge, newBridgePassword } from './bridge.js'
export { ProtonLogin } from './login.js'
export { emptyState } from './account.js'
export { ProtonApiError } from './api.js'

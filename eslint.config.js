import { configApp } from '@adonisjs/eslint-config'
import { vue } from '@adonisjs/eslint-config/vue'

/**
 * The AdonisJS presets target `inertia/**`. Our frontend lives in
 * `frontend/`, so point their file globs there instead.
 */
const toFrontend = (block) =>
  block.files
    ? { ...block, files: block.files.map((glob) => glob.replace(/^inertia\//, 'frontend/')) }
    : block

export default configApp(
  // The Xcode project and its build output (Capacitor's generated JS).
  { ignores: ['mobile/ios/**', 'desktop/dist/**', 'desktop/www/**', 'desktop/release/**', 'desktop/engine/**'] },
  ...vue.map(toFrontend),
  {
    name: 'Frontend overrides (frontend/)',
    files: ['frontend/**/*.{ts,vue}'],
    rules: {
      '@adonisjs/no-backend-import-in-frontend': ['error'],
    },
  },
  {
    name: 'Frontend TypeScript overrides',
    files: ['frontend/**/*.ts'],
    rules: {
      'vue/component-api-style': 'off',
    },
  }
)

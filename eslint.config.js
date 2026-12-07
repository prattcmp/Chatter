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
  { ignores: ['mobile/ios/**'] },
  ...vue.map(toFrontend),
  {
    name: 'AdonisJS inertia app overrides (frontend/)',
    files: ['frontend/**/*.{ts,vue}'],
    rules: {
      '@adonisjs/no-backend-import-in-frontend': ['error'],
      '@adonisjs/prefer-adonisjs-inertia-link': ['error'],
      '@adonisjs/prefer-adonisjs-inertia-form': ['error'],
    },
  },
  {
    name: 'inertia-vue ts overrides',
    files: ['frontend/**/*.ts'],
    rules: {
      'vue/component-api-style': 'off',
    },
  }
)

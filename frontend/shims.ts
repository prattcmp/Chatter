declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}

/** What the desktop app offers its pages (desktop/src/preload.ts). */
interface Window {
  chatterDesktop?: {
    platform: string
    openWindow(path: string, options: { key: string; title?: string }): Promise<void>
    openInMain(path: string): Promise<void>
    onNavigate(callback: (path: string) => void): void
    onCommand(callback: (command: string) => void): void
    readSession(): Promise<string | null>
    saveSession(jar: string | null): Promise<void>
    onSessionChanged(callback: (jar: string | null) => void): void
    startSignIn(url: string): Promise<boolean>
    onSignIn(callback: (token: string) => void): void
  }
}

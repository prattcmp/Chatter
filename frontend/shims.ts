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
    /** Listens on 127.0.0.1 for the token coming back (desktop/src/handback.ts); its port. Older builds lack it. */
    listenForHandback?(): Promise<number | null>
    /** The same for emailed sign-in links; null when chatter:// links reach the app. Older builds lack it. */
    listenForEmailLink?(): Promise<number | null>
    onSignIn(callback: (token: string) => void): void
    /** The mail engine for mailboxes kept on this computer (desktop/src/engine.ts); older builds lack it. */
    engine?: {
      /**
       * Where it is and its token; null when nothing is kept here yet and
       * `start` is false. `start: true` starts it.
       */
      info(options: {
        start: boolean
      }): Promise<{ origin: string; token: string } | { error: string } | null>
    }
    /** Tells of a newer version (desktop/src/updates.ts), or null; right away and when it changes. Older builds lack it. */
    onUpdate?(callback: (update: { version: string; url: string } | null) => void): void
    /** Mailboxes this computer fetches itself (desktop/src/device_mail.ts); older builds lack it. */
    deviceMail?: import('~/mail/lib/device_mail').Engine
  }
}

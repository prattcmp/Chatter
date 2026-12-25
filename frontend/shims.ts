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
    /** The Proton bridge on this computer (desktop/src/proton.ts); older builds lack it. */
    proton?: DesktopProtonBridge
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
  }
}

type DesktopProtonStep = {
  loginId: string | null
  step: 'human-verification' | 'totp' | 'mailbox-password' | 'done' | null
  /** At 'human-verification': Proton's page for its check (missing in older desktop builds). */
  verifyUrl?: string | null
  error: string | null
}

interface DesktopProtonBridge {
  status(): Promise<
    | {
        imap: { host: string; port: number; security: string }
        smtp: { host: string; port: number; security: string }
        accounts: {
          id: string
          email: string
          addresses: string[]
          connected: boolean
          error: string | null
          messages: number
          password: string
        }[]
      }
    | { error: string }
    | null
  >
  login(username: string, password: string): Promise<DesktopProtonStep>
  continue(
    loginId: string,
    input: { humanVerified?: boolean; totp?: string; mailboxPassword?: string }
  ): Promise<DesktopProtonStep>
  cancel(loginId: string): Promise<void>
  remove(id: string): Promise<void>
}

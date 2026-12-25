/**
 * The iPhone's Keychain, through the app's own plugin
 * (mobile/ios/App/App/SecureStorePlugin.swift): the PIN lock and the saved
 * password. Unavailable in browsers and in app versions without the plugin.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { desktop } from '~/lib/desktop'
import { normalizePasswordId } from '@shared/e2ee/password'
import type { NotificationChat } from '@shared/chat/client'

type Account = { account: string }
/** `key` is null after a wrong PIN. With no tries left, the key is gone. */
type PinResult = { key: string | null; triesLeft: number }

const SecureStore = registerPlugin<{
  pinKey(options: Account): Promise<{ exists: boolean; key: string | null }>
  createPin(options: Account & { pin: string }): Promise<{ key: string }>
  unlockPin(options: Account & { pin: string }): Promise<PinResult>
  changePin(options: Account & { current: string; pin: string }): Promise<PinResult>
  removePin(options: Account): Promise<void>
  passwordStatus(options: Account): Promise<{ available: boolean; saved: boolean }>
  savePassword(options: Account & { password: string }): Promise<void>
  readPassword(options: Account): Promise<{ password: string | null }>
  removePassword(options: Account): Promise<void>
  readSession(): Promise<{ jar: string | null }>
  saveSession(options: { jar: string }): Promise<void>
  removeSession(): Promise<void>
  saveNotificationChats(options: { chats: string }): Promise<void>
  removeNotificationChats(): Promise<void>
}>('SecureStore')

export const hasSecureStore = () =>
  Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('SecureStore')

export const isPin = (text: string) => /^[0-9]{4,6}$/.test(text)

/**
 * The app's cookies for the server (see lib/session_jar.ts). No Face ID:
 * every request needs them. The desktop app keeps them with the system's
 * keychain (desktop/src/main.ts).
 */
export const sessionStore = desktop
  ? {
      read: async () => ({ jar: await desktop!.readSession() }),
      save: (jar: string) => desktop!.saveSession(jar),
      remove: () => desktop!.saveSession(null),
    }
  : {
      read: () => SecureStore.readSession(),
      save: (jar: string) => SecureStore.saveSession({ jar }),
      remove: () => SecureStore.removeSession(),
    }

/**
 * What the notification extension uses to tell which chat a notification
 * is about (`notificationChats` in shared/chat/client.ts), to group them
 * and remind about unread messages. Nothing about who wrote or what.
 */
export const notificationChatStore = {
  save: (chats: NotificationChat[]) =>
    SecureStore.saveNotificationChats({ chats: JSON.stringify(chats) }),
  remove: () => SecureStore.removeNotificationChats(),
}

/** The PIN lock's key for a user's local data (see e2ee/keystore.ts). */
export const pinLock = (userId: number) => {
  const account = `u${userId}`
  return {
    current: () => SecureStore.pinKey({ account }),
    create: (pin: string) => SecureStore.createPin({ account, pin }),
    unlock: (pin: string) => SecureStore.unlockPin({ account, pin }),
    change: (current: string, pin: string) => SecureStore.changePin({ account, current, pin }),
    remove: () => SecureStore.removePin({ account }),
  }
}

/** The password saved on this iPhone, by the id it's salted with. */
export const savedPassword = (passwordId: string) => {
  const account = normalizePasswordId(passwordId)
  return {
    status: async () =>
      hasSecureStore()
        ? SecureStore.passwordStatus({ account }).catch(() => ({ available: false, saved: false }))
        : { available: false, saved: false },
    save: (password: string) => SecureStore.savePassword({ account, password }),
    /** Asks for Face ID, Touch ID or the passcode. Null if that was dismissed. */
    read: async () => {
      const { password } = await SecureStore.readPassword({ account })
      return password
    },
    remove: () => SecureStore.removePassword({ account }),
  }
}

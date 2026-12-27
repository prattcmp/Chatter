import { createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { statfs } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { DateTime } from 'luxon'
import app from '@adonisjs/core/services/app'
import config from '@adonisjs/core/services/config'
import logger from '@adonisjs/core/services/logger'
import MailAccount from '#models/mail/mail_account'
import LocalMailMode from '#services/local_mail_mode'
import ProtonBridgeService from '#services/mail/proton_bridge_service'
import type { BridgeUser, LoginEvent, LoginRefusal } from '#services/mail/proton_mail/bridge_client'
import { bridgeKeys } from '#services/mail/proton_mail/bridge_keys'
import BridgeProcess, {
  type BridgeAddress,
  BridgeNotRunning,
  bridgeAddress,
} from '#services/mail/proton_mail/bridge_process'
import env from '#start/env'

type ProtonMailConfig = {
  /** Bridge's own program. None: Proton Mail isn't offered. */
  bridge: string | null
  /** Where Bridge keeps everything. */
  folder: string
}

export type SignInStep = 'human-verification' | 'totp' | 'mailbox-password' | 'done'
export type SignInResult = {
  id: string
  step: SignInStep
  /** At 'human-verification': Proton's page for its check. */
  verifyUrl: string | null
  account: MailAccount | null
}
export type SignInInput = { humanVerified?: boolean; totp?: string; mailboxPassword?: string }

type SignIn = {
  id: string
  userId: number
  username: string
  /** Only while signing in: Proton's human check needs it a second time. */
  password: string
  step: Exclude<SignInStep, 'done'> | 'credentials'
  /** The step that's being taken now. */
  busy: Promise<unknown> | null
  /** Ends it when nobody goes on with it. */
  timer: NodeJS.Timeout | null
  over: boolean
  /** When it began: nobody keeps the turn longer than SIGN_IN_TIME. */
  began: number
}

/** Why a sign-in didn't work, in words for the page. */
export class ProtonMailError extends Error {
  constructor(
    message: string,
    /** Whether it has to start again, rather than try this step again. */
    readonly over = true
  ) {
    super(message)
  }
}

/** How long someone has for each step. Meanwhile nobody else can sign in. */
const STEP_TIME = 3 * 60_000
/** Proton's human check is on another page, or another device, and can take a few tries. */
const CHECK_TIME = 10 * 60_000
/** While Bridge brings in a mailbox, how often what it has goes into the Email tab. */
const LOOK_EVERY = 60_000
/** Proton can take a while, and the first unlock too. */
const ANSWER_TIME = 90_000
/** A whole sign-in, however many steps and checks it takes. */
const SIGN_IN_TIME = 20 * 60_000
/** After a step went unanswered: how long its answer may still come, while nobody else signs in. */
const QUIET_TIME = 10 * 60_000

/** Proton's own page for its check, and nothing else, is ever opened. */
const CHECK_PAGE = 'https://verify.proton.me/'

const REASONS: Record<LoginRefusal, string> = {
  'password':
    'Wrong user name or password. Your Proton user name can differ from your address: try the one you sign in to Proton with.',
  'free-plan':
    'Proton Mail Bridge only works with a paid Proton Mail plan, and this account hasn’t got one.',
  'connection': 'Proton couldn’t be reached. Try again in a moment.',
  'code': 'Proton didn’t accept that code. Wait for the next one, then try again.',
  'code-abort': 'Proton didn’t accept that code. Start again.',
  'mailbox-password': 'That second password didn’t open the mailbox. Try again.',
  'mailbox-password-abort': 'The mailbox couldn’t be opened. Start again.',
  'human-verification': 'Proton’s check didn’t work out. Start again.',
  'security-key':
    'This account only signs in with a security key, which can’t be used here. Add an authenticator app to it at Proton first.',
}

const addressesOf = (user: BridgeUser) => user.addresses.map((address) => address.toLowerCase())

const EXPIRED = 'This sign-in ran out. Start again.'
/** Bridge says "wrong password" for anything it has no kind for, but then adds what it was. */
const UNKNOWN =
  'Proton didn’t let this sign-in through. Check the user name and password, or try again in a few minutes.'
const TAKEN = 'This Proton account is already connected to someone else’s Chatter account here.'
/** Bridge has it, but under no name or address like the one typed (an alias, say). */
const OTHER_NAME =
  'This Proton account is already connected here. Sign in with its Proton user name or main address.'
const BUSY = 'Someone else is connecting a Proton account right now. Try again in a few minutes.'
const SLOW = 'Proton is slow to answer right now. Try again in a few minutes.'
const NOT_RUNNING =
  'Proton Mail Bridge isn’t running on the Chatter server right now. Try again in a minute.'

/** Proton takes a name with or without its dots, and at any of its own domains. */
export function sameProtonName(a: string, b: string) {
  const plain = (name: string) => {
    const [local, domain] = name.trim().toLowerCase().split('@')
    if (domain && !/^(proton\.me|protonmail\.(com|ch)|pm\.me)$/.test(domain)) {
      return `${local}@${domain}`
    }
    return local.replace(/[._-]/g, '')
  }
  return plain(a) === plain(b)
}

/**
 * Proton Mail, through Proton's own Bridge running on this server. One Bridge
 * holds everyone's accounts: each has its own sign-in at Proton, its own
 * password for Bridge, and its own place in Bridge's store. Which account is
 * whose is in mail_accounts (`bridge_user_id`), and nothing a browser sends
 * can say otherwise.
 *
 * Bridge can only do one sign-in at a time, so people take turns. Someone's
 * Proton password and code are passed on to it and dropped.
 *
 * It runs in the web process (start/proton_mail.ts). Other processes find it by the
 * address it leaves in its folder (mail_connection.ts).
 */
class ProtonMailService {
  private bridge: BridgeProcess | null = null
  /** Tests have their own, for machines without `pass`. */
  keys: typeof bridgeKeys = bridgeKeys
  private signIn: SignIn | null = null
  /** The mailboxes Bridge is bringing in, by its id for each, and when the Email tab last got some. */
  private coming = new Map<string, { share: number; left: number }>()
  private looked = new Map<string, number>()
  /** Bridge's ids for the mailboxes it has finished bringing in, since Chatter started. */
  private brought = new Set<string>()
  /** Accounts that weren't removed from Bridge yet, or are being. */
  private tidying: Promise<void> = Promise.resolve()
  /** Someone turned away while another signed in: they go next, and when they last asked. */
  private waiting: { userId: number; at: number } | null = null
  /** Who had the last turn. */
  private lastTurn: number | null = null
  /** A step went unanswered: until its late answer comes (or doesn't), nobody signs in. */
  private quiet: Promise<void> | null = null

  get config() {
    return config.get<ProtonMailConfig>('email.protonMail')
  }

  /** Whether Proton Mail is offered here: this server has a Bridge to run. */
  get enabled() {
    return Boolean(this.config.bridge) && !LocalMailMode.enabled
  }

  /** The folder of the one Bridge everyone shares. */
  get folder() {
    return `${this.config.folder}/shared`
  }

  /* -------------------------------- Running it ---------------------------- */

  start() {
    if (this.bridge || !this.enabled) return
    this.bridge = new BridgeProcess({
      program: this.config.bridge!,
      folder: this.folder,
      passphrase: createHmac('sha256', env.get('APP_KEY').release())
        .update('proton mail bridge')
        .digest('base64url'),
      keys: this.keys,
      log: (level, message, error) =>
        error ? logger[level]({ err: error }, message) : logger[level](message),
    })
    // Whatever sign-in was under way went with it.
    this.bridge.on('down', () => {
      this.finish()
      this.coming.clear()
      // No late answer comes from a Bridge that's gone.
      this.quiet = null
    })
    this.bridge.on('bringing-in', ({ userId, progress }) => {
      if (progress) {
        this.coming.set(userId, progress)
        this.brought.delete(userId)
      } else {
        this.coming.delete(userId)
        this.brought.add(userId)
      }
      void this.look(userId, progress === null)
    })
    this.bridge.on('ready', () => void this.tidy())
    this.bridge.start()
  }

  async stop() {
    const { bridge } = this
    this.bridge = null
    this.quiet = null
    this.finish()
    await bridge?.stop()
    await this.tidying
  }

  /** Until Bridge is up (tests, and right after a start). */
  async untilUp(timeout?: number) {
    if (!this.bridge) throw new BridgeNotRunning()
    await this.bridge.untilUp(timeout)
  }

  /** Where its IMAP and SMTP servers are now. */
  address(): Promise<BridgeAddress> {
    return bridgeAddress(this.folder)
  }

  /**
   * How far Bridge is with bringing in an account's whole mailbox, newest mail
   * first: it takes hours for a big one. Null when it isn't, or can't be asked.
   */
  bringingIn(account: MailAccount) {
    const progress = account.bridgeUserId && this.coming.get(account.bridgeUserId)
    if (!progress) return null
    return {
      percent: Math.min(99, Math.floor(progress.share * 100)),
      minutesLeft: progress.left > 0 ? Math.ceil(progress.left / 60_000) : null,
    }
  }

  /**
   * Whether Bridge has finished bringing in an account's mailbox: from then
   * on, whatever gets a new number there is new to it (moved, say), however
   * old its date.
   */
  broughtIn(account: MailAccount) {
    return Boolean(account.bridgeUserId && this.brought.has(account.bridgeUserId))
  }

  /** What Bridge has of a mailbox by now goes into the Email tab: now and then, and at the end. */
  private async look(bridgeUserId: string, done: boolean) {
    const now = Date.now()
    if (!done && now - (this.looked.get(bridgeUserId) ?? 0) < LOOK_EVERY) return
    if (done) this.looked.delete(bridgeUserId)
    else this.looked.set(bridgeUserId, now)
    try {
      const account = await MailAccount.findBy('bridgeUserId', bridgeUserId)
      // Still signing in: the next time then.
      if (!account) return void this.looked.delete(bridgeUserId)
      const { default: MailSyncService } = await import('#services/mail/mail_sync_service')
      await MailSyncService.sync(account)
    } catch (error) {
      logger.warn({ err: error }, 'Taking in mail from Proton Mail Bridge failed')
    }
  }

  private get client() {
    if (!this.bridge?.up) throw new ProtonMailError(NOT_RUNNING)
    return this.bridge.client
  }

  /* --------------------------------- Sign-in ------------------------------ */

  /** Step one: the user name and password, to Bridge, which takes them to Proton. */
  async begin(userId: number, username: string, password: string): Promise<SignInResult> {
    const { signIn: other } = this
    if (other && other.userId !== userId) {
      this.wait(userId)
      throw new ProtonMailError(BUSY)
    }
    if (!this.bridge?.up) throw new ProtonMailError(NOT_RUNNING)
    if (this.quiet) throw new ProtonMailError(SLOW)
    // Turns go round: whoever had the last one lets someone who was waiting go first.
    const { waiting } = this
    if (waiting && Date.now() - waiting.at > STEP_TIME) this.waiting = null
    if (this.waiting?.userId === userId) this.waiting = null
    else if (this.waiting && !other && this.lastTurn === userId) throw new ProtonMailError(BUSY)
    // Taken at once, before anything is waited for.
    const mine: SignIn = {
      id: randomBytes(16).toString('base64url'),
      ...{ userId, username, password },
      ...{ step: 'credentials' as const, busy: null, timer: null, over: false },
      began: other?.began ?? Date.now(),
    }
    this.signIn = mine
    this.lastTurn = userId
    if (other) {
      // Its last answer mustn't be taken for this one's.
      await this.drop(other)
      await other.busy?.catch(() => undefined)
    }
    return this.take(mine, async () => {
      await this.ensureRoom(mine)
      return this.after(mine, await this.ask(mine, () => this.client.login(username, password)))
    })
  }

  /** Turned away: they're next. The first to wait keeps that until they try again or give up. */
  private wait(userId: number) {
    const now = Date.now()
    const { waiting } = this
    if (!waiting || waiting.userId === userId || now - waiting.at > STEP_TIME) {
      this.waiting = { userId, at: now }
    }
  }

  /** Another whole mailbox only while the disk has room. One that's here can always be signed in to. */
  private async ensureRoom({ userId, username }: SignIn) {
    const { bavail, bsize } = await statfs(this.folder)
    if (bavail * bsize >= config.get<number>('chatter.storage.minFreeBytes')) return
    const theirs = await MailAccount.query().where({ userId, provider: 'proton' })
    if (theirs.some((account) => sameProtonName(account.emailAddress ?? '', username))) return
    logger.error('Disk nearly full: no new Proton Mail accounts')
    throw new ProtonMailError('This Chatter server has no room for another Proton mailbox now.')
  }

  /** The steps after: Proton's human check, a code, and a second password for the mailbox. */
  async continue(userId: number, id: string, input: SignInInput): Promise<SignInResult> {
    const mine = this.signIn
    if (!mine || mine.id !== id || mine.userId !== userId || mine.over) {
      throw new ProtonMailError(EXPIRED)
    }
    if (mine.busy) throw new ProtonMailError('One moment: the last step is still going.', false)
    const step = () => {
      const { username, password } = mine
      if (mine.step === 'human-verification' && input.humanVerified) {
        return this.client.login(username, password, true)
      }
      if (mine.step === 'totp' && input.totp) return this.client.login2FA(username, input.totp)
      if (mine.step === 'mailbox-password' && input.mailboxPassword) {
        return this.client.loginMailboxPassword(username, input.mailboxPassword)
      }
      throw new ProtonMailError('Fill in what Proton asks for.', false)
    }
    return this.take(mine, async () => this.after(mine, await this.ask(mine, step)))
  }

  /** The person closed it, or went back. */
  async cancel(userId: number, id: string) {
    const mine = this.signIn
    if (mine?.id !== id || mine.userId !== userId) return
    await this.drop(mine)
    await mine.busy?.catch(() => undefined)
    if (this.signIn === mine) this.signIn = null
    // What waited for the turn to end (an account removed meanwhile, say).
    void this.tidy()
  }

  /** One step at a time, and time for the next one after it. */
  private async take(mine: SignIn, work: () => Promise<SignInResult>) {
    if (mine.timer) clearTimeout(mine.timer)
    if (!mine.over && Date.now() - mine.began > SIGN_IN_TIME) await this.drop(mine)
    if (mine.over) {
      if (this.signIn === mine) this.signIn = null
      void this.tidy()
      throw new ProtonMailError(EXPIRED)
    }
    const working = work()
    mine.busy = working
    try {
      return await working
    } catch (error) {
      if (error instanceof ProtonMailError && !error.over && !mine.over) throw error
      await this.drop(mine)
      if (error instanceof ProtonMailError) throw new ProtonMailError(error.message)
      logger.warn({ err: error }, 'Signing in through Proton Mail Bridge failed')
      throw new ProtonMailError('Something went wrong with Proton Mail Bridge. Start again.')
    } finally {
      mine.busy = null
      if (mine.over) {
        if (this.signIn === mine) this.signIn = null
        // Whatever it left there that didn't become an account here.
        void this.tidy()
      } else {
        const time = mine.step === 'human-verification' ? CHECK_TIME : STEP_TIME
        mine.timer = setTimeout(() => void this.cancel(mine.userId, mine.id), time)
        mine.timer.unref()
      }
    }
  }

  /** Nothing more comes of it: Bridge forgets its half too. */
  private async drop(mine: SignIn) {
    if (mine.over) return
    this.end(mine)
    if (this.bridge?.up) await this.bridge.client.abortLogin(mine.username).catch(() => undefined)
  }

  /** Done with: its password goes, and someone else can sign in. */
  private end(mine: SignIn) {
    if (mine.timer) clearTimeout(mine.timer)
    mine.password = ''
    mine.over = true
  }

  /** Bridge stopped: whatever sign-in was under way went with it. */
  private finish() {
    const mine = this.signIn
    if (!mine) return
    this.end(mine)
    if (!mine.busy) this.signIn = null
  }

  /** Asks Bridge something, and waits for what comes of it. */
  private async ask(mine: SignIn, call: () => Promise<void>): Promise<LoginEvent> {
    const { bridge } = this
    if (!bridge?.up) throw new ProtonMailError(NOT_RUNNING)
    const waiting = new AbortController()
    const { signal } = waiting
    const answer = once(bridge, 'login', { signal }) as Promise<[LoginEvent]>
    const down = once(bridge, 'down', { signal }).then(() => {
      throw new ProtonMailError(NOT_RUNNING)
    })
    const late = sleep(ANSWER_TIME, undefined, { signal }).then(() => null)
    for (const each of [answer, down, late]) each.catch(() => undefined)
    try {
      await call()
      const event = await Promise.race([answer, down, late])
      if (event) return event[0]
    } catch (error) {
      if (error instanceof ProtonMailError) throw error
      logger.warn({ err: error }, 'Proton Mail Bridge didn’t take a sign-in')
      throw new ProtonMailError(NOT_RUNNING)
    } finally {
      waiting.abort()
    }
    // It may still answer, and that mustn't be taken for whoever signs in next.
    this.end(mine)
    await bridge.client.abortLogin(mine.username).catch(() => undefined)
    this.hush(bridge)
    throw new ProtonMailError('Proton took too long to answer. Try again in a few minutes.')
  }

  /**
   * Nobody signs in until the late answer has come. Only if it never does is
   * Bridge started afresh: that cuts everyone's Proton mail for a moment.
   */
  private hush(bridge: BridgeProcess) {
    const waited = AbortSignal.timeout(QUIET_TIME)
    const hushed: Promise<void> = once(bridge, 'login', { signal: waited })
      .then(
        () => undefined,
        async () => {
          if (waited.aborted && this.quiet === hushed && bridge.up) await bridge.restart()
        }
      )
      .catch((error) => logger.warn({ err: error }, 'Restarting Proton Mail Bridge failed'))
      .finally(() => {
        if (this.quiet === hushed) this.quiet = null
      })
    this.quiet = hushed
  }

  /**
   * What comes of a step. `fresh`: the human check has just been asked for
   * anew. `cleared`: an account nobody had here was just taken out of Bridge.
   */
  private async after(
    mine: SignIn,
    outcome: LoginEvent,
    fresh = false,
    cleared = false
  ): Promise<SignInResult> {
    const next = (step: Exclude<SignInStep, 'done'>, verifyUrl: string | null = null) => {
      mine.step = step
      return { id: mine.id, step, verifyUrl, account: null }
    }
    if (outcome.kind === 'done') {
      // Given up meanwhile: then it isn't kept either.
      const wanted = !mine.over
      this.end(mine)
      return this.connected(mine, outcome.userId, wanted)
    }
    if (mine.over) throw new ProtonMailError(EXPIRED)
    // At any step: after Proton's human check too, Bridge can find it has the account.
    if (outcome.kind === 'already-in') return this.alreadyIn(mine, cleared)
    if (outcome.kind === 'totp') return next('totp')
    if (outcome.kind === 'mailbox-password') return next('mailbox-password')
    if (outcome.kind === 'human-verification') {
      if (outcome.url.startsWith(CHECK_PAGE)) return next('human-verification', outcome.url)
      logger.warn('Proton Mail Bridge gave another page than Proton’s for the check')
      throw new ProtonMailError(REASONS['human-verification'])
    }
    if (outcome.kind === 'security-key') throw new ProtonMailError(REASONS['security-key'])
    if (outcome.kind !== 'refused') throw new ProtonMailError(REASONS.password)
    // Not finished, or too late: Proton gives another check for the same password.
    if (outcome.reason === 'human-verification' && mine.step === 'human-verification' && !fresh) {
      const { username, password } = mine
      const again = await this.ask(mine, () => this.client.login(username, password))
      return this.after(mine, again, true, cleared)
    }
    // Whatever Proton said that Bridge has no kind for.
    if (outcome.said) logger.warn({ said: outcome.said.slice(0, 300) }, 'A Proton sign-in failed')
    // Two of these can be tried again from here.
    if (outcome.reason === 'mailbox-password') mine.step = 'mailbox-password'
    const again = outcome.reason === 'code' || outcome.reason === 'mailbox-password'
    throw new ProtonMailError(
      outcome.reason === 'password' && outcome.said ? UNKNOWN : REASONS[outcome.reason],
      !again
    )
  }

  /**
   * Bridge has this account and is signed in to it: the password was right,
   * but it hasn't asked for a code. So this alone gives nobody anything:
   * their own account stays as it is, someone else's stays theirs, and one
   * that's nobody's is signed in to from the start.
   */
  private async alreadyIn(mine: SignIn, cleared: boolean): Promise<SignInResult> {
    const has = (user: BridgeUser) =>
      [user.username, ...user.addresses].some((name) => sameProtonName(name, mine.username))
    const users = await this.client.users()
    const user = users.find(has)
    if (!user) {
      // Whose it is can't be told, so nothing is said about that.
      await this.drop(mine)
      throw new ProtonMailError(OTHER_NAME)
    }
    const account = await MailAccount.findBy('bridgeUserId', user.id)
    if (!account && !cleared) {
      // Nobody's here: it starts afresh, once.
      await this.remove(user.id)
      const { username, password } = mine
      return this.after(
        mine,
        await this.ask(mine, () => this.client.login(username, password)),
        false,
        true
      )
    }
    await this.drop(mine)
    // Taken out, and there again at once: nothing more to try here.
    if (!account) throw new ProtonMailError(UNKNOWN)
    if (account.userId === mine.userId) {
      return {
        id: mine.id,
        step: 'done',
        verifyUrl: null,
        account: await this.adopt(account, user, mine),
      }
    }
    throw new ProtonMailError(TAKEN)
  }

  /** Signed in: it's this person's account now, unless it's someone else's already. */
  private async connected(mine: SignIn, bridgeUserId: string, wanted: boolean) {
    const user = await this.client.user(bridgeUserId)
    const owned = await MailAccount.findBy('bridgeUserId', bridgeUserId)
    if (owned && owned.userId !== mine.userId) {
      // It was signed out: it goes back to how its owner left it.
      await this.client.signOutUser(bridgeUserId)
      throw new ProtonMailError(TAKEN)
    }
    if (!wanted) {
      if (!owned) await this.remove(bridgeUserId)
      throw new ProtonMailError(EXPIRED)
    }
    // One from before, which Bridge doesn't have anymore: its mail and settings go on.
    const before =
      owned ??
      (await MailAccount.query()
        .where({ userId: mine.userId, provider: 'proton' })
        .whereIn('emailAddress', [...addressesOf(user), ''])
        .first())
    const account = before ?? new MailAccount()
    // Signed out, Bridge kept what it has. Otherwise it brings in everything now.
    if (!owned) account.bridgeSince = DateTime.now()
    return {
      id: mine.id,
      step: 'done' as const,
      verifyUrl: null,
      account: await this.adopt(account, user, mine),
    }
  }

  /** The Email tab's account for one in Bridge. */
  private async adopt(account: MailAccount, user: BridgeUser, { userId, username }: SignIn) {
    // An account can have several addresses, and a user name that's none of
    // them: it stays the one it was here, else it's the one that was typed.
    const all = addressesOf(user)
    const has = (address: string | null | undefined) =>
      all.find((one) => one === address?.trim().toLowerCase())
    const email = has(account.emailAddress) ?? has(username) ?? all[0] ?? user.username
    if (!account.$isPersisted) {
      account.isDefault = !(await MailAccount.findBy('userId', userId))
    } else if (account.protonAccountId) {
      // From the bridge that was once built into this server.
      await ProtonBridgeService.removeFor(account)
    }
    account.merge({
      ...{ userId, provider: 'proton', protonAccountId: null, bridgeUserId: user.id },
      emailAddress: email,
      displayName: account.displayName ?? null,
      // Where it is changes with every start (mail_connection.ts); that it's Bridge doesn't.
      ...{ imapHost: '127.0.0.1', imapPort: null, imapSecure: false },
      ...{ imapUsername: email, imapPassword: user.password },
      ...{ smtpHost: '127.0.0.1', smtpPort: null, smtpSecure: false },
      ...{ smtpUsername: email, smtpPassword: user.password },
      lastSyncError: null,
    })
    return account.save()
  }

  /* --------------------------------- Removal ------------------------------ */

  /** The mail account went: Bridge signs out of it at Proton and deletes its copy. */
  async removeFor(account: MailAccount) {
    const id = account.bridgeUserId
    if (!id) return
    account.bridgeUserId = null
    await account.save()
    // Not running: tidy() does it at the next start.
    if (!this.bridge?.up) return
    await this.remove(id).catch((error) =>
      logger.warn({ err: error }, 'Taking an account out of Proton Mail Bridge failed')
    )
  }

  /**
   * Takes out of Bridge what's nobody's here (anymore): removed while Bridge
   * was down, or with the Chatter account of its owner.
   */
  tidy() {
    this.tidying = this.tidying.then(async () => {
      try {
        if (!this.bridge?.up) return
        const users = await this.client.users()
        const rows = await MailAccount.query().whereNotNull('bridgeUserId').select('bridgeUserId')
        const kept = new Set(rows.map((row) => row.bridgeUserId))
        // The one being signed in to right now isn't in there yet. It's tidied after.
        if (this.signIn) return
        for (const user of users) if (!kept.has(user.id)) await this.remove(user.id)
      } catch (error) {
        logger.warn({ err: error }, 'Taking an account out of Proton Mail Bridge failed')
      }
    })
    return this.tidying
  }

  /** Removes one, and waits until it's gone. */
  private async remove(id: string) {
    await this.client.removeUser(id)
    for (let tries = 0; tries < 100; tries++) {
      const users = await this.client.users()
      if (!users.some((user) => user.id === id)) return
      await sleep(100)
    }
    throw new Error('Bridge still has an account it was to remove')
  }
}

const service = new ProtonMailService()
export default service

// Bridge goes when Chatter does.
app.terminating(() => service.stop())

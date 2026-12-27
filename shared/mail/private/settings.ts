/**
 * A person's mailboxes and email settings in their vault: labels, folders of
 * their own, templates, senders whose pictures always show, and rules.
 *
 * With an Always on mailbox the Chatter server needs those too, so it keeps
 * them then, and the vault follows (`mirror`). Without one, only the vault has
 * them (`exported` hands them over when that changes).
 */
import { FLAG_COLORS, type FlagColor } from '../flags.js'
import { isAddress } from '../addresses.js'
import { type RuleAction, type RuleCondition, checkRule, ruleMatches } from '../rules.js'
import type { MailVault } from '../vault/vault.js'
import { type PrivateMail, Refused } from './core.js'
import { followRules, ownFolderCalled, rulesInOrder } from './courier.js'
import { discard, newName } from './litter.js'
import type {
  FolderRecord,
  LabelRecord,
  MailboxRecord,
  MessageRecord,
  OwnFolderRecord,
  RemovalRecord,
  RuleRecord,
  SettingsHome,
  TemplateRecord,
  TrustedRecord,
} from './records.js'
import { type Counts, type One, onServer } from './shown.js'
import { blobsOf } from './take_in.js'

const NONE: Counts = { total: 0, unread: 0 }
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)

/** How many of the Inbox's newest messages a rule is tried on, and run on. */
const PREVIEWED = 25
const RUN_ON = 1000
/** Mail that waited longer for the local AI isn't sorted any more: that would be a surprise. */
const WAITS_MS = 30 * 24 * 60 * 60_000
/** So it fits in an item. */
const MAX_TEMPLATE = 50_000

export type RuleForm = {
  name: string
  enabled?: boolean
  match: 'all' | 'any'
  conditions: RuleCondition[]
  actions: RuleAction[]
  stopProcessing?: boolean
}
export type MailboxForm = Partial<Omit<MailboxRecord, 'emailAddress' | 'createdAt' | 'provider'>>

/** The settings as the server has them, or gives them to a copy of itself (MailMirrorController). */
export type Copied = {
  labels: LabelRecord[]
  folders: OwnFolderRecord[]
  rules: RuleRecord[]
  templates: TemplateRecord[]
  trustedSenders: string[]
}

const HOME = 'settings/home'
/** How many messages a new mailbox keeps, as the server's do (models/mail/mail_account.ts). */
const KEEP = 1000

export class PrivateSettings {
  private vault: MailVault
  private mail: PrivateMail

  constructor(mail: PrivateMail) {
    this.mail = mail
    this.vault = mail.vault
  }

  private kept<T extends { id: number }>(kind: string, id: number, gone: string): [string, T] {
    for (const [name, one] of this.vault.all<T>(kind)) if (one.id === id) return [name, one]
    throw new Refused(404, gone)
  }

  private make<T extends object>(kind: string, value: T): T & { id: number } {
    const name = newName(kind)
    const made = { ...value, id: this.vault.numberOf(name) }
    this.vault.set(name, made)
    return made
  }

  private free(kind: string, name: string, what: string, except?: number) {
    for (const [, one] of this.vault.all<{ id: number; name: string }>(kind)) {
      if (one.id !== except && one.name.toLowerCase() === name.toLowerCase()) {
        const message = `You already have a ${what} with that name.`
        throw new Refused(422, [{ field: 'name', message }])
      }
    }
  }

  private named(name: string, most: number) {
    const given = name.trim().slice(0, most)
    if (!given) throw new Refused(422, [{ field: 'name', message: 'Give it a name.' }])
    return given
  }

  /* --------------------------------- Labels --------------------------------- */

  labels() {
    const counts = this.mail.shown.countsBy(({ folder, labelIds }) =>
      folder === 'trash' || folder === 'junk' ? [] : labelIds
    )
    return [...this.vault.all<LabelRecord>('label')]
      .map(([, label]) => ({ ...label, ...(counts.get(label.id) ?? NONE) }))
      .sort(byName)
  }

  addLabel(form: { name: string; color: FlagColor }) {
    const name = this.named(form.name, 60)
    this.free('label', name, 'label')
    return { ...this.make('label', { name, color: form.color }), ...NONE }
  }

  changeLabel(id: number, form: { name: string; color: FlagColor }) {
    const [key] = this.kept<LabelRecord>('label', id, 'That label is gone.')
    const name = this.named(form.name, 60)
    this.free('label', name, 'label', id)
    const label = { id, name, color: form.color }
    this.vault.set(key, label)
    return { ...label, ...NONE }
  }

  /** The label goes; its messages stay where they are. */
  removeLabel(id: number) {
    const [key] = this.kept<LabelRecord>('label', id, 'That label is gone.')
    this.vault.set(key, null)
    this.unlabel((label) => label === id)
  }

  private unlabel(gone: (id: number) => boolean) {
    for (const [name, message] of [...this.vault.all<MessageRecord>('message')]) {
      const labelIds = message.labelIds.filter((id) => !gone(id))
      if (labelIds.length < message.labelIds.length) this.vault.set(name, { ...message, labelIds })
    }
  }

  /* -------------------------- Folders of their own -------------------------- */

  folders() {
    const counts = this.mail.shown.countsBy(({ folder, customFolderId }) =>
      folder === 'custom' && customFolderId ? [customFolderId] : []
    )
    return [...this.vault.all<OwnFolderRecord>('own-folder')]
      .map(([, folder]) => ({ ...folder, ...(counts.get(folder.id) ?? NONE) }))
      .sort(byName)
  }

  private folderName(name: string) {
    const given = this.named(name, 200)
    if (/[\\"*%]/.test(given)) {
      throw new Refused(422, [{ field: 'name', message: 'Leave out \\ " * and %.' }])
    }
    return given
  }

  addFolder(name: string) {
    const given = this.folderName(name)
    this.free('own-folder', given, 'folder')
    return { ...ownFolderCalled(this.vault, given), ...NONE }
  }

  /** A new name in Chatter. The provider's folder keeps its own, and stays linked. */
  renameFolder(id: number, name: string) {
    const [key] = this.kept<OwnFolderRecord>('own-folder', id, 'That folder is gone.')
    const given = this.folderName(name)
    this.free('own-folder', given, 'folder', id)
    this.vault.set(key, { id, name: given })
    return { id, name: given, ...NONE }
  }

  /**
   * The folder goes; its messages move to Archive (at the provider too). The
   * provider's folder isn't deleted: it may hold more mail than Chatter has.
   */
  removeFolder(id: number) {
    const [key] = this.kept<OwnFolderRecord>('own-folder', id, 'That folder is gone.')
    const inside = this.mail.shown.matching({ folder: 'custom', customFolder: id })
    for (const [name, message] of inside) {
      this.vault.set(name, { ...message, folder: 'archive', customFolderId: null })
    }
    for (const [name, one] of [...this.vault.all<FolderRecord>('folder')]) {
      if (one.customFolderId !== id) continue
      this.vault.set(name, { ...one, ignored: true, customFolderId: null })
    }
    this.vault.set(key, null)
    return { moved: inside.length }
  }

  /* -------------------------------- Templates ------------------------------- */

  templates() {
    return [...this.vault.all<TemplateRecord>('template')].map(([, one]) => one).sort(byName)
  }

  addTemplate(form: Omit<TemplateRecord, 'id'>) {
    return this.make('template', this.template(form))
  }

  changeTemplate(id: number, form: Omit<TemplateRecord, 'id'>) {
    const [key] = this.kept<TemplateRecord>('template', id, 'That template is gone.')
    const template = { id, ...this.template(form) }
    this.vault.set(key, template)
    return template
  }

  private template({ name, subject, body }: Omit<TemplateRecord, 'id'>) {
    if (body.length > MAX_TEMPLATE) {
      const message = `A template can be ${MAX_TEMPLATE.toLocaleString('en-US')} characters at most.`
      throw new Refused(422, [{ field: 'body', message }])
    }
    return { name: this.named(name, 100), subject: (subject ?? '').slice(0, 998), body }
  }

  removeTemplate(id: number) {
    this.vault.set(this.kept('template', id, 'That template is gone.')[0], null)
  }

  /* ----------------------------- Trusted senders ---------------------------- */

  trustedSenders() {
    return [...this.vault.all<TrustedRecord>('trusted')].map(([, one]) => one.address).sort()
  }

  trust(typed: string) {
    const address = typed.trim().toLowerCase()
    if (!isAddress(address)) {
      throw new Refused(422, [{ field: 'address', message: 'Check this address.' }])
    }
    this.vault.set(`trusted/${address}`, { address } satisfies TrustedRecord)
  }

  distrust(typed: string) {
    this.vault.set(`trusted/${typed.trim().toLowerCase()}`, null)
  }

  /* ---------------------------------- Rules --------------------------------- */

  rules = () => rulesInOrder(this.vault)

  private rule(form: RuleForm) {
    const checked = checkRule(form)
    if ('error' in checked) throw new Refused(422, checked.error)
    const { enabled = true, match, stopProcessing = false } = form
    return { ...checked, name: this.named(form.name, 100), enabled, match, stopProcessing }
  }

  addRule(form: RuleForm): RuleRecord {
    const last = Math.max(0, ...this.rules().map(({ position }) => position))
    return this.make('rule', { ...this.rule(form), position: last + 1 })
  }

  changeRule(id: number, form: RuleForm) {
    const [key, rule] = this.kept<RuleRecord>('rule', id, 'That rule is gone.')
    const changed = { ...rule, ...this.rule(form) }
    this.vault.set(key, changed)
    return changed
  }

  removeRule(id: number) {
    this.vault.set(this.kept('rule', id, 'That rule is gone.')[0], null)
  }

  orderRules(ids: number[]) {
    for (const [index, id] of ids.entries()) {
      const [key, rule] = this.kept<RuleRecord>('rule', id, 'That rule is gone.')
      if (rule.position !== index + 1) this.vault.set(key, { ...rule, position: index + 1 })
    }
    return this.rules()
  }

  /** Every mailbox's Inbox, also of those left out of the unified one. */
  private inbox(): One[] {
    return [...this.mail.shown.messages()]
      .filter(([, { folder }]) => folder === 'inbox')
      .sort(([, a], [, b]) => (a.date < b.date ? 1 : -1))
  }

  private async matches(rule: Pick<RuleRecord, 'match' | 'conditions'>, message: MessageRecord) {
    const subject = await this.mail.subjectOf(message)
    return ruleMatches(rule, subject, async (condition) => {
      const { ask } = this.mail.around
      if (!ask) throw new Error('Rules that ask the local AI need Chatter’s desktop app.')
      return ask(condition, subject)
    })
  }

  /** What a rule (saved or not) would catch among the Inbox's newest messages, changing nothing. */
  async previewRule(form: RuleForm) {
    const rule = this.rule(form)
    const matches: One[] = []
    let checked = 0
    let error: string | null = null
    for (const one of this.inbox().slice(0, PREVIEWED)) {
      try {
        checked++
        if (await this.matches(rule, one[1])) matches.push(one)
      } catch (trouble) {
        // It would be the same for every message.
        error = (trouble as Error).message
        break
      }
    }
    return { checked, error, matches: matches.map((one) => this.mail.shown.item(one)) }
  }

  /** Runs one rule on the Inbox now. */
  async runRule(id: number) {
    const [, rule] = this.kept<RuleRecord>('rule', id, 'That rule is gone.')
    const inbox = this.inbox().slice(0, RUN_ON)
    let changed = 0
    for (const [name, message] of inbox) {
      if (await this.matches(rule, message)) changed += Number(this.follow(name, [rule]))
    }
    return { checked: inbox.length, changed }
  }

  private follow(name: string, rules: RuleRecord[]) {
    const message = this.vault.get<MessageRecord>(name)
    if (message?.folder !== 'inbox') return false
    const next = { ...message }
    const { changed } = followRules(this.vault, rules, next)
    if (changed) this.vault.set(name, next)
    return changed
  }

  /** New mail whose rules ask the local AI: the person's desktop app has yet to. */
  waiting(now = Date.now()) {
    return this.inbox()
      .filter(([, m]) => m.rulesWaiting && now - Date.parse(m.addedAt) < WAITS_MS)
      .map(([name, m]) => ({ id: this.vault.numberOf(name), rules: m.rulesWaiting! }))
  }

  /** Asks the local AI about one of those, and does what the rules say. */
  async sort(id: number) {
    const [name, message] = this.mail.find(id)
    const left: number[] = []
    const matched: RuleRecord[] = []
    for (const rule of this.rules()) {
      if (!rule.enabled || !message.rulesWaiting?.includes(rule.id)) continue
      try {
        if (await this.matches(rule, message)) matched.push(rule)
      } catch {
        // Its model isn't on this computer: maybe on another.
        left.push(rule.id)
      }
    }
    const now = this.vault.get<MessageRecord>(name)
    // Another computer was first, or it's gone.
    if (!now?.rulesWaiting) return false
    this.vault.set(name, { ...now, rulesWaiting: left.length ? left : null })
    return this.follow(name, matched)
  }

  /* -------------------------------- Mailboxes ------------------------------- */

  mailboxes() {
    const kept = new Map<string, { count: number; oldest: string }>()
    for (const [, { mailbox, source, date }] of this.vault.all<MessageRecord>('message')) {
      if (!mailbox || source !== 'imap') continue
      const one = kept.get(mailbox) ?? { count: 0, oldest: date }
      one.count++
      if (date < one.oldest) one.oldest = date
      kept.set(mailbox, one)
    }
    const unfinished = new Set<string>()
    for (const [, folder] of this.vault.all<FolderRecord>('folder')) {
      if (!folder.backfilled && !folder.ignored) unfinished.add(folder.mailbox)
    }
    return [...this.vault.all<MailboxRecord>('mailbox')]
      .sort(([, a], [, b]) => a.createdAt.localeCompare(b.createdAt))
      .map(([name, box]) => {
        const { count = 0, oldest = null } = kept.get(name) ?? {}
        const room = box.keepCount === null || count < box.keepCount
        return {
          ...box,
          id: this.vault.numberOf(name),
          name,
          label: box.emailAddress,
          kept: count,
          oldestKept: oldest,
          backfilling: room && unfinished.has(name),
        }
      })
  }

  /** Answers with its number. */
  addMailbox(emailAddress: string, provider: MailboxRecord['provider'], form: MailboxForm = {}) {
    const address = emailAddress.trim().toLowerCase()
    if (!isAddress(address)) {
      throw new Refused(422, [{ field: 'emailAddress', message: 'Check this address.' }])
    }
    const all = [...this.vault.all<MailboxRecord>('mailbox')]
    if (all.some(([, box]) => box.emailAddress === address)) {
      throw new Refused(422, 'That mailbox is in Chatter already.')
    }
    const name = newName('mailbox')
    this.vault.set(name, {
      ...{ displayName: null, signature: null, isDefault: !all.length, inUnifiedInbox: true },
      ...{ notify: true, keepCount: KEEP, servers: null },
      ...form,
      ...{ provider, emailAddress: address, createdAt: new Date().toISOString() },
    } satisfies MailboxRecord)
    if (form.isDefault) this.onlyDefault(name)
    return this.vault.numberOf(name)
  }

  private box(id: number): [string, MailboxRecord] {
    const name = this.mail.shown.mailboxCalled(id)
    if (!name) throw new Refused(404, 'That mailbox is gone.')
    return [name, this.vault.get<MailboxRecord>(name)!]
  }

  changeMailbox(id: number, form: MailboxForm) {
    const [name, box] = this.box(id)
    this.vault.set(name, { ...box, ...form })
    if (form.isDefault) this.onlyDefault(name)
  }

  /**
   * It's to be Always on: once the server has it, `leaving` gives its number
   * here, for it to go. (Signing in at the provider leaves the website's page.)
   */
  leave(id: number, leaving: boolean) {
    const [name, box] = this.box(id)
    this.vault.set(name, { ...box, leaving })
  }

  /** The default is another one: `name`, or (null) one that the server fetches. */
  onlyDefault(name: string | null) {
    for (const [one, box] of [...this.vault.all<MailboxRecord>('mailbox')]) {
      if (one !== name && box.isDefault) this.vault.set(one, { ...box, isDefault: false })
    }
  }

  /**
   * A mailbox goes. Its mail stays, in Archive if it wasn't in the unified
   * Inbox. With `mail`, that goes too, but for what the person wrote and hasn't
   * sent (it's Always on from now on: the server brings it in again). Those
   * drafts are then from `now`, the server's number for it.
   */
  removeMailbox(id: number, { mail = false, now }: { mail?: boolean; now?: number } = {}) {
    const [name, box] = this.box(id)
    for (const [one, message] of [...this.vault.all<MessageRecord>('message')]) {
      if (message.mailbox !== name) continue
      const { folder } = message
      const mailbox = now ? onServer(now) : null
      if (mail && folder !== 'drafts' && folder !== 'scheduled') {
        this.vault.set(one, null)
        discard(this.vault, blobsOf(message))
      } else if (folder === 'scheduled') {
        // Nothing would send it any more.
        this.vault.set(one, { ...message, folder: 'drafts', sending: null, mailbox })
      } else if (folder === 'drafts') {
        this.vault.set(one, { ...message, mailbox })
      } else if (folder === 'inbox' && !box.inUnifiedInbox) {
        this.vault.set(one, { ...message, folder: 'archive' })
      }
    }
    for (const [one, folder] of [...this.vault.all<FolderRecord>('folder')]) {
      if (folder.mailbox === name) this.vault.set(one, null)
    }
    for (const [one, removal] of [...this.vault.all<RemovalRecord>('removal')]) {
      if (removal.mailbox === name) this.vault.set(one, null)
    }
    this.vault.set(name, null)
    const next = this.vault.all<MailboxRecord>('mailbox').next()
    if (box.isDefault && !next.done) {
      const [other, record] = next.value
      this.vault.set(other, { ...record, isDefault: true })
    }
  }

  /* ------------------------ Copies of the server's own ----------------------- */

  /**
   * Makes the vault's settings the same as the server's. Labels, rules and
   * templates have the server's ids here, folders their own: a rule that moves
   * mail into one of the server's moves it into the folder of that name.
   */
  mirror(from: Copied) {
    this.alike('label', from.labels, ({ id, name, color }) => ({
      ...{ id, name },
      color: FLAG_COLORS.includes(color) ? color : 'red',
    }))
    const labels = new Set(from.labels.map(({ id }) => id))
    this.unlabel((id) => !labels.has(id))
    this.alike('template', from.templates, ({ id, name, subject, body }) => ({
      ...{ id, name, subject: subject ?? '', body: body ?? '' },
    }))
    const folders = new Map(from.folders.map(({ id, name }) => [id, name]))
    this.alike('rule', from.rules, (rule) => ({
      ...rule,
      actions: rule.actions.flatMap((action): RuleAction[] => {
        if (action.type !== 'move' || action.folder !== 'custom') return [action]
        const name = folders.get(action.customFolderId)
        if (!name) return []
        return [{ ...action, customFolderId: ownFolderCalled(this.vault, name).id }]
      }),
    }))
    const trusted = new Set(from.trustedSenders)
    for (const [name, { address }] of [...this.vault.all<TrustedRecord>('trusted')]) {
      if (!trusted.has(address)) this.vault.set(name, null)
    }
    for (const address of trusted) this.setIfNew(`trusted/${address}`, { address })
  }

  private setIfNew(name: string, value: object) {
    if (JSON.stringify(this.vault.get(name)) !== JSON.stringify(value)) this.vault.set(name, value)
  }

  private alike<T extends { id: number }>(kind: string, all: T[], as: (one: T) => object) {
    const here = new Map(
      [...this.vault.all<{ id: number }>(kind)].map(([name, { id }]) => [id, name])
    )
    const ids = new Set(all.map(({ id }) => id))
    for (const [id, name] of here) if (!ids.has(id)) this.vault.set(name, null)
    for (const one of all) this.setIfNew(here.get(one.id) ?? `${kind}/server/${one.id}`, as(one))
  }

  /** What the server is to keep from now on, for a first Always on mailbox. */
  exported(): Copied {
    const labels = this.labels().map(({ id, name, color }) => ({ id, name, color }))
    const folders = this.folders().map(({ id, name }) => ({ id, name }))
    return {
      ...{ labels, folders, rules: this.rules(), templates: this.templates() },
      trustedSenders: this.trustedSenders(),
    }
  }

  /**
   * Where the person's settings are kept: here, or on the server while that has
   * mail of theirs to use them on.
   */
  get home(): 'vault' | 'server' {
    return this.vault.get<SettingsHome>(HOME)?.at ?? 'vault'
  }

  set home(at: 'vault' | 'server') {
    if (at !== this.home) this.vault.set(HOME, { at } satisfies SettingsHome)
  }

  /** The server took them over, and numbered labels anew: messages follow. */
  renumberLabels(ids: ReadonlyMap<number, number>) {
    for (const [name, label] of [...this.vault.all<LabelRecord>('label')]) {
      const id = ids.get(label.id)
      if (id) this.vault.set(name, { ...label, id })
    }
    for (const [name, message] of [...this.vault.all<MessageRecord>('message')]) {
      if (!message.labelIds.some((id) => ids.has(id))) continue
      const labelIds = message.labelIds.map((id) => ids.get(id) ?? id).sort((a, b) => a - b)
      this.vault.set(name, { ...message, labelIds })
    }
  }
}

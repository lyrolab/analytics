import type { AnalyticsEvent } from "../events.js"
import {
  type AnalyticsOptions,
  type Group,
  type Identity,
  isGroupProfile,
  type Message,
  type Page,
  type User,
} from "../messages.js"
import { Outbox } from "../outbox.js"
import { onTrackedClick } from "./click.js"

/**
 * - `"not-required"` and `"granted"`: events are sent.
 * - `"pending"`: events wait in memory until the answer.
 * - `"denied"`: events are discarded, those waiting included.
 */
export type Consent = "not-required" | "granted" | "pending" | "denied"

export interface PartialIdentity extends Identity {
  pending?: boolean
}

interface Held {
  message: Message
  /** Reported while the identity was loading, so it takes the one that comes out. */
  unidentified: boolean
}

const MAX_HELD = 500
// Messages leave one after the other to arrive in order, but a slow one only delays the next a little.
const PATIENCE_MS = 1_000

export const isWeb = () => typeof document !== "undefined"

const withoutTrailingSlash = (path: string) => path.replace(/\/+$/, "")

/** What tells one page from another: search parameters and hash do not. */
const pathOf = (url: string) => withoutTrailingSlash(url.replace(/[?#].*$/, ""))

const decode = (path: string) => {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

const isSamePath = (one: string, other: string) =>
  decode(withoutTrailingSlash(one)) === decode(withoutTrailingSlash(other))

/** The full address of a page given by its path, with the search parameters when it is the current one. */
const addressOf = (url: string | undefined): string | undefined => {
  if (!isWeb()) return url
  if (url === undefined || isSamePath(url, location.pathname))
    return location.href
  try {
    return new URL(url, location.href).href
  } catch {
    return url
  }
}

const contentOf = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? ""
  } catch {
    return ""
  }
}

/** Everything one `AnalyticsProvider` knows: who is there, on which page, and what may be sent. */
export class Visitor {
  /** Grows with every page, so that a view can tell whether the page has changed. */
  visit = 0
  private consent: Consent = "pending"
  private page: Page | null = null
  private pageKey: string | undefined
  /** The page view whose title is not known yet, or that may still redirect. Nothing overtakes it. */
  private opening: Page | null = null
  private isLoading = false
  private held: Held[] = []
  private readonly identities = new Map<object, PartialIdentity>()
  /** The ids given without `pending`. One that only ever was `pending` may turn out to be wrong. */
  private readonly confirmed = {
    users: new Set<string>(),
    groups: new Set<string>(),
  }
  private reportedUser = ""
  private readonly reportedGroups = new Map<string, string>()
  private readonly outbox = new Outbox({
    concurrency: 1,
    patience: PATIENCE_MS,
  })

  configure({
    provider,
    beforeSend,
    consent,
  }: AnalyticsOptions & { consent: Consent }): void {
    const wasReporting = this.isReporting()
    this.outbox.provider ??= provider
    this.outbox.beforeSend = beforeSend
    this.consent = consent
    if (consent === "denied") this.forget()
    // The page on which the person changes their mind counts from there.
    else if (!wasReporting && this.page) this.reportPage(this.page)
    else this.release()
  }

  /** Listens to the page. Returns what stops it. */
  listen(): () => void {
    if (!isWeb()) return () => {}
    const stopClicks = onTrackedClick((event) => this.track(event))
    const leave = () => this.leave()
    const hide = () => {
      if (document.visibilityState === "hidden") this.hurry()
    }
    addEventListener("pagehide", leave)
    document.addEventListener("visibilitychange", hide)
    return () => {
      stopClicks()
      removeEventListener("pagehide", leave)
      document.removeEventListener("visibilitychange", hide)
    }
  }

  readonly track = (event: AnalyticsEvent): void => {
    this.report((context) => ({ type: "track", event, ...context }))
  }

  open({
    route,
    url,
    isLoading = false,
  }: {
    route: string
    url?: string
    isLoading?: boolean
  }): void {
    const wasLoading = this.isLoading
    this.isLoading = isLoading
    const address = addressOf(url)
    const key = `${route}\n${pathOf(url ?? address ?? "")}`
    if (key === this.pageKey) {
      if (wasLoading && !isLoading) this.settleSoon()
      return
    }
    // Replaced before it was there: a redirect.
    if (this.opening) {
      const replaced = this.opening
      this.opening = null
      this.held = this.held.filter(
        ({ message }) => message.type !== "page" || message.page !== replaced,
      )
    }
    this.pageKey = key
    this.visit += 1
    const page: Page = { route }
    if (address !== undefined) page.url = address
    if (isWeb() && document.referrer) page.referrer = document.referrer
    this.page = page
    this.reportPage(page)
  }

  identify(source: object, identity: PartialIdentity): void {
    this.identities.set(source, identity)
    this.identityChanged()
  }

  withdraw(source: object): void {
    this.identities.delete(source)
    this.identityChanged()
  }

  /** Waits for the end of the commit, where one `Identify` can replace another. */
  private identityChanged(): void {
    void Promise.resolve().then(() => {
      this.reportIdentity()
      this.release()
    })
  }

  private identity() {
    let user: User | null = null
    let pending = false
    const groups = new Map<string, Group>()
    for (const identity of this.identities.values()) {
      if (identity.user !== undefined) user = identity.user
      if (identity.pending) pending = true
      for (const group of identity.groups ?? [])
        if (isGroupProfile(group) || !groups.has(group.id))
          groups.set(group.id, group)
    }
    return { user, pending, groups: [...groups.values()] }
  }

  /** Forgets the previous person once nothing is `pending`, not while their session is checked again. */
  private confirm(): void {
    const { users, groups } = this.confirmed
    if (!this.identity().pending) {
      users.clear()
      groups.clear()
    }
    for (const identity of this.identities.values()) {
      if (identity.pending) continue
      if (identity.user) users.add(identity.user.id)
      for (const group of identity.groups ?? []) groups.add(group.id)
    }
  }

  private isReporting(): boolean {
    return this.outbox.provider !== null && this.consent !== "denied"
  }

  private reportPage(page: Page): void {
    if (!this.isReporting()) return
    if (isWeb()) {
      this.opening = page
      if (!this.isLoading) this.settleSoon()
    }
    this.report((context) => ({
      type: "page",
      properties: {},
      ...context,
      page,
    }))
  }

  /** The title of the page may only be set by an effect that runs after this one. */
  private settleSoon(): void {
    const page = this.opening
    setTimeout(() => {
      if (this.opening === page) this.settle()
    })
  }

  private context() {
    const { user, groups } = this.identity()
    const { confirmed } = this
    return {
      timestamp: new Date(),
      userId: user && confirmed.users.has(user.id) ? user.id : null,
      groupIds: groups
        .map((group) => group.id)
        .filter((id) => confirmed.groups.has(id)),
      page: this.page,
    }
  }

  private report(
    build: (context: ReturnType<Visitor["context"]>) => Message,
  ): void {
    if (!this.isReporting()) return
    this.reportIdentity()
    if (this.held.length < MAX_HELD)
      this.held.push({
        message: build(this.context()),
        unidentified: this.identity().pending,
      })
    this.release()
  }

  /** Tells who the person is once known, before the events that waited for it. */
  private reportIdentity(): void {
    this.confirm()
    const { user, groups, pending } = this.identity()
    if (!this.isReporting()) return
    const context = this.context()
    if (pending) {
      // The user can be known before their groups are.
      const { userId, groupIds } = context
      if (userId !== null)
        for (const { message, unidentified } of this.held)
          if (unidentified && message.userId === null)
            Object.assign(message, { userId, groupIds })
      return
    }
    const firstOwn = this.identifyHeld(context)
    for (const held of this.held) held.unidentified = false
    const messages: Message[] = []
    for (const group of groups.filter(isGroupProfile)) {
      const content = contentOf(group)
      if (this.reportedGroups.get(group.id) === content) continue
      this.reportedGroups.set(group.id, content)
      messages.push({ type: "group", group, ...context })
    }
    const content = user ? contentOf([user, context.groupIds]) : ""
    if (user && content !== this.reportedUser)
      messages.push({ type: "identify", user, ...context })
    this.reportedUser = content
    if (messages.length === 0) return
    this.held.splice(
      firstOwn === -1 ? this.held.length : firstOwn,
      0,
      ...messages.map((message) => ({ message, unidentified: false })),
    )
  }

  /**
   * The events that waited are about whoever the wait ends with, except those already known to be
   * about someone else. Returns the place of the first one, or -1.
   */
  private identifyHeld({
    userId,
    groupIds,
  }: ReturnType<Visitor["context"]>): number {
    const waiting = this.held.filter(({ unidentified }) => unidentified)
    const own = waiting.filter(
      ({ message }) => message.userId === null || message.userId === userId,
    )
    for (const { message } of own) Object.assign(message, { userId, groupIds })
    return own[0] ? this.held.indexOf(own[0]) : -1
  }

  /** Hands over, in order, the messages that have nothing left to wait for. */
  private release(leaving = false): void {
    if (this.consent === "pending" || this.consent === "denied") return
    while (this.held.length > 0) {
      const { message, unidentified } = this.held[0]!
      if (message.type === "page" && message.page === this.opening) return
      if (unidentified && !leaving) return
      this.held.shift()
      this.outbox.add(message)
    }
  }

  /** The page is there and its title is known. */
  private settle(): void {
    if (!this.opening) return
    if (document.title) this.opening.title = document.title
    this.opening = null
    this.release()
  }

  private hurry(leaving = false): void {
    this.settle()
    this.release(leaving)
    this.outbox.sendAll()
  }

  private leave(): void {
    this.hurry(true)
  }

  private forget(): void {
    this.held = []
    this.outbox.clear()
    this.reportedUser = ""
    this.reportedGroups.clear()
  }
}

/** Decides when something that stays on the page is seen again. */
export class Sighting {
  private content: string | null = null
  private visit = 0

  update(visitor: Visitor, event: AnalyticsEvent | null): void {
    if (!event) {
      this.content = null
      return
    }
    const content = contentOf(event)
    // Native screens stay mounted under the next one, where a change is not a new view.
    const isNewPage = isWeb() && this.visit !== visitor.visit
    if (this.content !== null && !(isNewPage && content !== this.content))
      return
    this.content = content
    this.visit = visitor.visit
    visitor.track(event)
  }
}

import type { AnalyticsEvent } from "./events.js"

/** A signed-in person. Only `id` is required; the rest is stored on their profile. */
export interface User {
  id: string
  email?: string
  firstName?: string
  lastName?: string
  avatar?: string
  /** Anything else to know about the person: plan, role, sign-up date. */
  properties?: object
}

/** An organisation, a team, a workspace. */
export interface GroupProfile {
  id: string
  /** The kind of group, such as `"organization"`. */
  type: string
  name: string
  properties?: object
}

/** A group by id alone, or with the profile to store for it. */
export type Group = { id: string; type?: never; name?: never } | GroupProfile

/** A user, the groups they belong to, and what to store about both. */
export interface Identity {
  /** `null` is an anonymous visitor. Left out, it says nothing about the user. */
  user?: User | null
  groups?: Group[]
}

/** The page or screen a person is on. */
export interface Page {
  /** The route as written in the router: `/products/$productId`. */
  route: string
  /** The full address on the web, the path in a native app. Without it, only the route is sent. */
  url?: string
  title?: string
  referrer?: string
}

interface MessageContext {
  timestamp: Date
  /** `null` for an anonymous visitor. */
  userId: string | null
  groupIds: string[]
  /** `null` when the message comes from a server or before the first page view. */
  page: Page | null
}

/** One thing about to be sent. */
export type Message = MessageContext &
  (
    | { type: "track"; event: AnalyticsEvent; revenue?: number }
    | { type: "page"; page: Page; properties: object }
    /** Also says that the user belongs to `groupIds`. */
    | { type: "identify"; user: User }
    | { type: "group"; group: GroupProfile }
  )

/**
 * Sees every message before it leaves. Returns it, changed or not, or `null` to drop it.
 * If it throws, the message is dropped and the error logged.
 */
export type BeforeSend = (
  message: Message,
) => Message | null | Promise<Message | null>

/** Where messages go. */
export interface Provider {
  send(message: Message): void | Promise<void>
}

export interface AnalyticsOptions {
  /** `null` sends nothing. */
  provider: Provider | null
  beforeSend?: BeforeSend
}

export const isGroupProfile = (group: Group): group is GroupProfile =>
  group.type !== undefined

import type { ConsentState } from "./definition.js"
import type { PropertyValue } from "./schema.js"

/**
 * What an adapter receives. The shapes follow the track / identify / page / group calls that
 * analytics tools and event routers already share, so an adapter is a mapping, not a design.
 */

export type AnalyticsSource = "web" | "server"

/** Who an event is about. A visitor with no account has neither id unless the host supplies one. */
export interface Actor {
  readonly userId: string | null
  readonly anonymousId: string | null
}

interface MessageBase {
  /** Unique per message. */
  readonly id: string
  /**
   * True when the caller supplied `id`, as a job that may run twice does: a tool deduplicates on
   * it. When false, `id` and `timestamp` were generated as the call was made.
   */
  readonly stableId: boolean
  /** When it happened. */
  readonly timestamp: Date
  readonly source: AnalyticsSource
  readonly actor: Actor
}

export interface TrackMessage extends MessageBase {
  readonly type: "track"
  readonly event: string
  /** Schema version of `properties`, from the catalog. */
  readonly version: number
  readonly properties: Readonly<Record<string, PropertyValue>>
  /** Share of actors kept for this event. Below 1, an adapter forwards it so counts can be weighted. */
  readonly sampleRate: number
}

/** The session now belongs to `actor.userId`. Sent before that account's first message. */
export interface IdentifyMessage extends MessageBase {
  readonly type: "identify"
  readonly traits: Readonly<Record<string, PropertyValue>>
}

export interface PageMessage extends MessageBase {
  readonly type: "page"
  /** A route name, never a URL: paths hold ids. */
  readonly name: string
  readonly properties: Readonly<Record<string, PropertyValue>>
}

export interface GroupMessage extends MessageBase {
  readonly type: "group"
  readonly groupType: string
  readonly groupId: string
  readonly traits: Readonly<Record<string, PropertyValue>>
}

/** The session no longer belongs to an account. Forget the identity before the next message. */
export interface ResetMessage extends MessageBase {
  readonly type: "reset"
}

export interface ConsentMessage extends MessageBase {
  readonly type: "consent"
  readonly consent: ConsentState
}

export type AnalyticsMessage =
  | TrackMessage
  | IdentifyMessage
  | PageMessage
  | GroupMessage
  | ResetMessage
  | ConsentMessage

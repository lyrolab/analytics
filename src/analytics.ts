import type { AnalyticsEvent } from "./events.js"
import {
  type AnalyticsOptions,
  type Identity,
  isGroupProfile,
} from "./messages.js"
import { Outbox } from "./outbox.js"

/** Who an event reported from a server is about. */
export interface TrackContext {
  userId?: string | null
  groupIds?: string[]
}

export interface TrackOptions extends TrackContext {
  /** When it happened, if not now. */
  timestamp?: Date
  /** Money earned: a positive integer in the smallest unit of the currency, 4990 for 49.90. */
  revenue?: number
}

/** Reports from a server. Nothing here throws or rejects. */
export interface Analytics {
  track(event: AnalyticsEvent, options?: TrackOptions): void
  /** Stores what is known about a user and their groups. */
  identify(identity: Identity): void
  /** Resolves once everything reported so far has left, or has taken too long. */
  flush(): Promise<void>
}

const CONCURRENCY = 10
const PATIENCE_MS = 10_000

export function createAnalytics({
  provider,
  beforeSend,
}: AnalyticsOptions): Analytics {
  const outbox = new Outbox({
    concurrency: CONCURRENCY,
    patience: PATIENCE_MS,
  })
  outbox.provider = provider
  outbox.beforeSend = beforeSend

  return {
    track(event, { userId, groupIds = [], timestamp, revenue } = {}) {
      if (!provider) return
      outbox.add({
        type: "track",
        event,
        ...(revenue === undefined ? {} : { revenue }),
        timestamp: timestamp ?? new Date(),
        userId: userId ?? null,
        groupIds,
        page: null,
      })
    },
    identify({ user, groups = [] }) {
      if (!provider) return
      const context = {
        timestamp: new Date(),
        userId: user?.id ?? null,
        groupIds: groups.map((group) => group.id),
        page: null,
      }
      for (const group of groups.filter(isGroupProfile))
        outbox.add({ type: "group", group, ...context })
      if (user) outbox.add({ type: "identify", user, ...context })
    },
    flush: () => outbox.flush(),
  }
}

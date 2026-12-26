import type { ConsentState } from "./definition.js"
import type {
  AnalyticsMessage,
  AnalyticsSource,
  ConsentMessage,
  GroupMessage,
  IdentifyMessage,
  PageMessage,
  ResetMessage,
  TrackMessage,
} from "./messages.js"

/**
 * The one thing a vendor integration implements.
 *
 * `send` gets one message at a time, in the order things happened. It may throw or reject: the
 * client reports the failure and carries on, so a broken tool never breaks the caller. An
 * adapter ignores the message types its tool has no use for.
 *
 * Three rules hold for every adapter:
 * - forward only what the message holds. Whatever the vendor SDK collects on its own (page URL,
 *   referrer, device data) is switched off, or kept out by an allowlist of what may leave
 *   (`outgoingPropertyKeys` and a reviewed list of the SDK's own), never by a list of what to remove;
 * - keep no identifier on the device unless consent says so;
 * - apply a consent message before `send` returns. A withdrawal is sent ahead of what the tool is
 *   still taking, so work that ends later must not undo a newer answer. After a withdrawal, an
 *   adapter that keeps messages before sending them drops the ones it still holds.
 */
export interface AnalyticsAdapter {
  readonly name: string
  send(message: AnalyticsMessage): void | Promise<void>
  /** Sends whatever the adapter still holds. */
  flush?(): void | Promise<void>
  /** Flushes and releases resources. No message follows. */
  shutdown?(): void | Promise<void>
}

/** What an adapter knows when it starts. */
export interface AdapterContext {
  readonly source: AnalyticsSource
  readonly consent: ConsentState
}

/**
 * Builds the adapter the first time a message must leave, so an SDK is loaded and started only
 * for someone who sends an event. May return a promise to load the SDK on demand, and `null`
 * while no tool is configured.
 */
export type AdapterFactory = (
  context: AdapterContext,
) => AnalyticsAdapter | null | Promise<AnalyticsAdapter | null>

export interface AdapterHandlers {
  readonly name: string
  track?(message: TrackMessage): void | Promise<void>
  identify?(message: IdentifyMessage): void | Promise<void>
  page?(message: PageMessage): void | Promise<void>
  group?(message: GroupMessage): void | Promise<void>
  reset?(message: ResetMessage): void | Promise<void>
  consent?(message: ConsentMessage): void | Promise<void>
  flush?(): void | Promise<void>
  shutdown?(): void | Promise<void>
}

/** Writes an adapter as one handler per message type. A type with no handler is ignored. */
export const defineAdapter = (handlers: AdapterHandlers): AnalyticsAdapter => ({
  name: handlers.name,
  send: (message) => {
    switch (message.type) {
      case "track":
        return handlers.track?.(message)
      case "identify":
        return handlers.identify?.(message)
      case "page":
        return handlers.page?.(message)
      case "group":
        return handlers.group?.(message)
      case "reset":
        return handlers.reset?.(message)
      case "consent":
        return handlers.consent?.(message)
    }
  },
  flush: handlers.flush && (() => handlers.flush?.()),
  shutdown: handlers.shutdown && (() => handlers.shutdown?.()),
})

import type { AnalyticsAdapter } from "../adapter.js"
import { createAnalyticsClient, type AnalyticsClient } from "../client.js"
import type {
  Catalog,
  ConsentStatus,
  EventNameFor,
  EventProperties,
} from "../definition.js"
import type {
  AnalyticsMessage,
  AnalyticsSource,
  TrackMessage,
} from "../messages.js"
import type { PropertyValue } from "../schema.js"
import { throwOnViolation } from "../violations.js"

export interface MemoryAdapter {
  readonly adapter: AnalyticsAdapter
  /** Every message received, in order. */
  readonly messages: AnalyticsMessage[]
  clear(): void
}

/** An adapter that keeps what it receives, so a test asserts on messages and mocks no vendor. */
export const createMemoryAdapter = (name = "memory"): MemoryAdapter => {
  const messages: AnalyticsMessage[] = []
  return {
    adapter: {
      name,
      send: (message) => {
        messages.push(message)
      },
    },
    messages,
    clear: () => {
      messages.length = 0
    },
  }
}

export interface RecordedEvent {
  readonly event: string
  readonly properties: Readonly<Record<string, PropertyValue>>
  readonly userId: string | null
}

export interface TestAnalyticsOptions<
  C extends Catalog,
  Side extends AnalyticsSource,
> {
  readonly catalog: C
  readonly source: Side
  /** `granted` by default. */
  readonly consent?: ConsentStatus
  /** The account of the session, when the host has one. */
  readonly userId?: string
}

export interface TestAnalytics<
  C extends Catalog,
  Side extends AnalyticsSource,
> {
  readonly client: AnalyticsClient<C, Side>
  readonly messages: AnalyticsMessage[]
  /** The tracked events, in order: name, properties and account. */
  events(): RecordedEvent[]
  /** The properties of each occurrence of one event. */
  eventsNamed<N extends EventNameFor<C, Side>>(name: N): EventProperties<C, N>[]
  clear(): void
}

/**
 * A real client over an in-memory adapter, for tests.
 *
 * Consent is granted and a call that does not match the catalog throws, so a test exercises the
 * same checks as production and reads back what would have been sent:
 *
 *     const analytics = createTestAnalytics({ catalog, source: "server" })
 *     service.doTheThing()
 *     expect(analytics.events()).toEqual([
 *       { event: "order.created", properties: { is_first: true }, userId: "u1" },
 *     ])
 */
export const createTestAnalytics = <
  C extends Catalog,
  Side extends AnalyticsSource,
>(
  options: TestAnalyticsOptions<C, Side>,
): TestAnalytics<C, Side> => {
  const memory = createMemoryAdapter()
  const client = createAnalyticsClient({
    catalog: options.catalog,
    source: options.source,
    adapter: memory.adapter,
    consent: { analytics: options.consent ?? "granted" },
    onViolation: throwOnViolation,
  })
  if (options.userId !== undefined) client.identify(options.userId)

  const tracked = () =>
    memory.messages.filter(
      (message): message is TrackMessage => message.type === "track",
    )

  return {
    client,
    messages: memory.messages,
    events: () =>
      tracked().map((message) => ({
        event: message.event,
        properties: message.properties,
        userId: message.actor.userId,
      })),
    eventsNamed: <N extends EventNameFor<C, Side>>(name: N) =>
      tracked()
        .filter((message) => message.event === name)
        .map((message) => message.properties as EventProperties<C, N>),
    clear: memory.clear,
  }
}

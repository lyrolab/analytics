import type { AnalyticsAdapter } from "../adapter.js"
import type {
  Actor,
  AnalyticsMessage,
  AnalyticsSource,
  TrackMessage,
} from "../messages.js"

/** One event as the tool received it, read back from the fake transport of a probe. */
export interface DeliveredEvent {
  readonly event: string
  /** The account the tool attributes the event to, `null` for none. */
  readonly userId: string | null
  /** Every property the tool received with the event, whatever added it. */
  readonly properties: Readonly<Record<string, unknown>>
}

/** A fresh adapter wired to a fake of its vendor SDK or HTTP API. */
export interface AdapterProbe {
  readonly adapter: AnalyticsAdapter
  delivered(): readonly DeliveredEvent[] | Promise<readonly DeliveredEvent[]>
}

export interface ConformanceOptions {
  readonly source: AnalyticsSource
  createProbe(): AdapterProbe | Promise<AdapterProbe>
  /** The property keys the adapter uses for the envelope values it forwards. */
  readonly envelopeKeys: {
    readonly version: string
    readonly sampleRate: string
  }
}

export interface ConformanceCase {
  readonly name: string
  run(): Promise<void>
}

const USER = "user-conformance"

const fail = (reason: string): never => {
  throw new Error(`Adapter conformance: ${reason}`)
}

const same = (left: unknown, right: unknown) =>
  JSON.stringify(left) === JSON.stringify(right)

/**
 * The rules every adapter follows, as cases a test file runs:
 *
 *     for (const check of adapterConformanceCases({ ... })) {
 *       it(check.name, check.run)
 *     }
 *
 * They are what "vendor-neutral" means in practice: an adapter forwards what a message holds,
 * adds nothing of its own and never breaks on a message it has no use for. A new adapter is
 * done when these pass.
 */
export const adapterConformanceCases = (
  options: ConformanceOptions,
): ConformanceCase[] => {
  let sequence = 0
  const base = (actor: Actor) => ({
    id: `conformance-${(sequence += 1)}`,
    stableId: false,
    timestamp: new Date("2026-01-02T03:04:05.000Z"),
    source: options.source,
    actor,
  })
  const member: Actor = { userId: USER, anonymousId: null }
  const visitor: Actor = { userId: null, anonymousId: null }

  const track = (
    overrides: Partial<TrackMessage> & { actor?: Actor } = {},
  ): TrackMessage => ({
    ...base(overrides.actor ?? member),
    type: "track",
    event: "conformance.checked",
    version: 1,
    properties: { step: "summary", count: 3, ready: true, kinds: ["a", "b"] },
    sampleRate: 1,
    ...overrides,
  })

  const identify = (): AnalyticsMessage => ({
    ...base(member),
    type: "identify",
    traits: {},
  })

  const run = async (messages: AnalyticsMessage[]) => {
    const probe = await options.createProbe()
    for (const message of messages) await probe.adapter.send(message)
    await probe.adapter.flush?.()
    return probe.delivered()
  }

  const { version: versionKey, sampleRate: sampleRateKey } =
    options.envelopeKeys

  return [
    {
      name: "forwards the event name, the account and every property unchanged",
      run: async () => {
        const message = track()
        const delivered = await run([identify(), message])
        if (delivered.length !== 1) {
          fail(`expected 1 event, the tool received ${delivered.length}`)
        }
        const [received] = delivered
        if (received.event !== message.event) {
          fail(`event name changed to "${received.event}"`)
        }
        if (received.userId !== USER) {
          fail(`event attributed to "${received.userId}", not the account`)
        }
        for (const [key, value] of Object.entries(message.properties)) {
          if (!same(received.properties[key], value)) {
            fail(`property "${key}" was changed or lost`)
          }
        }
      },
    },
    {
      name: "adds nothing the message does not hold",
      run: async () => {
        const message = track()
        const [received] = await run([identify(), message])
        const extra = Object.keys(received?.properties ?? {}).filter(
          (key) => !(key in message.properties),
        )
        if (extra.length > 0) {
          fail(`the tool received undeclared properties: ${extra.join(", ")}`)
        }
      },
    },
    {
      name: "forwards a schema version above 1 and a sample rate below 1",
      run: async () => {
        const [received] = await run([
          identify(),
          track({ version: 2, sampleRate: 0.25 }),
        ])
        if (received?.properties[versionKey] !== 2) {
          fail(`version 2 is not forwarded as "${versionKey}"`)
        }
        if (received?.properties[sampleRateKey] !== 0.25) {
          fail(`sample rate 0.25 is not forwarded as "${sampleRateKey}"`)
        }
      },
    },
    {
      name: "keeps the order of events",
      run: async () => {
        const delivered = await run([
          identify(),
          track({ event: "conformance.first" }),
          track({ event: "conformance.second" }),
        ])
        const names = delivered.map((received) => received.event)
        if (!same(names, ["conformance.first", "conformance.second"])) {
          fail(`events arrived as ${names.join(", ")}`)
        }
      },
    },
    {
      name: "never attributes a visitor event to an account",
      run: async () => {
        const delivered = await run([
          identify(),
          track(),
          { ...base(visitor), type: "reset" },
          track({ actor: visitor, event: "conformance.visitor" }),
        ])
        const leaked = delivered.find(
          (received) =>
            received.event === "conformance.visitor" &&
            received.userId !== null,
        )
        if (leaked) fail(`a visitor event was attributed to ${leaked.userId}`)
      },
    },
    {
      name: "accepts every message type without throwing",
      run: async () => {
        await run([
          identify(),
          { ...base(member), type: "page", name: "home", properties: {} },
          {
            ...base(member),
            type: "group",
            groupType: "organisation",
            groupId: "org-1",
            traits: {},
          },
          {
            ...base(member),
            type: "consent",
            consent: { analytics: "denied" },
          },
          { ...base(visitor), type: "reset" },
        ])
      },
    },
    {
      name: "flushes and shuts down without throwing",
      run: async () => {
        const probe = await options.createProbe()
        await probe.adapter.send(identify())
        await probe.adapter.send(track())
        await probe.adapter.flush?.()
        await probe.adapter.shutdown?.()
      },
    },
  ]
}

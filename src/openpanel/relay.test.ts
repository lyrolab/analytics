import { describe, expect, it } from "vitest"
import { isUserSampledIn } from "../adapters/user-sampling.js"
import { defineCatalog, event } from "../definition.js"
import type { TrackMessage } from "../messages.js"
import { p } from "../schema.js"
import { createMemoryAdapter } from "../testing/index.js"
import { relayWebEvent, type RelayRequest } from "./relay.js"

const catalog = defineCatalog({
  "checkout.started": event({
    emitter: "web",
    version: 2,
    properties: { method: p.enum(["card", "transfer"]) },
  }),
  "cart.updated": event({ emitter: "both" }),
  "cart.opened": event({ emitter: "web", anonymous: true }),
  "order.created": event({ emitter: "server" }),
})

const relay = async (request: Partial<RelayRequest> & { body: unknown }) => {
  const memory = createMemoryAdapter()
  const outcome = await relayWebEvent({
    catalog,
    adapter: memory.adapter,
    userId: "user-1",
    consent: "granted",
    ...request,
  })
  return { outcome, messages: memory.messages as TrackMessage[] }
}

const started = {
  event: "checkout.started",
  userId: "user-1",
  properties: { method: "card", event_version: 2, sample_rate: 0.5 },
}

describe("relayWebEvent", () => {
  it("forwards an event of the catalog for the account of the session", async () => {
    const before = Date.now()
    const { outcome, messages } = await relay({ body: started })
    expect(outcome).toBe("forwarded")
    expect(messages).toMatchObject([
      {
        type: "track",
        source: "web",
        event: "checkout.started",
        version: 2,
        sampleRate: 0.5,
        actor: { userId: "user-1", anonymousId: null },
      },
    ])
    expect(messages[0].properties).toEqual({ method: "card" })
    expect(messages[0].timestamp.getTime()).toBeGreaterThanOrEqual(before)
  })

  it("keeps only what the catalog declares", async () => {
    const { messages } = await relay({
      body: {
        ...started,
        timestamp: "1999-01-01",
        properties: {
          method: "a free string",
          email: "someone@example.com",
          __ip: "203.0.113.7",
          __identify: { profileId: "someone-else" },
          event_version: 2,
          sample_rate: -1,
        },
      },
    })
    expect(messages).toMatchObject([{ version: 2, sampleRate: 1 }])
    expect(messages[0].properties).toEqual({})
    expect(messages[0].timestamp.getFullYear()).toBeGreaterThan(2000)
  })

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["text", "checkout.started"],
    ["a list", [started]],
    ["no event", {}],
    ["an event that is not text", { event: { name: "cart.updated" } }],
    ["properties that are a list", { event: "cart.updated", properties: [] }],
    ["properties that are null", { event: "cart.updated", properties: null }],
  ])("drops a body that holds %s", async (_label, body) => {
    expect(await relay({ body })).toEqual({
      outcome: "malformed",
      messages: [],
    })
  })

  it.each(["cart.unknown", "__proto__", "constructor", "toString", ""])(
    "drops an event the catalog does not have (%s)",
    async (name) => {
      const body = JSON.parse(`{"event":${JSON.stringify(name)}}`)
      expect((await relay({ body })).outcome).toBe("unknown_event")
    },
  )

  it("drops an event only the server emits, and accepts one of both sides", async () => {
    const refused = await relay({ body: { event: "order.created" } })
    expect(refused).toEqual({ outcome: "wrong_emitter", messages: [] })
    const both = await relay({ body: { event: "cart.updated" } })
    expect(both.outcome).toBe("forwarded")
  })

  it.each([1, 3, "2", undefined])(
    "drops an event of another version of the catalog (%s)",
    async (event_version) => {
      const { outcome, messages } = await relay({
        body: { ...started, properties: { method: "card", event_version } },
      })
      expect(outcome).toBe("version_mismatch")
      expect(messages).toEqual([])
    },
  )

  it("drops a sample rate too low to be real", async () => {
    const properties = { event_version: 2, sample_rate: 1e-300 }
    const { outcome } = await relay({ body: { ...started, properties } })
    expect(outcome).toBe("malformed")
  })

  it("takes the low sample rate of an event declared with one", async () => {
    const send = (declared: number, sample_rate: number) =>
      relay({
        catalog: defineCatalog({
          "cart.scrolled": {
            ...catalog["cart.opened"],
            sampleRate: declared,
          },
        }),
        body: { event: "cart.scrolled", properties: { sample_rate } },
      })
    expect((await send(0.0005, 0.0005)).messages).toMatchObject([
      { sampleRate: 0.0005 },
    ])
    // The web app also sends a tenth of its accounts.
    expect((await send(0.005, 0.0005)).outcome).toBe("forwarded")
    expect((await send(0.0005, 1e-300)).outcome).toBe("malformed")
    expect((await send(0, 1e-300)).outcome).toBe("malformed")
  })

  it.each(["denied", "unknown", undefined, "GRANTED"])(
    "drops everything when consent is %s",
    async (consent) => {
      const { outcome, messages } = await relay({
        body: started,
        consent: consent as "denied",
      })
      expect(outcome).toBe("consent")
      expect(messages).toEqual([])
    },
  )

  it.each<[string, unknown, string | null]>([
    ["another account", "user-2", "user-1"],
    ["an account whose session ended", "user-1", null],
    ["a number", 1, "1"],
    ["an object", {}, "user-1"],
    ["an empty id", "", null],
  ])("drops an event that claims %s", async (_label, claimed, userId) => {
    const { outcome, messages } = await relay({
      body: { event: "cart.opened", userId: claimed },
      userId,
    })
    expect(outcome).toBe("account_mismatch")
    expect(messages).toEqual([])
  })

  it("uses the account of the session when the body names none", async () => {
    const { messages } = await relay({ body: { event: "cart.updated" } })
    expect(messages[0].actor.userId).toBe("user-1")
  })

  it("takes a visitor's event only when it is marked anonymous", async () => {
    const opened = await relay({ body: { event: "cart.opened" }, userId: null })
    expect(opened.outcome).toBe("forwarded")
    expect(opened.messages[0].actor.userId).toBeNull()

    const updated = await relay({
      body: { event: "cart.updated" },
      userId: null,
    })
    expect(updated.outcome).toBe("no_account")
    // A host that passes an empty id or none at all has no account either.
    for (const userId of ["", undefined as unknown as null]) {
      const { outcome } = await relay({
        body: { event: "cart.updated" },
        userId,
      })
      expect(outcome).toBe("no_account")
    }
  })

  it("never puts what a visitor did on the account that signed in since", async () => {
    const opened = await relay({ body: { event: "cart.opened", userId: null } })
    expect(opened.messages[0].actor.userId).toBeNull()
    const updated = await relay({
      body: { event: "cart.updated", userId: null },
    })
    expect(updated.outcome).toBe("no_account")
  })

  it("keeps a share of the accounts, whole, and says so in the rate", async () => {
    const accountShare = 0.5
    const accounts = Array.from({ length: 40 }, (_, index) => `user-${index}`)
    const kept: string[] = []
    for (const userId of accounts) {
      const { outcome, messages } = await relay({
        body: { ...started, userId },
        userId,
        accountShare,
      })
      if (outcome === "sampled_out") continue
      expect(messages[0].sampleRate).toBe(0.25)
      kept.push(userId)
    }
    expect(kept).toEqual(
      accounts.filter((userId) => isUserSampledIn(userId, accountShare)),
    )
    expect(kept.length).toBeGreaterThan(0)
    expect(kept.length).toBeLessThan(accounts.length)

    const visitor = await relay({
      body: { event: "cart.opened" },
      userId: null,
      accountShare: 0,
    })
    expect(visitor.messages).toMatchObject([{ sampleRate: 1 }])
  })

  it("never throws, whatever the adapter does", async () => {
    const send = () => {
      throw new Error("down")
    }
    for (const adapter of [
      { name: "throws", send },
      { name: "rejects", send: async () => send() },
    ]) {
      expect((await relay({ body: started, adapter })).outcome).toBe(
        "adapter_failed",
      )
    }
    expect((await relay({ body: started, adapter: null })).outcome).toBe(
      "no_adapter",
    )
  })
})

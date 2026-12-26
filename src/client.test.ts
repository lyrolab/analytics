import { describe, expect, it, vi } from "vitest"
import type { AnalyticsAdapter } from "./adapter.js"
import {
  createAnalyticsClient,
  type AnalyticsClientOptions,
  type DropReason,
} from "./client.js"
import { defineCatalog, event } from "./definition.js"
import type { AnalyticsMessage, AnalyticsSource } from "./messages.js"
import { isSampledIn } from "./sampling.js"
import { p } from "./schema.js"
import { createMemoryAdapter } from "./testing/index.js"
import { AnalyticsViolationError, throwOnViolation } from "./violations.js"

const catalog = defineCatalog({
  "order.created": event({
    emitter: "server",
    properties: { is_first: p.boolean() },
  }),
  "page.clicked": event({
    emitter: "web",
    properties: { source: p.enum(["card", "drawer"]) },
  }),
  "page.scrolled": event({ emitter: "web", sampleRate: 0.5 }),
  "signup.clicked": event({ emitter: "web", anonymous: true }),
  "cart.updated": event({ emitter: "both" }),
})

type Options<Side extends AnalyticsSource> = Partial<
  AnalyticsClientOptions<typeof catalog, Side>
>

const webClient = (options: Options<"web"> = {}) => {
  const memory = createMemoryAdapter()
  const drops: [DropReason, string][] = []
  const client = createAnalyticsClient({
    catalog,
    source: "web",
    adapter: memory.adapter,
    consent: { analytics: "granted" },
    onViolation: throwOnViolation,
    onDrop: (reason, name) => drops.push([reason, name]),
    ...options,
  })
  return { client, messages: memory.messages, drops }
}

const summary = (messages: AnalyticsMessage[]) =>
  messages.map((message) =>
    message.type === "track"
      ? `track ${message.event} ${message.actor.userId ?? "visitor"}`
      : `${message.type} ${message.actor.userId ?? "visitor"}`,
  )

describe("gates", () => {
  it("sends nothing until an event is tracked, then identifies first", () => {
    const { client, messages } = webClient()
    client.identify("user-1")
    expect(messages).toEqual([])

    client.track("page.clicked", { source: "card" })
    client.track("page.clicked", { source: "drawer" })

    expect(summary(messages)).toEqual([
      "identify user-1",
      "track page.clicked user-1",
      "track page.clicked user-1",
    ])
  })

  it.each(["denied", "unknown"] as const)(
    "drops every event while consent is %s",
    (analytics) => {
      const { client, messages, drops } = webClient({ consent: { analytics } })
      client.identify("user-1")
      client.track("page.clicked", { source: "card" })
      expect(messages).toEqual([])
      expect(drops).toEqual([["consent", "page.clicked"]])
    },
  )

  it("drops a visitor's event unless the catalog allows visitors", () => {
    const { client, messages, drops } = webClient()
    client.track("page.clicked", { source: "card" })
    client.track("signup.clicked", {})
    expect(summary(messages)).toEqual(["track signup.clicked visitor"])
    expect(drops).toEqual([["no_actor", "page.clicked"]])
  })

  it("is a no-op with no adapter and never builds one", () => {
    const { client, drops } = webClient({ adapter: null })
    client.identify("user-1")
    client.track("page.clicked", { source: "card" })
    expect(drops).toEqual([["no_adapter", "page.clicked"]])
  })

  it("stops sending when consent is withdrawn and tells the adapter", () => {
    const { client, messages } = webClient()
    client.identify("user-1")
    client.track("page.clicked", { source: "card" })
    client.setConsent({ analytics: "denied" })
    client.track("page.clicked", { source: "drawer" })
    expect(summary(messages)).toEqual([
      "identify user-1",
      "track page.clicked user-1",
      "consent user-1",
    ])
  })
})

describe("catalog checks", () => {
  it("throws where the mistake is made when the host asks for it", () => {
    const { client } = webClient()
    client.identify("user-1")
    expect(() =>
      // @ts-expect-error -- not a declared member
      client.track("page.clicked", { source: "banner" }),
    ).toThrow(AnalyticsViolationError)
    expect(() =>
      // @ts-expect-error -- a server event on the web side
      client.track("order.created", { is_first: true }),
    ).toThrow(/not emitted from this side/)
    expect(() =>
      // @ts-expect-error -- not in the catalog
      client.track("page.unknown", {}),
    ).toThrow(/not in the catalog/)
  })

  it("checks a call even when nothing would be sent", () => {
    const { client } = webClient({ adapter: null })
    expect(() =>
      // @ts-expect-error -- undeclared property
      client.track("page.clicked", { source: "card", email: "a@b.co" }),
    ).toThrow(/"email" is not declared/)
  })

  it("drops the bad property and still sends the event in production", () => {
    const violations = vi.fn()
    const { client, messages } = webClient({ onViolation: violations })
    client.identify("user-1")
    client.track("page.clicked", {
      source: "card",
      // @ts-expect-error -- undeclared property
      email: "someone@example.com",
    })
    expect(messages.at(-1)).toMatchObject({
      event: "page.clicked",
      properties: { source: "card" },
    })
    expect(violations).toHaveBeenCalledWith({
      kind: "undeclared_property",
      event: "page.clicked",
      property: "email",
    })
  })
})

describe("identity", () => {
  it("resets, then identifies again, when the account changes", () => {
    const { client, messages } = webClient()
    client.identify("user-1")
    client.track("cart.updated", {})
    client.identify("user-2")
    client.track("cart.updated", {})
    client.track("cart.updated", {})
    expect(summary(messages)).toEqual([
      "identify user-1",
      "track cart.updated user-1",
      "reset visitor",
      "identify user-2",
      "track cart.updated user-2",
      "track cart.updated user-2",
    ])
  })

  it("does not reset for the same account coming back after a visitor's event", () => {
    const { client, messages } = webClient()
    client.identify("user-1")
    client.track("cart.updated", {})
    client.identify(null)
    client.track("signup.clicked", {})
    client.identify("user-1")
    client.track("cart.updated", {})
    expect(summary(messages).slice(2)).toEqual([
      "reset visitor",
      "track signup.clicked visitor",
      "identify user-1",
      "track cart.updated user-1",
    ])
  })

  it("resets before a visitor's event that follows an account", () => {
    const { client, messages } = webClient()
    client.identify("user-1")
    client.track("cart.updated", {})
    client.identify(null)
    client.track("signup.clicked", {})
    client.track("signup.clicked", {})
    expect(summary(messages)).toEqual([
      "identify user-1",
      "track cart.updated user-1",
      "reset visitor",
      "track signup.clicked visitor",
      "track signup.clicked visitor",
    ])
  })

  it("uses the account of the call on a server and sends no identify", () => {
    const memory = createMemoryAdapter()
    const client = createAnalyticsClient({
      catalog,
      source: "server",
      adapter: memory.adapter,
      onViolation: throwOnViolation,
    })
    const when = new Date("2026-03-04T05:06:07.000Z")
    client.track(
      "order.created",
      { is_first: true },
      {
        userId: "user-1",
        consent: { analytics: "granted" },
        id: "evt-1",
        timestamp: when,
      },
    )
    client.track(
      "order.created",
      { is_first: false },
      { userId: "user-2", consent: { analytics: "denied" } },
    )
    expect(memory.messages).toEqual([
      {
        id: "evt-1",
        stableId: true,
        timestamp: when,
        source: "server",
        actor: { userId: "user-1", anonymousId: null },
        type: "track",
        event: "order.created",
        version: 1,
        properties: { is_first: true },
        sampleRate: 1,
      },
    ])
  })
})

describe("a failing tool", () => {
  const failingOn = (type: AnalyticsMessage["type"], times: number) => {
    const sent: AnalyticsMessage[] = []
    let left = times
    const adapter: AnalyticsAdapter = {
      name: "flaky",
      send: (message) => {
        if (message.type === type && left > 0) {
          left -= 1
          throw new Error("tool down")
        }
        sent.push(message)
      },
    }
    return { adapter, sent }
  }

  it("never reaches the caller and reports the error", () => {
    const onError = vi.fn()
    const { adapter } = failingOn("track", 1)
    const { client } = webClient({ adapter, onError })
    client.identify("user-1")
    expect(() => client.track("cart.updated", {})).not.toThrow()
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it("skips the event when identify fails and identifies again next time", () => {
    const { adapter, sent } = failingOn("identify", 1)
    const { client } = webClient({ adapter })
    client.identify("user-1")
    client.track("cart.updated", {})
    expect(sent).toEqual([])
    client.track("cart.updated", {})
    expect(summary(sent)).toEqual([
      "identify user-1",
      "track cart.updated user-1",
    ])
  })

  it("holds back a visitor's event until the previous account is cleared", () => {
    const { adapter, sent } = failingOn("reset", 1)
    const { client } = webClient({ adapter })
    client.identify("user-1")
    client.track("cart.updated", {})
    client.identify(null)
    client.track("signup.clicked", {})
    expect(summary(sent)).toEqual([
      "identify user-1",
      "track cart.updated user-1",
    ])
    client.track("signup.clicked", {})
    expect(summary(sent).slice(2)).toEqual([
      "reset visitor",
      "track signup.clicked visitor",
    ])
  })

  it("holds back another account's event until the previous account is cleared", () => {
    const { adapter, sent } = failingOn("reset", 1)
    const { client } = webClient({ adapter })
    client.identify("user-1")
    client.track("cart.updated", {})
    client.identify("user-2")
    client.track("cart.updated", {})
    expect(summary(sent)).toEqual([
      "identify user-1",
      "track cart.updated user-1",
    ])
    client.track("cart.updated", {})
    expect(summary(sent).slice(2)).toEqual([
      "reset visitor",
      "identify user-2",
      "track cart.updated user-2",
    ])
  })

  it("does not reset again when only the identify of the next account failed", () => {
    const sent: AnalyticsMessage[] = []
    let failures = 1
    const adapter: AnalyticsAdapter = {
      name: "flaky",
      send: (message) => {
        if (
          message.type === "identify" &&
          message.actor.userId === "user-2" &&
          failures > 0
        ) {
          failures -= 1
          throw new Error("tool down")
        }
        sent.push(message)
      },
    }
    const { client } = webClient({ adapter })
    client.identify("user-1")
    client.track("cart.updated", {})
    client.identify("user-2")
    client.track("cart.updated", {})
    client.track("cart.updated", {})
    expect(summary(sent).slice(2)).toEqual([
      "reset visitor",
      "identify user-2",
      "track cart.updated user-2",
    ])
  })

  it("builds the adapter again after its factory failed", () => {
    const memory = createMemoryAdapter()
    const factory = vi
      .fn<() => AnalyticsAdapter>()
      .mockImplementationOnce(() => {
        throw new Error("sdk failed to start")
      })
      .mockImplementation(() => memory.adapter)
    const { client } = webClient({ adapter: factory })
    client.identify("user-1")
    client.track("cart.updated", {})
    expect(memory.messages).toEqual([])
    client.track("cart.updated", {})
    expect(summary(memory.messages)).toEqual([
      "identify user-1",
      "track cart.updated user-1",
    ])
    client.track("cart.updated", {})
    expect(factory).toHaveBeenCalledTimes(2)
  })
})

describe("a tool that is not configured yet", () => {
  it("drops the event, then sends the next one once the factory has a tool", () => {
    const memory = createMemoryAdapter()
    let configured = false
    const { client, drops } = webClient({
      adapter: () => (configured ? memory.adapter : null),
    })
    client.identify("user-1")
    client.track("cart.updated", {})
    expect(drops).toEqual([["no_adapter", "cart.updated"]])

    configured = true
    client.track("cart.updated", {})
    expect(summary(memory.messages)).toEqual([
      "identify user-1",
      "track cart.updated user-1",
    ])
  })
})

describe("an adapter that loads on demand", () => {
  it("keeps the calls made while it loads and sends them in order", async () => {
    const memory = createMemoryAdapter()
    const factory = vi.fn(async () => memory.adapter)
    const { client } = webClient({ adapter: factory })
    client.identify("user-1")
    client.track("page.clicked", { source: "card" })
    client.track("page.clicked", { source: "drawer" })
    expect(memory.messages).toEqual([])

    await client.flush()

    expect(factory).toHaveBeenCalledTimes(1)
    expect(summary(memory.messages)).toEqual([
      "identify user-1",
      "track page.clicked user-1",
      "track page.clicked user-1",
    ])
  })

  it("starts identity over when consent is withdrawn while the adapter loads", async () => {
    const memory = createMemoryAdapter()
    let ready: (adapter: AnalyticsAdapter) => void = () => undefined
    const factory = vi.fn(
      () =>
        new Promise<AnalyticsAdapter>((resolve) => {
          ready = resolve
        }),
    )
    const { client, drops } = webClient({ adapter: factory })
    client.identify("user-1")
    client.track("cart.updated", {})
    client.setConsent({ analytics: "denied" })
    expect(drops).toEqual([["consent", "cart.updated"]])

    ready(memory.adapter)
    await client.flush()
    client.setConsent({ analytics: "granted" })
    client.track("cart.updated", {})
    await client.flush()

    // The tool hears the withdrawal it missed while starting, before anything else, and the
    // identify that never left is sent, not taken for done.
    expect(
      memory.messages.map((message) =>
        message.type === "consent"
          ? `consent ${message.consent.analytics}`
          : message.type,
      ),
    ).toEqual(["consent denied", "consent granted", "identify", "track"])
  })

  it("keeps the identify of a call that gives way in a full queue", async () => {
    const memory = createMemoryAdapter()
    const factory = vi.fn(async () => memory.adapter)
    const { client, drops } = webClient({ adapter: factory, maxPending: 2 })
    client.identify("user-1")
    client.track("page.clicked", { source: "card" })
    client.track("page.clicked", { source: "drawer" })
    client.track("cart.updated", {})

    await client.flush()

    expect(drops).toEqual([["queue_full", "page.clicked"]])
    expect(memory.messages.map((message) => message.type)).toEqual([
      "identify",
      "track",
      "track",
    ])
  })

  it("clears the previous account again for the next call when the tool refused to", async () => {
    const sent: AnalyticsMessage[] = []
    let failures = 1
    const adapter: AnalyticsAdapter = {
      name: "slow",
      send: async (message) => {
        await Promise.resolve()
        if (message.type === "reset" && failures > 0) {
          failures -= 1
          throw new Error("tool down")
        }
        sent.push(message)
      },
    }
    const { client, drops } = webClient({ adapter })
    client.identify("user-1")
    client.track("cart.updated", {})
    await client.flush()
    client.identify(null)
    client.track("signup.clicked", {})
    client.track("signup.clicked", {})
    await client.flush()

    // The first visitor event does not leave under the account the tool still holds. The one
    // behind it is not built on that refusal: the tool is asked again, and then it leaves.
    expect(drops).toEqual([["adapter_failed", "signup.clicked"]])
    expect(summary(sent).slice(2)).toEqual([
      "reset visitor",
      "track signup.clicked visitor",
    ])
  })

  it("announces the account again once consent is back", () => {
    const { client, messages } = webClient()
    client.identify("user-1")
    client.track("cart.updated", {})
    client.setConsent({ analytics: "denied" })
    client.setConsent({ analytics: "granted" })
    client.track("cart.updated", {})

    // Whatever the tool did with the withdrawal, and whatever changed about the account since.
    expect(summary(messages)).toEqual([
      "identify user-1",
      "track cart.updated user-1",
      "consent user-1",
      "consent user-1",
      "identify user-1",
      "track cart.updated user-1",
    ])
  })

  it("asks again for a reset the tool refused, even when the same account comes back", async () => {
    const sent: AnalyticsMessage[] = []
    let failures = 1
    const adapter: AnalyticsAdapter = {
      name: "slow",
      send: async (message) => {
        await Promise.resolve()
        if (message.type === "reset" && failures > 0) {
          failures -= 1
          throw new Error("tool down")
        }
        sent.push(message)
      },
    }
    const { client } = webClient({ adapter })
    client.identify("user-1")
    client.track("cart.updated", {})
    await client.flush()
    client.reset()
    await client.flush()
    client.identify("user-1")
    client.track("cart.updated", {})
    await client.flush()

    // The sign-out still ends the session the tool kept, before the account is back in it.
    expect(summary(sent).slice(2)).toEqual([
      "reset visitor",
      "identify user-1",
      "track cart.updated user-1",
    ])
  })

  it("keeps a reset the caller asked for when the queue is full", async () => {
    const sent: AnalyticsMessage[] = []
    let open: () => void = () => undefined
    let gate: Promise<void> = Promise.resolve()
    const adapter: AnalyticsAdapter = {
      name: "slow",
      send: async (message) => {
        await gate
        sent.push(message)
      },
    }
    const { client, drops } = webClient({ adapter, maxPending: 2 })
    client.identify("user-1")
    client.track("cart.updated", {})
    await client.flush()
    gate = new Promise((resolve) => (open = resolve))
    client.track("cart.updated", {})
    client.reset()
    client.identify("user-1")
    client.track("page.clicked", { source: "card" })
    client.track("page.clicked", { source: "drawer" })
    open()
    await client.flush()

    expect(drops).toEqual([["queue_full", "page.clicked"]])
    expect(summary(sent).slice(2)).toEqual([
      "track cart.updated user-1",
      "reset visitor",
      "identify user-1",
      "track page.clicked user-1",
    ])
  })

  it("says what was still waiting when the client closed", async () => {
    let flushing = false
    let flushed: () => void = () => undefined
    let slow = false
    const adapter: AnalyticsAdapter = {
      name: "slow",
      // Never answers once slow: the call behind it is still waiting when the client closes.
      send: () => (slow ? new Promise<void>(() => undefined) : undefined),
      flush: () =>
        new Promise<void>((resolve) => {
          flushing = true
          flushed = resolve
        }),
    }
    const { client, drops } = webClient({ adapter })
    client.identify("user-1")
    client.track("cart.updated", {})
    const closing = client.shutdown()
    await vi.waitFor(() => expect(flushing).toBe(true))
    slow = true
    client.track("cart.updated", {})
    client.track("page.clicked", { source: "card" })
    flushed()
    await closing

    expect(drops).toEqual([["closed", "page.clicked"]])
  })

  it("identifies the account of an event made after consent came back, whatever was on its way", async () => {
    const sent: string[] = []
    let release: () => void = () => undefined
    const adapter: AnalyticsAdapter = {
      name: "slow",
      send: (message) => {
        const line = `${message.type} ${message.actor.userId ?? "visitor"}`
        if (message.type !== "reset") {
          sent.push(line)
          return
        }
        return new Promise<void>((resolve) => {
          release = () => {
            sent.push(line)
            resolve()
          }
        })
      },
    }
    const { client } = webClient({ adapter })
    client.identify("user-1")
    client.track("cart.updated", {})
    client.identify("user-2")
    client.track("cart.updated", {})
    // The reset between the two accounts is on its way when consent goes and comes back.
    client.setConsent({ analytics: "denied" })
    client.setConsent({ analytics: "granted" })
    client.track("cart.updated", {})
    release()
    await client.flush()

    expect(sent.slice(2)).toEqual([
      "consent user-2",
      "reset visitor",
      "consent user-2",
      "identify user-2",
      "track user-2",
    ])
  })

  it("keeps what was asked after consent came back when an earlier identify is refused", async () => {
    const sent: string[] = []
    let refuse: () => void = () => undefined
    let refusals = 1
    const adapter: AnalyticsAdapter = {
      name: "slow",
      send: (message) => {
        if (message.type === "identify" && refusals > 0) {
          refusals -= 1
          return new Promise<void>((_resolve, reject) => {
            refuse = () => reject(new Error("tool down"))
          })
        }
        sent.push(
          message.type === "consent"
            ? `consent ${message.consent.analytics}`
            : message.type,
        )
      },
    }
    const { client, drops } = webClient({ adapter })
    client.identify("user-1")
    client.track("cart.updated", {})
    client.setConsent({ analytics: "denied" })
    client.setConsent({ analytics: "granted" })
    client.track("cart.updated", {})
    refuse()
    await client.flush()

    expect(sent).toEqual([
      "consent denied",
      "consent granted",
      "identify",
      "track",
    ])
    expect(drops).toEqual([["consent", "cart.updated"]])
  })

  it("waits in flush for a send that started while the adapter was loading", async () => {
    const sent: string[] = []
    const adapter: AnalyticsAdapter = {
      name: "slow",
      send: async (message) => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        sent.push(message.type)
      },
    }
    const { client } = webClient({ adapter: async () => adapter })
    client.identify("user-1")
    client.track("cart.updated", {})
    client.track("cart.updated", {})

    await client.flush()

    expect(sent).toEqual(["identify", "track", "track"])
  })

  it("stops a call on its way when consent is withdrawn before its event left", async () => {
    const sent: string[] = []
    let identified: () => void = () => undefined
    const adapter: AnalyticsAdapter = {
      name: "slow",
      send: (message) => {
        if (message.type !== "identify") {
          sent.push(message.type)
          return
        }
        return new Promise<void>((resolve) => {
          identified = () => {
            sent.push("identify")
            resolve()
          }
        })
      },
    }
    const { client, drops } = webClient({ adapter })
    client.identify("user-1")
    client.track("cart.updated", {})
    client.setConsent({ analytics: "denied" })
    identified()
    await client.flush()

    // The withdrawal does not wait behind the identify the tool is still taking.
    expect(sent).toEqual(["consent", "identify"])
    expect(drops).toEqual([["consent", "cart.updated"]])
  })

  it("does not start an unused adapter to flush it or shut it down", async () => {
    const factory = vi.fn(async () => createMemoryAdapter().adapter)
    const { client } = webClient({ adapter: factory })
    client.identify("user-1")
    await client.flush()
    await client.shutdown()
    expect(factory).not.toHaveBeenCalled()
  })

  it("sends nothing after shutdown", async () => {
    const shutdown = vi.fn()
    const memory = createMemoryAdapter()
    const { client, drops } = webClient({
      adapter: { ...memory.adapter, shutdown },
    })
    client.identify("user-1")
    await client.shutdown()
    client.track("cart.updated", {})
    expect(shutdown).toHaveBeenCalledTimes(1)
    expect(memory.messages).toEqual([])
    expect(drops).toEqual([["closed", "cart.updated"]])
  })
})

describe("sampling", () => {
  const usersKeptAt = (rate: number, name: string) =>
    Array.from({ length: 400 }, (_unused, index) => `user-${index}`).filter(
      (userId) => isSampledIn(userId, name, rate),
    )

  it("keeps or drops every occurrence of an event for one account", () => {
    const { client, messages } = webClient()
    const kept = usersKeptAt(0.5, "page.scrolled")
    expect(kept.length).toBeGreaterThan(150)
    expect(kept.length).toBeLessThan(250)

    for (let index = 0; index < 400; index += 1) {
      client.identify(`user-${index}`)
      client.track("page.scrolled", {})
      client.track("page.scrolled", {})
    }
    const tracked = messages.filter((message) => message.type === "track")
    expect(tracked).toHaveLength(kept.length * 2)
    expect(tracked[0]).toMatchObject({ sampleRate: 0.5 })
  })

  it("lets configuration lower a web event and never samples one the server emits", () => {
    const { client, messages, drops } = webClient({
      sampling: { default: 0, events: { "page.clicked": 0 } },
    })
    client.identify("user-1")
    client.track("page.clicked", { source: "card" })
    client.track("signup.clicked", {})
    client.track("cart.updated", {})
    expect(summary(messages)).toEqual([
      "identify user-1",
      "track cart.updated user-1",
    ])
    expect(drops.map(([reason]) => reason)).toEqual([
      "sampled_out",
      "sampled_out",
    ])
  })
})

describe("page and group", () => {
  it("sends a route name with bounded properties only", () => {
    const { client, messages } = webClient()
    client.identify("user-1")
    client.page("order_page", { tab: "history", note: "free text here" })
    client.group("organisation", "org-1")
    expect(messages.slice(1)).toMatchObject([
      { type: "page", name: "order_page", properties: { tab: "history" } },
      { type: "group", groupType: "organisation", groupId: "org-1" },
    ])
    expect(() => client.page("/orders/64b7f3c2a1d4e5f6a7b8c9d0")).toThrow(
      AnalyticsViolationError,
    )
  })
})

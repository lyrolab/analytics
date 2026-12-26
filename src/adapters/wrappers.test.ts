import { describe, expect, it, vi } from "vitest"
import type { AnalyticsAdapter } from "../adapter.js"
import { createAnalyticsClient } from "../client.js"
import { defineCatalog, event } from "../definition.js"
import type { AnalyticsMessage } from "../messages.js"
import { isSampledIn } from "../sampling.js"
import { createMemoryAdapter } from "../testing/index.js"
import { throwOnViolation } from "../violations.js"
import { createBatchingAdapter } from "./batching.js"
import { createFanOutAdapter } from "./fan-out.js"
import { createLazyAdapter } from "./lazy.js"
import { createUserSamplingAdapter, isUserSampledIn } from "./user-sampling.js"

const catalog = defineCatalog({
  "order.created": event({ emitter: "server" }),
  "page.scrolled": event({ emitter: "web", sampleRate: 0.5 }),
  "signup.clicked": event({ emitter: "web", anonymous: true }),
  "cart.opened": event({ emitter: "web" }),
})

const serverClient = (adapter: AnalyticsAdapter) =>
  createAnalyticsClient({
    catalog,
    source: "server",
    adapter,
    onViolation: throwOnViolation,
  })

const granted = { consent: { analytics: "granted" } } as const

const tracked = (messages: AnalyticsMessage[]) =>
  messages.flatMap((message) =>
    message.type === "track" ? [message.actor.userId] : [],
  )

// Shaped like the ids of the database: a shared prefix and a counter at the end.
const userIds = Array.from(
  { length: 4000 },
  (_, index) => `66f1a2b3c4d5e6f7a8b${index.toString(16).padStart(5, "0")}`,
)

describe("fan-out", () => {
  const webCatalogClient = (adapter: AnalyticsAdapter) =>
    createAnalyticsClient({
      catalog,
      source: "web",
      adapter,
      consent: { analytics: "granted" },
      onViolation: throwOnViolation,
    })

  /** A tool that refuses the first messages of one type. */
  const refusing = (type: AnalyticsMessage["type"], times: number) => {
    const sent: string[] = []
    let left = times
    const adapter: AnalyticsAdapter = {
      name: "flaky",
      send: (message) => {
        if (message.type === type && left > 0) {
          left -= 1
          throw new Error("tool down")
        }
        sent.push(`${message.type} ${message.actor.userId ?? "visitor"}`)
      },
    }
    return { adapter, sent }
  }

  it("holds a visitor's message back from the tool that did not take the reset", () => {
    const healthy = createMemoryAdapter("healthy")
    // The reset itself, then the try before each of the two visitor events.
    const flaky = refusing("reset", 3)
    const onError = vi.fn()
    const client = webCatalogClient(
      createFanOutAdapter([flaky.adapter, healthy.adapter], { onError }),
    )
    client.identify("u1")
    client.track("cart.opened", {})
    client.identify(null)
    client.track("signup.clicked", {})
    client.track("signup.clicked", {})

    // The other tool got both visitor events. This one got neither, under the account it holds.
    expect(tracked(healthy.messages).slice(-2)).toEqual([null, null])
    expect(flaky.sent).toEqual(["identify u1", "track u1"])
    expect(onError).toHaveBeenCalledTimes(3)

    client.track("signup.clicked", {})
    expect(flaky.sent.slice(2)).toEqual(["reset visitor", "track visitor"])
  })

  it("tells the tool again who the account is when it did not take the identify", () => {
    const healthy = createMemoryAdapter("healthy")
    // The identify itself, then the try before the first event.
    const flaky = refusing("identify", 2)
    const client = webCatalogClient(
      createFanOutAdapter([flaky.adapter, healthy.adapter]),
    )
    client.identify("u1")
    client.track("cart.opened", {})
    expect(flaky.sent).toEqual([])

    client.track("cart.opened", {})
    expect(flaky.sent).toEqual(["identify u1", "track u1"])
    expect(tracked(healthy.messages)).toEqual(["u1", "u1"])
  })

  it("gives a withdrawal of consent to a tool at once, with no identify tried again before it", () => {
    // The identify itself, then the try before the event.
    const flaky = refusing("identify", 2)
    const client = webCatalogClient(
      createFanOutAdapter([flaky.adapter, createMemoryAdapter("ok").adapter]),
    )
    client.identify("u1")
    client.track("cart.opened", {})
    client.setConsent({ analytics: "denied" })

    // The identify it refused would pass now: it is not what an account that opted out asked for.
    expect(flaky.sent).toEqual(["consent u1"])
  })

  it("does not send what waited behind a retry once consent is withdrawn", async () => {
    const sent: string[] = []
    let attempts = 0
    let release: () => void = () => undefined
    const slow: AnalyticsAdapter = {
      name: "slow",
      send: (message) => {
        const line = `${message.type} ${message.actor.userId ?? "visitor"}`
        if (message.type !== "identify") {
          sent.push(line)
          return
        }
        attempts += 1
        if (attempts === 1) throw new Error("tool down")
        return new Promise<void>((resolve) => {
          release = () => {
            sent.push(line)
            resolve()
          }
        })
      },
    }
    const client = webCatalogClient(
      createFanOutAdapter([slow, createMemoryAdapter("ok").adapter]),
    )
    client.identify("u1")
    client.track("cart.opened", {})
    // This one waits in the fan-out, behind the identify that is tried again.
    client.track("cart.opened", {})
    client.setConsent({ analytics: "denied" })
    release()
    await client.flush()

    expect(sent).toEqual(["consent u1", "identify u1"])
  })

  it("gives every tool the same message", () => {
    const first = createMemoryAdapter("first")
    const second = createMemoryAdapter("second")
    const adapter = createFanOutAdapter([first.adapter, second.adapter])
    const client = serverClient(adapter)

    client.track("order.created", {}, { userId: "u1", ...granted })

    client.track("order.created", {}, { userId: "u2", ...granted })

    // In the same tick: tools that answer at once do not make the client wait.
    expect(adapter.name).toBe("first+second")
    expect(tracked(first.messages)).toEqual(["u1", "u2"])
    expect(second.messages).toEqual(first.messages)
  })

  it("keeps sending to the other tools when one fails", async () => {
    const healthy = createMemoryAdapter("healthy")
    const onError = vi.fn()
    const adapter = createFanOutAdapter(
      [
        {
          name: "throws",
          send: () => {
            throw new Error("down")
          },
        },
        { name: "rejects", send: () => Promise.reject(new Error("slow")) },
        healthy.adapter,
      ],
      { onError },
    )
    const client = serverClient(adapter)

    client.track("order.created", {}, { userId: "u1", ...granted })
    await client.flush()

    expect(tracked(healthy.messages)).toEqual(["u1"])
    expect(onError.mock.calls.map(([, name]) => name).sort()).toEqual([
      "rejects",
      "throws",
    ])
  })

  it("flushes and shuts down every tool, even after one fails", async () => {
    const flush = vi.fn()
    const shutdown = vi.fn()
    const adapter = createFanOutAdapter([
      {
        name: "broken",
        send: () => undefined,
        flush: () => Promise.reject(new Error("down")),
        shutdown: () => {
          throw new Error("down")
        },
      },
      { name: "healthy", send: () => undefined, flush, shutdown },
      { name: "bare", send: () => undefined },
    ])

    await adapter.flush?.()
    await adapter.shutdown?.()

    expect(flush).toHaveBeenCalledTimes(1)
    expect(shutdown).toHaveBeenCalledTimes(1)
  })
})

describe("batching", () => {
  const track = (name: string) =>
    ({ type: "track", event: name }) as unknown as AnalyticsMessage
  const denied = {
    type: "consent",
    consent: { analytics: "denied" },
  } as unknown as AnalyticsMessage
  const names = (messages: readonly AnalyticsMessage[]) =>
    messages.map((message) =>
      message.type === "track" ? message.event : message.type,
    )

  it("keeps what has not left when consent is withdrawn", async () => {
    const batches: string[][] = []
    const adapter = createBatchingAdapter({
      name: "acme",
      deliver: (messages) => void batches.push(names(messages)),
    })
    void adapter.send(track("a"))
    void adapter.send(denied)
    await adapter.flush?.()

    expect(batches).toEqual([["consent"]])
  })

  it("does not send a batch again that failed before a withdrawal", async () => {
    const attempts: string[][] = []
    let fail: (error: Error) => void = () => undefined
    const adapter = createBatchingAdapter({
      name: "acme",
      maxBatchSize: 1,
      deliver: (messages) => {
        attempts.push(names(messages))
        if (attempts.length > 1) return
        return new Promise<void>((_resolve, reject) => (fail = reject))
      },
    })
    void adapter.send(track("a"))
    void adapter.send(denied)
    fail(new Error("tool down"))
    await adapter.flush?.()

    expect(attempts).toEqual([["a"], ["consent"]])
  })
})

describe("user sampling", () => {
  it("keeps about the asked share of accounts", () => {
    for (const rate of [0.05, 0.15, 0.5]) {
      const kept = userIds.filter((id) => isUserSampledIn(id, rate)).length
      expect(kept / userIds.length).toBeGreaterThan(rate * 0.8)
      expect(kept / userIds.length).toBeLessThan(rate * 1.2)
    }
  })

  it("keeps everyone at 1 and no one at 0", () => {
    expect(userIds.every((id) => isUserSampledIn(id, 1))).toBe(true)
    expect(userIds.some((id) => isUserSampledIn(id, 0))).toBe(false)
  })

  it("keeps the accounts of a lower rate when the rate goes up", () => {
    const low = userIds.filter((id) => isUserSampledIn(id, 0.1))
    expect(low.every((id) => isUserSampledIn(id, 0.3))).toBe(true)
  })

  it("sends everything about a kept account and nothing about the others", () => {
    const memory = createMemoryAdapter()
    const client = serverClient(createUserSamplingAdapter(memory.adapter, 0.2))
    const sample = userIds.slice(0, 200)

    for (const userId of sample) {
      client.track("order.created", {}, { userId, ...granted })
      client.track("order.created", {}, { userId, ...granted })
    }

    const keptUsers = sample.filter((id) => isUserSampledIn(id, 0.2))
    expect(keptUsers.length).toBeGreaterThan(0)
    expect(keptUsers.length).toBeLessThan(sample.length)
    expect(tracked(memory.messages)).toEqual(
      keptUsers.flatMap((id) => [id, id]),
    )
    expect(
      memory.messages.every(
        (message) =>
          message.actor.userId !== null &&
          keptUsers.includes(message.actor.userId),
      ),
    ).toBe(true)
  })

  it("tells the tool the share it received", () => {
    const memory = createMemoryAdapter()
    const adapter = createUserSamplingAdapter(memory.adapter, 0.2)
    // An account both rates keep: the one of the tool and the one of the event.
    const keptUser = userIds.find(
      (id) => isUserSampledIn(id, 0.2) && isSampledIn(id, "page.scrolled", 0.5),
    ) as string
    const client = createAnalyticsClient({
      catalog,
      source: "web",
      adapter,
      consent: { analytics: "granted" },
      onViolation: throwOnViolation,
    })
    client.identify(keptUser)

    client.track("page.scrolled", {})

    const [message] = memory.messages.filter((m) => m.type === "track")
    expect(message.sampleRate).toBeCloseTo(0.5 * 0.2)
  })

  it("does not sample a visitor, who has no stable id", () => {
    const memory = createMemoryAdapter()
    const client = createAnalyticsClient({
      catalog,
      source: "web",
      adapter: createUserSamplingAdapter(memory.adapter, 0.01),
      consent: { analytics: "granted" },
      onViolation: throwOnViolation,
    })

    client.track("signup.clicked", {})

    expect(tracked(memory.messages)).toEqual([null])
  })

  it("is the tool itself at rate 1", () => {
    const memory = createMemoryAdapter()
    expect(createUserSamplingAdapter(memory.adapter, 1)).toBe(memory.adapter)
  })
})

describe("an adapter built on demand", () => {
  const webClientOf = (adapter: AnalyticsAdapter) =>
    createAnalyticsClient({
      catalog,
      source: "web",
      adapter,
      consent: { analytics: "granted" },
      onViolation: throwOnViolation,
    })
  const excluded = userIds.find((id) => !isUserSampledIn(id, 0.2)) as string
  const kept = userIds.find((id) => isUserSampledIn(id, 0.2)) as string

  it("never builds a tool for an account outside its share", () => {
    const memory = createMemoryAdapter()
    const create = vi.fn(() => memory.adapter)
    const client = webClientOf(
      createUserSamplingAdapter(createLazyAdapter("acme", create), 0.2),
    )

    client.identify(excluded)
    client.track("cart.opened", {})
    // Leaving that account sends a reset: there is nothing to clear in a tool that never started.
    client.identify(kept)
    expect(create).not.toHaveBeenCalled()

    client.track("cart.opened", {})
    expect(create).toHaveBeenCalledTimes(1)
    expect(tracked(memory.messages)).toEqual([kept])
  })

  it("tells a tool that started about a withdrawal of consent, whoever is signed in", () => {
    const memory = createMemoryAdapter()
    const create = vi.fn(() => memory.adapter)
    const client = webClientOf(
      createUserSamplingAdapter(createLazyAdapter("acme", create), 0.2),
    )
    client.identify(kept)
    client.track("cart.opened", {})
    client.identify(excluded)
    client.track("cart.opened", {})
    client.setConsent({ analytics: "denied" })

    expect(memory.messages.map((message) => message.type)).toEqual([
      "identify",
      "track",
      "reset",
      "consent",
    ])
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("tries again after a build that failed, and drops everything for a tool with no settings", () => {
    const memory = createMemoryAdapter()
    const create = vi
      .fn<() => AnalyticsAdapter | null>()
      .mockImplementationOnce(() => {
        throw new Error("sdk failed to start")
      })
      .mockImplementation(() => memory.adapter)
    const client = webClientOf(createLazyAdapter("acme", create))
    client.identify("u1")
    client.track("cart.opened", {})
    client.track("cart.opened", {})
    expect(tracked(memory.messages)).toEqual(["u1"])

    const missing = vi.fn(() => null)
    const unconfigured = webClientOf(createLazyAdapter("acme", missing))
    unconfigured.identify("u1")
    unconfigured.track("cart.opened", {})
    unconfigured.track("cart.opened", {})
    expect(missing).toHaveBeenCalledTimes(1)
  })
})

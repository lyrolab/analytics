import { afterEach, expect, it, vi } from "vitest"
import {
  createAnalytics,
  createTestProvider,
  defineEvent,
  type Message,
  type Provider,
} from "../src/index.js"

const checkoutStarted = defineEvent("checkout_started")
const orderPaid = defineEvent<{ order_id: string; coupon?: string }>(
  "order_paid",
)
const searched = defineEvent<{ query?: string }>("searched")

afterEach(() => vi.restoreAllMocks())
const silenceErrors = () =>
  vi.spyOn(console, "error").mockImplementation(() => {})

it("builds events whose properties are typed and only optional when none is required", () => {
  expect(checkoutStarted()).toEqual({
    name: "checkout_started",
    properties: {},
  })
  expect(orderPaid({ order_id: "o1" })).toEqual({
    name: "order_paid",
    properties: { order_id: "o1" },
  })
  expect(searched().properties).toEqual({})
  // @ts-expect-error -- a required property is missing
  orderPaid()
  // @ts-expect-error -- the property has the wrong type
  orderPaid({ order_id: 1 })
  // @ts-expect-error -- the event has no properties
  checkoutStarted({ order_id: "o1" })
})

it("reports an event with who, when and how much", async () => {
  const provider = createTestProvider()
  const analytics = createAnalytics({ provider })
  const timestamp = new Date("2030-01-01")

  analytics.track(checkoutStarted())
  analytics.track(orderPaid({ order_id: "o1" }), {
    userId: "u1",
    groupIds: ["g1"],
    timestamp,
    revenue: 4990,
  })
  await analytics.flush()

  expect(provider.messages).toEqual([
    {
      type: "track",
      event: checkoutStarted(),
      timestamp: expect.any(Date),
      userId: null,
      groupIds: [],
      page: null,
    },
    {
      type: "track",
      event: orderPaid({ order_id: "o1" }),
      revenue: 4990,
      timestamp,
      userId: "u1",
      groupIds: ["g1"],
      page: null,
    },
  ])
})

it("stores the profiles of a user and of the groups that have one", async () => {
  const provider = createTestProvider()
  const analytics = createAnalytics({ provider })
  const acme = { id: "g2", type: "organization", name: "Acme" }

  analytics.identify({ user: { id: "u1" }, groups: [{ id: "g1" }, acme] })
  await analytics.flush()

  expect(provider.messages).toMatchObject([
    { type: "group", group: acme },
    { type: "identify", user: { id: "u1" }, groupIds: ["g1", "g2"] },
  ])
})

it("lets beforeSend change, drop or delay a message", async () => {
  const provider = createTestProvider()
  const analytics = createAnalytics({
    provider,
    beforeSend: async (message) => {
      await Promise.resolve()
      if (message.type !== "track") return message
      if (message.event.name === "searched") return null
      return { ...message, event: { name: "renamed", properties: {} } }
    },
  })

  analytics.track(searched())
  analytics.track(checkoutStarted())
  await analytics.flush()

  expect(provider.events).toEqual([{ name: "renamed", properties: {} }])
})

it("drops the message and goes on when beforeSend or the provider fails", async () => {
  const error = silenceErrors()
  const sent: Message[] = []
  const provider: Provider = {
    send(message) {
      if (message.userId === "unlucky") throw new Error("no network")
      sent.push(message)
    },
  }
  const analytics = createAnalytics({
    provider,
    beforeSend(message) {
      if (message.userId === "unreadable") throw new Error("a bug in the app")
      return message
    },
  })

  analytics.track(checkoutStarted(), { userId: "unreadable" })
  analytics.track(checkoutStarted(), { userId: "unlucky" })
  analytics.track(checkoutStarted(), { userId: "lucky" })
  await analytics.flush()

  expect(sent.map(({ userId }) => userId)).toEqual(["lucky"])
  expect(error).toHaveBeenCalledTimes(2)
})

it("sends ten messages at a time and flush waits for all of them", async () => {
  let running = 0
  let most = 0
  let sent = 0
  const analytics = createAnalytics({
    provider: {
      async send() {
        most = Math.max(most, (running += 1))
        await new Promise((resolve) => setTimeout(resolve, 2))
        running -= 1
        sent += 1
      },
    },
  })

  for (let index = 0; index < 35; index += 1) analytics.track(checkoutStarted())
  await analytics.flush()

  expect({ most, sent }).toEqual({ most: 10, sent: 35 })
})

it("flushes what was reported before, on a server that never stops reporting", async () => {
  const analytics = createAnalytics({
    provider: { send: () => new Promise((resolve) => setTimeout(resolve, 5)) },
  })
  const timer = setInterval(() => analytics.track(checkoutStarted()), 1)
  analytics.track(checkoutStarted())
  await analytics.flush()
  clearInterval(timer)
})

it("does not wait for ever, nor keep everything, when the provider does not answer", async () => {
  vi.useFakeTimers()
  const error = silenceErrors()
  let received = 0
  const analytics = createAnalytics({
    provider: {
      send() {
        received += 1
        return new Promise(() => {})
      },
    },
  })
  for (let index = 0; index < 10_100; index += 1)
    analytics.track(checkoutStarted())
  expect(received).toBe(10)
  expect(error).toHaveBeenCalledOnce()

  let isFlushed = false
  void analytics.flush().then(() => {
    isFlushed = true
  })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(received).toBe(20)
  await vi.advanceTimersByTimeAsync(10_000 * 1_000)
  expect(received).toBe(10_010)
  expect(isFlushed).toBe(true)
  vi.useRealTimers()
})

it("does nothing without a provider", async () => {
  const beforeSend = vi.fn()
  const analytics = createAnalytics({ provider: null, beforeSend })

  analytics.track(checkoutStarted())
  analytics.identify({ user: { id: "u1" } })
  await analytics.flush()

  expect(beforeSend).not.toHaveBeenCalled()
})

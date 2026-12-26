import { inspect } from "node:util"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createAnalyticsClient } from "../client.js"
import { defineCatalog, event } from "../definition.js"
import {
  adapterConformanceCases,
  type DeliveredEvent,
} from "../testing/index.js"
import { createOpenPanelWebAdapter, type OpenPanelWebOptions } from "./web.js"

const TOKEN = "token_do_not_leak"

const catalog = defineCatalog({
  "checkout.started": event({ emitter: "web" }),
  "cart.opened": event({ emitter: "web", anonymous: true }),
})

const fetchMock = vi.fn<typeof fetch>()

const setup = (options: OpenPanelWebOptions = {}) => {
  const errors: unknown[] = []
  const client = createAnalyticsClient({
    catalog,
    source: "web",
    adapter: createOpenPanelWebAdapter(options),
    consent: { analytics: "granted" },
    onError: (error) => errors.push(error),
  })
  client.identify("user-1")
  return { client, errors }
}

const request = (call = 0) => {
  const [url, init] = fetchMock.mock.calls[call]
  return {
    url: String(url),
    init,
    headers: Object.fromEntries(new Headers(init?.headers)),
    body: JSON.parse(init?.body as string),
  }
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => new Response(null, { status: 204 }))
  vi.stubGlobal("fetch", fetchMock)
  vi.stubGlobal("location", {
    href: "https://shop.example.com/orders/42?coupon=abc",
    origin: "https://shop.example.com",
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("the requests it sends", () => {
  it("posts to the page's own origin, with the headers of the account", async () => {
    const { client, errors } = setup({
      getAuthHeaders: async () => ({ authorization: `Bearer ${TOKEN}` }),
    })
    client.track("checkout.started", {})
    await client.flush()

    const sent = request()
    expect(sent.url).toBe("https://shop.example.com/api/analytics")
    expect(sent.init).toMatchObject({
      method: "POST",
      redirect: "error",
      credentials: "same-origin",
      keepalive: true,
      referrerPolicy: "no-referrer",
    })
    expect(sent.headers).toEqual({
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
    })
    expect(sent.body).toEqual({
      event: "checkout.started",
      userId: "user-1",
      properties: {},
    })
    expect(errors).toEqual([])
  })

  it("says nothing of the page it runs on", async () => {
    const { client } = setup()
    client.track("checkout.started", {})
    await client.flush()
    const { url, headers, body } = request()
    expect(JSON.stringify({ url, headers, body })).not.toMatch(
      /orders|coupon|referrer/,
    )
  })

  it("says that a visitor made the event", async () => {
    const { client } = setup()
    client.reset()
    client.track("cart.opened", {})
    await client.flush()
    expect(request().body.userId).toBeNull()
  })

  it("asks for the auth headers again for each request", async () => {
    const getAuthHeaders = vi
      .fn<() => Record<string, string>>()
      .mockReturnValueOnce({ authorization: "first" })
      .mockReturnValueOnce({ authorization: "second" })
    const { client } = setup({ getAuthHeaders })
    client.track("checkout.started", {})
    client.track("checkout.started", {})
    await client.flush()
    expect([0, 1].map((call) => request(call).headers.authorization)).toEqual([
      "first",
      "second",
    ])
  })

  it.each([
    "https://other.example.com/api/analytics",
    "//other.example.com/api/analytics",
    "https:\\\\other.example.com",
    "http://shop.example.com/api/analytics",
    "https://shop.example.com:8443/api/analytics",
  ])("never sends credentials to another origin (%s)", async (endpoint) => {
    const getAuthHeaders = vi.fn(() => ({ authorization: TOKEN }))
    const { client } = setup({ endpoint, getAuthHeaders })
    client.track("checkout.started", {})
    await client.flush()
    expect(getAuthHeaders).not.toHaveBeenCalled()
    expect(request().headers).toEqual({ "content-type": "application/json" })
    expect(request().init?.credentials).toBe("omit")
  })
})

describe("failures", () => {
  it.each([
    [
      "a token that is not a valid header",
      () => ({ authorization: `${TOKEN}\nx` }),
    ],
    [
      "a session that throws",
      () => {
        throw new Error(TOKEN)
      },
    ],
    ["a session that rejects", () => Promise.reject(new Error(TOKEN))],
  ])("reports %s without quoting it", async (_label, getAuthHeaders) => {
    const { client, errors } = setup({ getAuthHeaders })
    client.track("checkout.started", {})
    await client.flush()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(errors).toMatchObject([{ reason: "invalid_request" }])
    expect(inspect(errors, { depth: 9, showHidden: true })).not.toContain(TOKEN)
  })

  it("gives up on auth headers that never come, then sends the next event", async () => {
    // Only the first event reaches its timeout, however slow the machine is.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const getAuthHeaders = vi
      .fn<() => Record<string, string> | Promise<Record<string, string>>>()
      .mockImplementationOnce(() => {
        setImmediate(() => vi.advanceTimersByTime(20))
        return new Promise(() => undefined)
      })
      .mockReturnValueOnce({})
    const { client, errors } = setup({ getAuthHeaders, timeoutMs: 20 })
    client.track("checkout.started", {})
    client.track("checkout.started", {})
    await client.flush()
    expect(errors).toMatchObject([{ reason: "timeout" }])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("reports a refusal and does not try again", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 503 }))
    const { client, errors } = setup()
    client.track("checkout.started", {})
    await client.flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(errors).toMatchObject([{ reason: "rejected", status: 503 }])
  })

  it("sends nothing where there is no page to resolve the endpoint from", async () => {
    vi.stubGlobal("location", undefined)
    const { client, errors } = setup()
    client.track("checkout.started", {})
    await client.flush()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(errors).toMatchObject([{ reason: "invalid_request" }])
  })
})

it("drops an event still waiting for its auth headers when consent is withdrawn", async () => {
  let signedIn = (_headers: Record<string, string>) => {}
  const { client } = setup({
    getAuthHeaders: () =>
      new Promise((resolve) => {
        signedIn = resolve
      }),
  })
  client.track("checkout.started", {})
  client.setConsent({ analytics: "denied" })
  signedIn({})
  await client.flush()
  expect(fetchMock).not.toHaveBeenCalled()
})

describe("conformance", () => {
  const createProbe = () => {
    fetchMock.mockClear()
    return {
      adapter: createOpenPanelWebAdapter(),
      delivered: (): DeliveredEvent[] =>
        fetchMock.mock.calls.map((_, call) => request(call).body),
    }
  }

  for (const check of adapterConformanceCases({
    source: "web",
    createProbe,
    envelopeKeys: { version: "event_version", sampleRate: "sample_rate" },
  })) {
    it(check.name, check.run)
  }
})

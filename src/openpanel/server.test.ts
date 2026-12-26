import { once } from "node:events"
import { createServer, type RequestListener, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { inspect } from "node:util"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createAnalyticsClient } from "../client.js"
import { defineCatalog, event } from "../definition.js"
import type { AnalyticsMessage, TrackMessage } from "../messages.js"
import { p } from "../schema.js"
import {
  adapterConformanceCases,
  type DeliveredEvent,
} from "../testing/index.js"
import { MAX_IN_FLIGHT } from "./delivery.js"
import {
  createOpenPanelServerAdapter,
  DeliveryError,
  type OpenPanelServerOptions,
} from "./server.js"

const SECRET = "sec_do_not_leak"

const setup = (options: Partial<OpenPanelServerOptions> = {}) => {
  const errors: DeliveryError[] = []
  const adapter = createOpenPanelServerAdapter({
    apiUrl: "https://openpanel.example.com/api",
    clientId: "client-1",
    clientSecret: SECRET,
    onError: (error) => errors.push(error),
    ...options,
  })
  return { adapter, errors }
}

const base = {
  id: "message-1",
  stableId: false,
  timestamp: new Date("2026-01-02T03:04:05.678Z"),
  source: "server",
  actor: { userId: "user-1", anonymousId: null },
} as const

const track = (overrides: Partial<TrackMessage> = {}): TrackMessage => ({
  ...base,
  type: "track",
  event: "order.created",
  version: 1,
  properties: { is_first: true },
  sampleRate: 1,
  ...overrides,
})

const fetchMock = vi.fn<typeof fetch>()
const bodyOf = (call: number) =>
  JSON.parse(fetchMock.mock.calls[call][1]?.body as string)

describe("the requests it sends", () => {
  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockImplementation(async () => new Response("{}"))
    vi.stubGlobal("fetch", fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it("posts a track event with the credentials in the headers only", async () => {
    const { adapter, errors } = setup()
    await adapter.send(track())
    await adapter.flush?.()

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe("https://openpanel.example.com/api/track")
    expect(init).toMatchObject({ method: "POST", redirect: "error" })
    expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
      "content-type": "application/json",
      "openpanel-client-id": "client-1",
      "openpanel-client-secret": SECRET,
    })
    expect(bodyOf(0)).toEqual({
      type: "track",
      payload: {
        name: "order.created",
        profileId: "user-1",
        properties: {
          is_first: true,
          __timestamp: "2026-01-02T03:04:05.678Z",
          __geo: false,
        },
      },
    })
    expect(errors).toEqual([])
  })

  it("sends a visitor without a profile, and with the device id the host gave", async () => {
    const { adapter } = setup()
    await adapter.send(track({ actor: { userId: null, anonymousId: null } }))
    await adapter.send(track({ actor: { userId: null, anonymousId: "v-1" } }))
    await adapter.send(track({ actor: { userId: "u", anonymousId: "v-1" } }))
    await adapter.flush?.()

    expect(bodyOf(0).payload).not.toHaveProperty("profileId")
    expect(bodyOf(0).payload.properties).not.toHaveProperty("__deviceId")
    expect(bodyOf(1).payload).not.toHaveProperty("profileId")
    expect(bodyOf(1).payload.properties.__deviceId).toBe("v-1")
    expect(bodyOf(2).payload.properties).not.toHaveProperty("__deviceId")
  })

  it("identifies only when there is a trait to store, and assigns groups", async () => {
    const { adapter } = setup()
    const messages: AnalyticsMessage[] = [
      { ...base, type: "identify", traits: {} },
      { ...base, type: "identify", traits: { plan: "pro" } },
      {
        ...base,
        type: "group",
        groupType: "team",
        groupId: "team-1",
        traits: {},
      },
      { ...base, type: "page", name: "home", properties: {} },
      { ...base, type: "reset" },
      { ...base, type: "consent", consent: { analytics: "denied" } },
    ]
    for (const message of messages) await adapter.send(message)
    await adapter.flush?.()

    expect(fetchMock.mock.calls.map((_, index) => bodyOf(index))).toEqual([
      {
        type: "identify",
        payload: {
          profileId: "user-1",
          properties: { plan: "pro", __geo: false },
        },
      },
      {
        type: "assign_group",
        payload: { profileId: "user-1", groupIds: ["team-1"] },
      },
    ])
  })

  it("adds the extra headers, which cannot replace its own", async () => {
    const { adapter } = setup({
      apiUrl: "https://openpanel.example.com/",
      headers: { "X-Proxy-Token": "t", "OpenPanel-Client-Id": "other" },
    })
    await adapter.send(track())
    await adapter.flush?.()
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe("https://openpanel.example.com/track")
    const headers = new Headers(init?.headers)
    expect(headers.get("x-proxy-token")).toBe("t")
    expect(headers.get("openpanel-client-id")).toBe("client-1")
  })

  it.each([
    ["a malformed secret", { clientSecret: `${SECRET}\n` + "x" }],
    ["a malformed extra header", { headers: { "x-token": `${SECRET}\nx` } }],
    ["a malformed URL", { apiUrl: `not a url ${SECRET}` }],
  ])("reports %s without quoting it", async (_label, options) => {
    const { adapter, errors } = setup(options)
    await adapter.send(track())
    await adapter.flush?.()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(errors).toMatchObject([{ reason: "invalid_request", status: null }])
    expect(inspect(errors, { depth: 9, showHidden: true })).not.toContain(
      SECRET,
    )
  })

  it("replaces the error of a failed fetch, whatever it holds", async () => {
    fetchMock.mockRejectedValue(
      new TypeError(`fetch failed ${SECRET}`, { cause: { secret: SECRET } }),
    )
    const { adapter, errors } = setup()
    await adapter.send(track())
    await adapter.flush?.()
    expect(errors).toMatchObject([{ reason: "network" }])
    expect(inspect(errors, { depth: 9, showHidden: true })).not.toContain(
      SECRET,
    )
  })

  it("survives an error handler that throws", async () => {
    fetchMock.mockRejectedValue(new Error("down"))
    const { adapter } = setup({
      onError: () => {
        throw new Error("handler")
      },
    })
    await adapter.send(track())
    await expect(adapter.flush?.()).resolves.toBeUndefined()
  })

  it("does not let one slow request hold the next events back", async () => {
    const answers: (() => void)[] = []
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push(() => resolve(new Response("{}")))
        }),
    )
    const { adapter, errors } = setup()
    const client = createAnalyticsClient({
      catalog: defineCatalog({ "order.paid": event({ emitter: "server" }) }),
      source: "server",
      adapter,
      consent: { analytics: "granted" },
    })
    const total = MAX_IN_FLIGHT + 5
    for (let index = 0; index < total; index += 1) {
      client.track("order.paid", {}, { userId: `user-${index}` })
    }
    // The client keeps what does not fit, and sends it as answers come in.
    await vi.waitFor(() => expect(answers).toHaveLength(MAX_IN_FLIGHT))

    fetchMock.mockImplementation(async () => new Response("{}"))
    for (const answer of answers) answer()
    await client.shutdown()
    expect(fetchMock).toHaveBeenCalledTimes(total)
    expect(errors).toEqual([])
  })

  it("refuses relayed events past the limit, and still takes the server's own", async () => {
    const answers: (() => void)[] = []
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push(() => resolve(new Response("{}")))
        }),
    )
    const { adapter, errors } = setup()
    for (let index = 0; index < MAX_IN_FLIGHT + 3; index += 1) {
      await adapter.send(track({ source: "web" }))
    }
    expect(errors.map((error) => error.reason)).toEqual([
      "overloaded",
      "overloaded",
      "overloaded",
    ])

    await adapter.send(track())
    await vi.waitFor(() => expect(answers).toHaveLength(MAX_IN_FLIGHT + 1))
    expect(bodyOf(MAX_IN_FLIGHT).payload.name).toBe("order.created")
    for (const answer of answers) answer()
    await adapter.flush?.()
    expect(errors).toHaveLength(3)
  })
})

describe("against a real HTTP server", () => {
  let server: Server | undefined
  // The timeout of the adapter ends when a test says so, however slow the machine is.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    server?.closeAllConnections()
    server?.close()
  })

  const listen = async (listener: RequestListener) => {
    server = createServer(listener)
    await new Promise<void>((resolve) =>
      server?.listen(0, "127.0.0.1", resolve),
    )
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }

  const deliverTo = async (
    listener: RequestListener,
    options: Partial<OpenPanelServerOptions> = {},
  ) => {
    let requests = 0
    const apiUrl = await listen((request, response) => {
      requests += 1
      request.resume()
      listener(request, response)
    })
    const { adapter, errors } = setup({ apiUrl, ...options })
    await adapter.send(track())
    await adapter.flush?.()
    return { requests, errors }
  }

  /** Runs `act` once the adapter has the status and has started on the body. */
  const onceAnswered = (act: () => void) => {
    const send = fetch
    vi.stubGlobal("fetch", async (...request: Parameters<typeof fetch>) => {
      const response = await send(...request)
      setImmediate(act)
      return response
    })
  }

  it("reports the status of a refusal, and nothing of its body", async () => {
    const { errors } = await deliverTo((_request, response) => {
      response.writeHead(401).end(`bad secret ${SECRET}`)
    })
    expect(errors).toMatchObject([{ reason: "rejected", status: 401 }])
    expect(inspect(errors, { depth: 9 })).not.toContain(SECRET)
  })

  it("does not follow a redirect, which would carry the secret away", async () => {
    const { requests, errors } = await deliverTo((_request, response) => {
      response.writeHead(307, { location: "/elsewhere" }).end()
    })
    expect(requests).toBe(1)
    expect(errors).toMatchObject([{ reason: "network" }])
  })

  it("gives up after the timeout and does not try again", async () => {
    const { requests, errors } = await deliverTo(
      () => vi.advanceTimersByTime(50),
      { timeoutMs: 50 },
    )
    expect(requests).toBe(1)
    expect(errors).toMatchObject([{ reason: "timeout" }])
  })

  it("counts an accepted event as delivered when the body stalls", async () => {
    onceAnswered(() => vi.advanceTimersByTime(50))
    const { errors } = await deliverTo(
      (_request, response) => {
        response.writeHead(200, { "content-length": "100" })
        response.write("{")
      },
      { timeoutMs: 50 },
    )
    expect(errors).toEqual([])
  })

  it("counts an accepted event as delivered when the body breaks", async () => {
    onceAnswered(() => server?.closeAllConnections())
    const { errors } = await deliverTo((_request, response) => {
      response.writeHead(200, { "content-length": "100" })
      response.write("{")
    })
    expect(errors).toEqual([])
  })

  it("reads the body to its end, so the connection can be used again", async () => {
    // Far more than the sockets buffer: it is only written whole when the other side reads it.
    const body = Buffer.alloc(32 * 1024 * 1024)
    let written: Promise<unknown> | undefined
    const { errors } = await deliverTo((_request, response) => {
      written = once(response, "finish")
      response.end(body)
    })
    // The server may learn it after the adapter is done. Left unread, it never does.
    await written
    expect(errors).toEqual([])
  })
})

describe("conformance", () => {
  beforeEach(() => vi.stubGlobal("fetch", fetchMock))
  afterEach(() => vi.unstubAllGlobals())

  const createProbe = () => {
    const events: DeliveredEvent[] = []
    fetchMock.mockReset()
    fetchMock.mockImplementation(async (_url, init) => {
      const { type, payload } = JSON.parse(init?.body as string)
      if (type === "track") {
        // The two properties OpenPanel reads and does not store. Any other one counts.
        const { __timestamp, __geo, ...properties } = payload.properties
        expect(new Date(__timestamp).toISOString()).toBe(__timestamp)
        expect(__geo).toBe(false)
        events.push({
          event: payload.name,
          userId: payload.profileId ?? null,
          properties,
        })
      }
      return new Response("{}")
    })
    return { adapter: setup().adapter, delivered: () => events }
  }

  for (const check of adapterConformanceCases({
    source: "server",
    createProbe,
    envelopeKeys: { version: "event_version", sampleRate: "sample_rate" },
  })) {
    it(check.name, check.run)
  }
})

it("keeps the properties of a catalog event", async () => {
  // The types of a real catalog, end to end through the client.
  const catalog = defineCatalog({
    "order.created": event({
      emitter: "server",
      properties: { is_first: p.boolean() },
    }),
  })
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => new Response("{}"))
  vi.stubGlobal("fetch", fetchMock)
  const client = createAnalyticsClient({
    catalog,
    source: "server",
    adapter: setup().adapter,
  })
  client.track(
    "order.created",
    { is_first: true },
    { userId: "user-1", consent: { analytics: "granted" } },
  )
  client.track("order.created", { is_first: true }, { userId: "user-2" })
  await client.flush()
  vi.unstubAllGlobals()
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(bodyOf(0).payload.profileId).toBe("user-1")
})

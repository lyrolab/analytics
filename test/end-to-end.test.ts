import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, expect, it, vi } from "vitest"
import { createAnalyticsClient, defineCatalog, event, p } from "../src/index.js"
import {
  createOpenPanelServerAdapter,
  relayWebEvent,
  type RelayOutcome,
} from "../src/openpanel/server.js"
import { createOpenPanelWebAdapter } from "../src/openpanel/web.js"

const catalog = defineCatalog({
  "checkout.started": event({
    emitter: "web",
    version: 2,
    properties: { method: p.enum(["card", "transfer"]), items: p.integer() },
  }),
  "cart.opened": event({ emitter: "web", anonymous: true }),
})

const servers: Server[] = []

const listen = async (
  handle: (
    body: unknown,
    headers: Record<string, unknown>,
    path: string,
  ) => Promise<{ status: number; body?: string }>,
) => {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", async () => {
      const text = Buffer.concat(chunks).toString()
      const path = `${request.method} ${request.url}`
      const answer = await handle(JSON.parse(text), request.headers, path)
      response.writeHead(answer.status).end(answer.body)
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

afterEach(() => {
  vi.unstubAllGlobals()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    server.close()
  }
})

it("carries a web event to OpenPanel through the relay", async () => {
  const received: { path: string; headers: object; body: unknown }[] = []
  const openPanelUrl = await listen(async (body, headers, path) => {
    received.push({ path, headers, body })
    return { status: 200, body: '{"deviceId":"","sessionId":""}' }
  })

  const failures: unknown[] = []
  const openPanel = createOpenPanelServerAdapter({
    apiUrl: `${openPanelUrl}/api`,
    clientId: "client-1",
    clientSecret: "secret-1",
    headers: { "x-proxy-token": "proxy-1" },
    onError: (error) => failures.push(error),
  })

  // The project's own server: its session, not the browser, says whose request it is.
  const sessions: Record<string, string> = { "Bearer token-1": "user-1" }
  const outcomes: RelayOutcome[] = []
  const relayHeaders: Record<string, unknown>[] = []
  const appUrl = await listen(async (body, headers) => {
    relayHeaders.push(headers)
    outcomes.push(
      await relayWebEvent({
        catalog,
        adapter: openPanel,
        body,
        userId: sessions[String(headers.authorization)] ?? null,
        consent: "granted",
      }),
    )
    return { status: 204 }
  })

  vi.stubGlobal("location", { href: `${appUrl}/orders/42`, origin: appUrl })
  let token: string | null = null
  const web = createAnalyticsClient({
    catalog,
    source: "web",
    adapter: createOpenPanelWebAdapter({
      getAuthHeaders: (): Record<string, string> =>
        token === null ? {} : { authorization: `Bearer ${token}` },
    }),
    consent: { analytics: "granted" },
    onError: (error) => failures.push(error),
  })

  const startedAt = Date.now()
  web.track("cart.opened", {})
  await web.flush()

  token = "token-1"
  web.identify("user-1")
  web.track("checkout.started", { method: "card", items: 3 })
  await web.flush()

  // The session ends while the page still believes in it.
  token = null
  web.track("checkout.started", { method: "card", items: 4 })
  await web.flush()
  await openPanel.flush?.()

  expect(failures).toEqual([])
  expect(outcomes).toEqual(["forwarded", "forwarded", "account_mismatch"])
  for (const headers of relayHeaders) {
    expect(headers).not.toHaveProperty("referer")
    expect(headers).not.toHaveProperty("cookie")
    expect(JSON.stringify(headers)).not.toMatch(/openpanel|orders/)
  }

  expect(received.map(({ path }) => path)).toEqual([
    "POST /api/track",
    "POST /api/track",
  ])
  for (const { headers } of received) {
    expect(headers).toMatchObject({
      "content-type": "application/json",
      "openpanel-client-id": "client-1",
      "openpanel-client-secret": "secret-1",
      "x-proxy-token": "proxy-1",
    })
    // The credentials of the account stop at the relay.
    expect(headers).not.toHaveProperty("authorization")
  }
  expect(received.map(({ body }) => body)).toEqual([
    {
      type: "track",
      payload: {
        name: "cart.opened",
        properties: { __timestamp: expect.any(String), __geo: false },
      },
    },
    {
      type: "track",
      payload: {
        name: "checkout.started",
        profileId: "user-1",
        properties: {
          method: "card",
          items: 3,
          event_version: 2,
          __timestamp: expect.any(String),
          __geo: false,
        },
      },
    },
  ])
  for (const { body } of received) {
    const { properties } = (
      body as { payload: { properties: { __timestamp: string } } }
    ).payload
    const at = Date.parse(properties.__timestamp)
    expect(at).toBeGreaterThanOrEqual(startedAt)
    expect(at).toBeLessThanOrEqual(Date.now())
  }
})

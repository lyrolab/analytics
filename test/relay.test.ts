import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { inspect } from "node:util"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { openPanelRelay } from "../src/openpanel/index.js"

interface Received {
  url?: string
  headers: NodeJS.Dict<string | string[]>
  body: string
}

let server: Server
let received: Received[]
let answers: number[]
const error = vi.spyOn(console, "error").mockImplementation(() => {})

beforeEach(async () => {
  received = []
  answers = []
  error.mockClear()
  server = createServer(async (request, response) => {
    let body = ""
    for await (const chunk of request) body += chunk
    received.push({ url: request.url, headers: request.headers, body })
    response.writeHead(answers.shift() ?? 200, { location: "/login" }).end("{}")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
})
afterEach(() => server.close())

const relay = (
  headers?: Record<string, string>,
  client?: { clientId?: string },
) =>
  openPanelRelay({
    apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`,
    headers,
    ...client,
  })

const body = { type: "track", payload: { name: "searched" } }

it("forwards the event as the visitor's browser sent it, and no secret", async () => {
  await relay()({
    body,
    ip: "203.0.113.7",
    headers: {
      "openpanel-client-id": "client",
      "openpanel-client-secret": "secret",
      "openpanel-client-ip": "198.51.100.1",
      "user-agent": "Mozilla/5.0",
      origin: "https://shop.example",
      cookie: "session=1",
      authorization: "Bearer 1",
    },
  })

  expect(received).toHaveLength(1)
  const [{ url, headers, body: sent } = expect.fail()] = received
  expect(url).toBe("/api/track")
  expect(JSON.parse(sent)).toEqual(body)
  expect(headers).toMatchObject({
    "content-type": "application/json",
    "openpanel-client-id": "client",
    "openpanel-client-ip": "203.0.113.7",
    "user-agent": "Mozilla/5.0",
    origin: "https://shop.example",
  })
  expect(headers).not.toHaveProperty("openpanel-client-secret")
  expect(headers).not.toHaveProperty("cookie")
  expect(headers).not.toHaveProperty("authorization")
})

it("forwards a body that was not parsed", async () => {
  await relay()({ body: JSON.stringify(body), headers: {} })
  expect(received[0]?.body).toBe(JSON.stringify(body))
})

it("tries again when OpenPanel is overloaded", async () => {
  answers = [503, 429]
  await relay()({ body, headers: {} })
  expect(received).toHaveLength(3)
  expect(error).not.toHaveBeenCalled()
})

it("does not insist when OpenPanel refuses the event", async () => {
  answers = [401]
  await relay()({ body, headers: {} })
  expect(received).toHaveLength(1)
  expect(error).toHaveBeenCalledOnce()
})

it("gives up without throwing when OpenPanel stays away", async () => {
  answers = [500, 500, 500]
  await relay()({ body, headers: {} })
  expect(received).toHaveLength(3)
  expect(error).toHaveBeenCalledOnce()
})

it("adds the configured headers to every attempt, over those of the visitor", async () => {
  answers = [503]
  await relay({ "X-Service-Token": "token", "User-Agent": "relay" })({
    body,
    headers: {
      "x-service-token": "forged",
      "user-agent": "Mozilla/5.0",
      origin: "https://shop.example",
    },
  })

  expect(received).toHaveLength(2)
  for (const { headers } of received)
    expect(headers).toMatchObject({
      "x-service-token": "token",
      "user-agent": "relay",
      origin: "https://shop.example",
      "content-type": "application/json",
    })
})

it("does not follow a proxy to its login page with the configured headers", async () => {
  answers = [302]
  await relay({ "X-Service-Token": "token" })({ body, headers: {} })
  expect(received).toHaveLength(1)
  expect(error).toHaveBeenCalledOnce()
})

it("sends without a header that is not valid, and never logs its value", async () => {
  answers = [500, 500, 500]
  await relay({
    "X-Service-Token": "hidden",
    "X-Broken": "hidden\nvalue",
    "User-Agent": undefined as never,
    "X-Control": "hidden\u0001",
    "X-From-File": "token\n",
  })({ body, headers: { "user-agent": "forged" } })
  expect(received).toHaveLength(3)
  expect(received[0]?.headers["user-agent"]).not.toBe("forged")
  expect(received[0]?.headers["x-from-file"]).toBe("token")
  expect(error).toHaveBeenCalledTimes(4)
  expect(error.mock.calls[0]?.[0]).toContain('"X-Broken"')
  expect(error.mock.calls[1]?.[0]).toContain('"User-Agent"')
  expect(inspect(error.mock.calls)).not.toContain("hidden")
})

it("sends for its own client on every attempt, whatever the visitor or the headers say", async () => {
  answers = [503]
  await relay(
    { "OpenPanel-Client-Id": "configured" },
    { clientId: "own" },
  )({
    body: { ...body, clientId: "forged" },
    headers: { "openpanel-client-id": "forged" },
  })
  expect(received).toHaveLength(2)
  for (const { headers } of received)
    expect(headers["openpanel-client-id"]).toBe("own")
})

// OpenPanel reads the client from the body when the header is missing.
it.each([undefined, "", " ", "hidden\nvalue"])(
  "sends nothing when its client id is %j",
  async (clientId) => {
    await relay(
      {},
      { clientId },
    )({
      body: { ...body, clientId: "forged" },
      headers: { "openpanel-client-id": "forged" },
    })
    expect(received).toEqual([])
    expect(error.mock.calls.at(-1)?.[0]).toContain("client id")
    expect(inspect(error.mock.calls)).not.toContain("hidden")
  },
)

it("still follows OpenPanel to another address without headers of its own", async () => {
  answers = [307]
  await relay(undefined, { clientId: "own" })({ body, headers: {} })
  expect(received.map(({ url }) => url)).toEqual(["/api/track", "/login"])
  expect(error).not.toHaveBeenCalled()
})

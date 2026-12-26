import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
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
    response.writeHead(answers.shift() ?? 200).end("{}")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
})
afterEach(() => server.close())

const relay = () =>
  openPanelRelay({
    apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`,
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

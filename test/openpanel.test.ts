import { inspect } from "node:util"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { OpenPanel } from "@openpanel/sdk"
import type { Message } from "../src/index.js"
import { openPanel, type OpenPanelOptions } from "../src/openpanel/index.js"
import { withoutSecrets } from "../src/openpanel/page-address.js"

const requests: {
  url: string
  headers: Headers
  body: unknown
  method?: string
  keepalive?: boolean
  redirect?: RequestRedirect
}[] = []
let answers: number[]
let answer: string | null

beforeEach(() => {
  requests.length = 0
  answers = []
  answer = "{}"
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push({
      url,
      headers: new Headers(init.headers),
      body: JSON.parse(String(init.body)),
      method: init.method,
      keepalive: init.keepalive,
      redirect: init.redirect,
    })
    return new Response(answer, { status: answers.shift() ?? 200 })
  })
})
afterEach(() => vi.unstubAllGlobals())

const context = () => ({
  timestamp: new Date(),
  userId: null,
  groupIds: [],
  page: null,
})

const send = async (message: Message, options?: Partial<OpenPanelOptions>) => {
  await openPanel({ clientId: "client", ...options }).send(message)
  return requests.map(({ body }) => body)
}

const event = { name: "searched", properties: { query: "lamp", results: 3 } }

it("sends an event with its person, groups and page", async () => {
  const [body] = await send(
    {
      ...context(),
      type: "track",
      event,
      userId: "u1",
      groupIds: ["g1"],
      page: {
        route: "/products/$id",
        url: "https://shop.example/products/1?utm_source=news&code=abc#top",
        title: "Lamp",
        referrer: "https://search.example/?token=abc",
      },
    },
    { deviceId: () => "device-1" },
  )

  expect(body).toEqual({
    type: "track",
    payload: {
      name: "searched",
      profileId: "u1",
      groups: ["g1"],
      properties: {
        query: "lamp",
        results: 3,
        __path: "https://shop.example/products/1?utm_source=news",
        __title: "Lamp",
        __referrer: "https://search.example/",
        __deviceId: "device-1",
      },
    },
  })
})

it("sends a page as a screen view that carries its route", async () => {
  const page = { route: "/orders/[id]" }
  const [body] = await send({
    ...context(),
    type: "page",
    page,
    properties: { theme: "dark" },
  })

  expect(body).toEqual({
    type: "track",
    payload: {
      name: "screen_view",
      properties: {
        theme: "dark",
        route: "/orders/[id]",
        __path: "/orders/[id]",
      },
    },
  })
})

it("tells when an event happened only if it waited", async () => {
  const timestamp = new Date(Date.now() - 60_000)
  const [body] = await send({ ...context(), type: "track", event, timestamp })

  expect(body).toMatchObject({
    payload: { properties: { __timestamp: timestamp.toISOString() } },
  })
})

it("reports revenue as OpenPanel expects it, next to the event", async () => {
  const bodies = await send({
    ...context(),
    type: "track",
    event,
    userId: "u1",
    revenue: 4990,
  })

  expect(bodies).toMatchObject([
    { payload: { name: "searched", profileId: "u1" } },
    {
      payload: {
        name: "revenue",
        profileId: "u1",
        properties: { query: "lamp", __revenue: 4990 },
      },
    },
  ])
})

it.each([49.9, 0, -100, Number.NaN])(
  "keeps the event but not a revenue of %s",
  async (revenue) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const bodies = await send({ ...context(), type: "track", event, revenue })

    expect(bodies).toMatchObject([{ payload: { name: "searched" } }])
    expect(error).toHaveBeenCalledOnce()
    error.mockRestore()
  },
)

it("stores a user and says which groups they belong to", async () => {
  const bodies = await send({
    ...context(),
    type: "identify",
    user: {
      id: "u1",
      email: "ada@shop.example",
      firstName: "Ada",
      avatar: "https://shop.example/ada.png",
      properties: { plan: "pro" },
    },
    groupIds: ["g1", "g2"],
  })

  expect(bodies).toEqual([
    {
      type: "identify",
      payload: {
        profileId: "u1",
        email: "ada@shop.example",
        firstName: "Ada",
        avatar: "https://shop.example/ada.png",
        properties: { plan: "pro" },
      },
    },
    {
      type: "assign_group",
      payload: { profileId: "u1", groupIds: ["g1", "g2"] },
    },
  ])
})

it("leaves out an email or an avatar that would make OpenPanel refuse the profile", async () => {
  const bodies = await send({
    ...context(),
    type: "identify",
    user: {
      id: "u1",
      email: "ada@localhost",
      avatar: "ada.png",
      lastName: "L",
    },
  })

  expect(bodies).toEqual([
    { type: "identify", payload: { profileId: "u1", lastName: "L" } },
  ])
})

it("sends no profile for a user known by id only", async () => {
  expect(
    await send({ ...context(), type: "identify", user: { id: "u1" } }),
  ).toEqual([])
})

it("stores a group", async () => {
  const group = {
    id: "g1",
    type: "organization",
    name: "Acme",
    properties: { seats: 4 },
  }
  expect(await send({ ...context(), type: "group", group })).toEqual([
    { type: "group", payload: group },
  ])
})

it("uses the address, the credentials and the user agent of the app", async () => {
  await send(
    { ...context(), type: "track", event },
    {
      apiUrl: "https://api.shop.example/insights",
      clientSecret: "secret",
      userAgent: async () => "Mozilla/5.0 (iPhone)",
    },
  )

  const [{ url, headers } = expect.fail()] = requests
  expect(url).toBe("https://api.shop.example/insights/track")
  expect(headers.get("openpanel-client-id")).toBe("client")
  expect(headers.get("openpanel-client-secret")).toBe("secret")
  expect(headers.get("user-agent")).toBe("Mozilla/5.0 (iPhone)")
})

it("adds the configured headers to every attempt, whatever their case", async () => {
  answers = [503]
  await send(
    { ...context(), type: "track", event },
    {
      userAgent: async () => "Mozilla/5.0",
      headers: {
        "X-Service-Token": "token",
        "USER-AGENT": "server",
        "content-type": "application/json",
      },
    },
  )

  expect(requests).toHaveLength(2)
  for (const { headers, redirect } of requests) {
    expect(headers.get("x-service-token")).toBe("token")
    expect(headers.get("user-agent")).toBe("server")
    expect(headers.get("content-type")).toBe("application/json")
    expect(headers.get("openpanel-client-id")).toBe("client")
    // The login page of a proxy would receive them.
    expect(redirect).toBe("manual")
  }
})

it("sends without a header that is not valid, and never logs its value", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  await send(
    { ...context(), type: "track", event },
    { headers: { "X-Broken": "hidden\nvalue", "X-Service-Token": "token" } },
  )

  expect(requests).toHaveLength(1)
  expect(requests[0]?.headers.get("x-service-token")).toBe("token")
  expect(error).toHaveBeenCalledOnce()
  expect(inspect(error.mock.calls)).toContain("X-Broken")
  expect(inspect(error.mock.calls)).not.toContain("hidden")
  error.mockRestore()
})

it("sends exactly what OpenPanel's own SDK does", async () => {
  const options = {
    clientId: "client",
    clientSecret: "secret",
    apiUrl: "https://api.shop.example/insights",
  }
  const payload = {
    type: "track" as const,
    payload: { name: "searched", properties: event.properties },
  }
  await new OpenPanel(options).send(payload)
  await send({ ...context(), type: "track", event }, options)
  await new OpenPanel({ clientId: "client" }).send(payload)
  await send({ ...context(), type: "track", event })

  const [theirs, ours, theirsByDefault, oursByDefault] = requests.map(
    ({ headers, redirect: _, ...request }) => ({
      ...request,
      headers: [...headers],
    }),
  )
  expect(ours).toEqual(theirs)
  expect(oursByDefault).toEqual(theirsByDefault)
})

it("says once that OpenPanel refuses the client, with what to check and no secret", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  answers = [401, 401, 200, 401]
  const provider = openPanel({
    clientId: "hidden-client",
    clientSecret: "hidden-secret",
    headers: { "X-Service-Token": "hidden-token" },
  })
  for (let sent = 0; sent < 4; sent += 1)
    await provider.send({ ...context(), type: "track", event })

  expect(requests).toHaveLength(4)
  expect(error).toHaveBeenCalledOnce()
  expect(error.mock.calls[0]?.[0]).toMatch(/401.*client id.*secret.*domain/)
  expect(inspect(error.mock.calls)).not.toContain("hidden")
  error.mockRestore()
})

it.each([200, 201, 202, 204])(
  "takes an empty answer %i for a success",
  async (status) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    answers = [status]
    answer = null
    await send({ ...context(), type: "track", event })
    expect(requests).toHaveLength(1)
    expect(error).not.toHaveBeenCalled()
    error.mockRestore()
  },
)

it("does not take a page answered in place of OpenPanel for a success", async () => {
  vi.useFakeTimers()
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  answer = "<html>Sign in</html>"
  const sent = send({ ...context(), type: "track", event })
  await vi.runAllTimersAsync()
  await sent
  expect(error).toHaveBeenCalledOnce()
  error.mockRestore()
  vi.useRealTimers()
})

it("gives up without throwing when OpenPanel stays away", async () => {
  vi.useFakeTimers()
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  answers = [500, 500, 500, 500]
  const start = Date.now()
  const sent = send({ ...context(), type: "track", event })
  await vi.runAllTimersAsync()
  await sent
  expect(requests).toHaveLength(4)
  expect(Date.now() - start).toBe(500 + 1000 + 2000)
  expect(error).toHaveBeenCalledOnce()
  error.mockRestore()
  vi.useRealTimers()
})

it("still sends when the user agent cannot be read", async () => {
  await send(
    { ...context(), type: "track", event },
    { userAgent: () => Promise.reject(new Error("no web view")) },
  )

  expect(requests).toHaveLength(1)
})

it.each([
  ["https://a.example/", "https://a.example/"],
  [
    "https://a.example/p?tab=1&utm_source=x",
    "https://a.example/p?tab=1&utm_source=x",
  ],
  ["https://a.example/cb?code=1&state=2", "https://a.example/cb"],
  [
    "https://a.example/?postcode=75001&status=ok",
    "https://a.example/?postcode=75001&status=ok",
  ],
  ["/reset?resetToken=1&lang=fr", "/reset?lang=fr"],
  ["/join?invite_code=1&page=2", "/join?page=2"],
  ["/x?access_token=1&id-token=2&sessionId=3&a=1", "/x?a=1"],
  ["/x?to=ada%40shop.example&a=b", "/x?a=b"],
  ["/x?v=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc", "/x"],
  [
    "/x?ref=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc",
    "/x?ref=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc",
  ],
  ["https://ada:pw@a.example/x#access_token=1", "https://a.example/x"],
  ["/x?bad=%E0%A4%A&a=1", "/x?bad=%E0%A4%A&a=1"],
])("stores %s as %s", (address, stored) => {
  expect(withoutSecrets(address)).toBe(stored)
})

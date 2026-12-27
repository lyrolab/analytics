// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import {
  type ReactNode,
  StrictMode,
  Suspense,
  useEffect,
  useState,
} from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  type BeforeSend,
  createTestProvider,
  defineEvent,
  type Message,
  type TestProvider,
} from "../src/index.js"
import { openPanel } from "../src/openpanel/index.js"
import {
  AnalyticsProvider,
  type AnalyticsProviderProps,
  Identify,
  type IdentifyProps,
  usePageView,
  useTrack,
  useTrackView,
} from "../src/react/index.js"

const added = defineEvent<{ id: string }>("added")
const viewed = defineEvent<{ id: string }>("viewed")
const guideOpened = defineEvent("guide_opened")

let analytics: TestProvider

beforeEach(() => {
  analytics = createTestProvider()
  history.replaceState(null, "", "/")
  document.title = ""
})
afterEach(cleanup)

/** Lets the title of the page settle and the messages leave one after the other. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 5)))

function App(props: Partial<AnalyticsProviderProps>) {
  return (
    <StrictMode>
      <AnalyticsProvider provider={analytics} consent="granted" {...props} />
    </StrictMode>
  )
}

function Page({ route, url }: { route: string; url?: string }) {
  usePageView({ route, url })
  return null
}

function View({ id }: { id: string | null }) {
  useTrackView(id === null ? null : viewed({ id }))
  return null
}

function AddButton({ id = "p1" }: { id?: string }) {
  const track = useTrack()
  return <button onClick={() => track(added({ id }))}>Add</button>
}

const summary = (messages: Message[] = analytics.messages) =>
  messages.map((message) => {
    const who = message.userId ?? "anonymous"
    if (message.type === "track") {
      const { id } = message.event.properties as { id?: string }
      return `${message.event.name}${id ? ` ${id}` : ""} by ${who}`
    }
    if (message.type === "page") return `page ${message.page.route} by ${who}`
    if (message.type === "group") return `group ${message.group.id}`
    return `identify ${who} in [${message.groupIds.join()}]`
  })

it("reports what the person does, sees and visits, once each in Strict Mode", async () => {
  render(
    <App>
      <Identify user={{ id: "u1" }} />
      <Page route="/products/$id" url="/products/p1" />
      <View id="p1" />
      <AddButton />
    </App>,
  )
  await userEvent.click(screen.getByRole("button"))
  await settle()

  expect(summary()).toEqual([
    "identify u1 in []",
    "page /products/$id by u1",
    "viewed p1 by u1",
    "added p1 by u1",
  ])
  expect(analytics.messages.at(-1)).toMatchObject({
    page: { route: "/products/$id", url: "http://localhost:3000/products/p1" },
  })
})

it("does nothing without a provider component, or with none to send to", async () => {
  const beforeSend = vi.fn()
  render(<AddButton />)
  await userEvent.click(screen.getByRole("button"))
  cleanup()
  render(
    <App provider={null} beforeSend={beforeSend}>
      <Page route="/" />
      <AddButton />
    </App>,
  )
  await userEvent.click(screen.getByRole("button"))
  await settle()

  expect(beforeSend).not.toHaveBeenCalled()
})

it("keeps the first provider and the same track function between renders", async () => {
  const functions = new Set<unknown>()
  const second = createTestProvider()
  function Probe() {
    functions.add(useTrack())
    return <AddButton />
  }
  const { rerender } = render(
    <App>
      <Probe />
    </App>,
  )
  rerender(
    <App provider={second}>
      <Probe />
    </App>,
  )
  await userEvent.click(screen.getByRole("button"))
  await settle()

  // Strict Mode may render with a first state that it throws away.
  expect(functions.size).toBeLessThanOrEqual(2)
  expect(summary()).toEqual(["added p1 by anonymous"])
  expect(second.messages).toEqual([])
})

it("starts with the current page when a provider replaces null", async () => {
  document.title = "Home"
  const { rerender } = render(
    <App provider={null}>
      <Page route="/" />
    </App>,
  )
  rerender(
    <App>
      <Page route="/" />
      <View id="p1" />
    </App>,
  )
  await settle()
  expect(summary()).toEqual(["page / by anonymous", "viewed p1 by anonymous"])
  expect(analytics.messages[0]?.page?.title).toBe("Home")
})

it("applies the beforeSend of the last render", async () => {
  const { rerender } = render(
    <App beforeSend={() => null}>
      <AddButton />
    </App>,
  )
  await userEvent.click(screen.getByRole("button"))
  rerender(
    <App beforeSend={(message) => ({ ...message, userId: "changed" })}>
      <AddButton />
    </App>,
  )
  await userEvent.click(screen.getByRole("button"))
  await settle()
  expect(summary()).toEqual(["added p1 by changed"])
})

it("sends OpenPanel the route alone when beforeSend asks for it", async () => {
  const beforeSend: BeforeSend = (message) =>
    message.page ? { ...message, page: { route: message.page.route } } : message
  const sent: string[] = []
  vi.stubGlobal("fetch", async (_url: string, { body }: RequestInit) => {
    sent.push(String(body))
    return new Response("{}")
  })
  vi.spyOn(document, "referrer", "get").mockReturnValue(
    "https://search.example/",
  )
  document.title = "Ada"
  const visit = async (props: Partial<AnalyticsProviderProps>) => {
    sent.length = 0
    const { unmount } = render(
      <App provider={openPanel({ clientId: "client" })} {...props}>
        <Page route="/customers/$id" url="/customers/42?q=lamp" />
        <View id="p1" />
      </App>,
    )
    await settle()
    unmount()
    return sent.map((body) => JSON.parse(body).payload.properties)
  }

  const page = {
    __path: "http://localhost:3000/customers/42?q=lamp",
    __title: "Ada",
    __referrer: "https://search.example/",
  }
  expect(await visit({})).toEqual([
    { route: "/customers/$id", ...page },
    { id: "p1", ...page },
  ])
  expect(await visit({ beforeSend })).toEqual([
    { route: "/customers/$id", __path: "/customers/$id" },
    { id: "p1", __path: "/customers/$id" },
  ])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("counts a dialog every time it opens", async () => {
  function Dialog({ open }: { open: boolean }) {
    useTrackView(open ? guideOpened() : null)
    return null
  }
  const { rerender } = render(
    <App>
      <Dialog open={false} />
    </App>,
  )
  for (const open of [true, true, false, true])
    rerender(
      <App>
        <Dialog open={open} />
      </App>,
    )
  await settle()
  expect(analytics.events).toEqual([guideOpened(), guideOpened()])
})

it("counts what a component shows once per page, whatever changes in between", async () => {
  const shop = (id: string, shown: string | null) => (
    <App>
      <Page route="/products/$id" url={`/products/${id}`} />
      <View id={shown} />
    </App>
  )
  const { rerender } = render(shop("p1", "p1"))
  // The same page: a price refreshed in the background is not a new view.
  rerender(shop("p1", "p1 refreshed"))
  rerender(shop("p2", "p2"))
  await settle()
  expect(analytics.events).toEqual([viewed({ id: "p1" }), viewed({ id: "p2" })])
})

it("counts a view that a Suspense hides and shows again once", async () => {
  let resolve = () => {}
  let loading: Promise<void> | null = null
  function Lazy() {
    if (loading) throw loading
    return <p>content</p>
  }
  const tree = () => (
    <App>
      <Suspense fallback={<p>loading</p>}>
        <Identify user={{ id: "u1" }} />
        <View id="p1" />
        <Lazy />
      </Suspense>
      <AddButton />
    </App>
  )
  const { rerender } = render(tree())
  loading = new Promise((done) => {
    resolve = () => {
      loading = null
      done()
    }
  })
  rerender(tree())
  expect(screen.getByText("loading")).toBeTruthy()
  // The person is still signed in while a part of the page loads.
  await userEvent.click(screen.getByRole("button"))
  await act(async () => resolve())
  await settle()
  expect(summary()).toEqual([
    "identify u1 in []",
    "viewed p1 by u1",
    "added p1 by u1",
  ])
})

it("reports a page when its route or its path changes, not its search or hash", async () => {
  const tree = (route: string, url: string) => (
    <App>
      <Page route={route} url={url} />
    </App>
  )
  const { rerender } = render(tree("/orders", "/orders"))
  await settle()
  for (const [route, url] of [
    ["/orders", "/orders?tab=paid"],
    ["/orders", "/orders/"],
    ["/orders", "/orders#top"],
    ["/orders/$id", "/orders/1"],
    ["/orders/$id", "/orders/2"],
    ["/orders", "/orders"],
  ] as const) {
    rerender(tree(route, url))
    await settle()
  }
  expect(
    analytics.messages.map((message) => message.page?.url?.slice(21)),
  ).toEqual(["/orders", "/orders/1", "/orders/2", "/orders"])
})

it("does not report a page that another one replaces at once", async () => {
  const tree = (route: string) => (
    <App>
      <Page route={route} url={route} />
      <View id={route} />
    </App>
  )
  const { rerender } = render(tree("/"))
  rerender(tree("/login"))
  await settle()
  expect(summary().filter((line) => line.startsWith("page"))).toEqual([
    "page /login by anonymous",
  ])
})

it("takes the address of the browser, campaign included, when it is on that page", async () => {
  history.replaceState(null, "", "/sale?utm_source=news")
  render(
    <App>
      <Page route="/sale" url="/sale" />
    </App>,
  )
  await settle()
  expect(analytics.messages[0]?.page?.url).toBe(
    "http://localhost:3000/sale?utm_source=news",
  )
})

it("follows the address of the browser when no url is given", async () => {
  const { rerender } = render(
    <App>
      <Page route="/orders/:id" />
    </App>,
  )
  await settle()
  history.pushState(null, "", "/orders/2")
  rerender(
    <App>
      <Page route="/orders/:id" />
    </App>,
  )
  await settle()
  expect(analytics.messages).toHaveLength(2)
})

it("gives each page its own title, even when an effect sets it", async () => {
  function Titled({ title }: { title: string }) {
    useEffect(() => {
      document.title = title
    }, [title])
    return <Page route={`/${title}`} url={`/${title}`} />
  }
  const { rerender } = render(
    <App>
      <Titled title="a" />
    </App>,
  )
  await settle()
  rerender(
    <App>
      <Titled title="b" />
    </App>,
  )
  await settle()
  expect(analytics.messages.map(({ page }) => page?.title)).toEqual(["a", "b"])
})

it("holds events while the user loads, then reports them under the user", async () => {
  const tree = (props: IdentifyProps) => (
    <App>
      <Identify {...props} />
      <Page route="/" />
      <View id="p1" />
    </App>
  )
  const { rerender } = render(tree({ pending: true }))
  await settle()
  expect(analytics.messages).toEqual([])

  rerender(tree({ user: { id: "u1" }, groups: [{ id: "g1" }] }))
  await settle()
  expect(summary()).toEqual([
    "identify u1 in [g1]",
    "page / by u1",
    "viewed p1 by u1",
  ])
  expect(analytics.messages.at(-1)?.groupIds).toEqual(["g1"])
})

it("knows the user when they and their consent arrive together", async () => {
  const tree = (consent: "pending" | "granted", identity: IdentifyProps) => (
    <App consent={consent}>
      <Identify {...identity} />
      <Page route="/" />
      <View id="p1" />
    </App>
  )
  const { rerender } = render(tree("pending", { pending: true }))
  await settle()
  rerender(tree("granted", { user: { id: "u1" } }))
  await settle()
  expect(summary()).toEqual([
    "identify u1 in []",
    "page / by u1",
    "viewed p1 by u1",
  ])
})

it("never gives what one person did to the next one, however long it waits", async () => {
  const tree = (
    consent: "pending" | "granted",
    identity: IdentifyProps,
    id: string,
  ) => (
    <App consent={consent}>
      <Identify {...identity} />
      <AddButton id={id} />
    </App>
  )
  const { rerender } = render(tree("pending", { pending: true }, "loading"))
  const button = screen.getByRole("button")
  const steps: [IdentifyProps, string][] = [
    [{ user: null }, "anonymous"],
    [{ user: { id: "u1" } }, "first"],
    [{ user: { id: "u1" }, pending: true }, "refreshing"],
    [{ user: { id: "u2" } }, "second"],
    [{ user: { id: "u2" }, pending: true }, "expiring"],
    [{ user: null }, "signed-out"],
  ]
  await userEvent.click(button)
  for (const [identity, id] of steps) {
    rerender(tree("pending", identity, id))
    await userEvent.click(button)
  }
  rerender(tree("granted", { user: null }, "granted"))
  await settle()
  expect(summary()).toEqual([
    "added loading by anonymous",
    "added anonymous by anonymous",
    "identify u1 in []",
    "added first by u1",
    "added refreshing by u1",
    "identify u2 in []",
    "added second by u2",
    "added expiring by u2",
    "added signed-out by anonymous",
  ])
})

it.each<[string, IdentifyProps | null, string[]]>([
  ["the wait ends without anyone", null, ["added p1 by anonymous"]],
  ["nobody is there", { user: null }, ["added p1 by anonymous"]],
  [
    "it is someone else",
    { user: { id: "u2" } },
    ["identify u2 in []", "added p1 by u2"],
  ],
  [
    "it is them",
    { user: { id: "cached" }, groups: [{ id: "g1" }] },
    ["identify cached in [g1]", "added p1 by cached"],
  ],
])(
  "gives nothing to a user who is still to be confirmed: %s",
  async (_case, outcome, expected) => {
    const cached = { user: { id: "cached" }, groups: [{ id: "g1" }] }
    const tree = (identity: IdentifyProps | null) => (
      <App>
        {identity && <Identify {...identity} />}
        <AddButton />
      </App>
    )
    const { rerender } = render(tree({ ...cached, pending: true }))
    await userEvent.click(screen.getByRole("button"))
    await settle()
    expect(analytics.messages).toEqual([])

    rerender(tree(outcome))
    await settle()
    expect(summary()).toEqual(expected)
    expect(analytics.messages.at(-1)?.groupIds).toEqual(
      expected.at(-1)?.endsWith("cached") ? ["g1"] : [],
    )
  },
)

it("names nobody who is still to be confirmed when the person leaves", async () => {
  render(
    <App>
      <Identify user={{ id: "cached" }} groups={[{ id: "g1" }]} pending />
      <AddButton />
    </App>,
  )
  await userEvent.click(screen.getByRole("button"))
  dispatchEvent(new Event("pagehide"))
  await settle()
  expect(summary()).toEqual(["added p1 by anonymous"])
  expect(analytics.messages[0]?.groupIds).toEqual([])
})

it.each<[string, IdentifyProps | null]>([
  ["leaves", null],
  ["signs out", { user: null }],
  ["is replaced", { user: { id: "u2" } }],
])(
  "gives an event to the user confirmed before their groups, even if the person then %s",
  async (_case, next) => {
    const tree = (user: IdentifyProps, groups: IdentifyProps) => (
      <App>
        <Identify {...user} />
        <Identify {...groups} />
        <AddButton />
      </App>
    )
    const u1 = { user: { id: "u1" } }
    const { rerender } = render(
      tree({ ...u1, pending: true }, { pending: true }),
    )
    await userEvent.click(screen.getByRole("button"))
    rerender(tree(u1, { pending: true }))
    await settle()
    if (next) {
      rerender(tree(next, { pending: true }))
      await settle()
      rerender(tree(next, {}))
    } else dispatchEvent(new Event("pagehide"))
    await settle()
    expect(summary()).toContain("added p1 by u1")
  },
)

it("forgets a user who signed out, even if a cached session names them again", async () => {
  const tree = (identity: IdentifyProps) => (
    <App>
      <Identify {...identity} />
      <AddButton />
    </App>
  )
  const { rerender } = render(tree({ user: { id: "u1" } }))
  await settle()
  rerender(tree({ user: null }))
  await settle()
  rerender(tree({ user: { id: "u1" }, pending: true }))
  await userEvent.click(screen.getByRole("button"))
  rerender(tree({ user: null }))
  await settle()
  expect(summary()).toEqual(["identify u1 in []", "added p1 by anonymous"])
})

it("keeps the user it knew while their session is checked again", async () => {
  const u1 = { user: { id: "u1" }, groups: [{ id: "g1" }] }
  const tree = (key: string, identity: IdentifyProps) => (
    <App>
      <Identify key={key} {...identity} />
      <AddButton />
    </App>
  )
  const { rerender } = render(tree("layout", u1))
  await settle()
  rerender(tree("other layout", { ...u1, pending: true }))
  await userEvent.click(screen.getByRole("button"))
  rerender(tree("other layout", { user: null }))
  await settle()
  expect(summary()).toEqual(["identify u1 in [g1]", "added p1 by u1"])
  expect(analytics.messages.at(-1)?.groupIds).toEqual(["g1"])
})

it("keeps what was done before signing in anonymous, and follows sign-in and sign-out", async () => {
  const tree = (user: IdentifyProps["user"]) => (
    <App>
      <Identify user={user} />
      <AddButton />
    </App>
  )
  const { rerender } = render(tree(null))
  const button = screen.getByRole("button")
  await userEvent.click(button)
  rerender(tree({ id: "u1" }))
  await userEvent.click(button)
  rerender(tree(null))
  await userEvent.click(button)
  rerender(tree({ id: "u2" }))
  await userEvent.click(button)
  await settle()
  expect(summary()).toEqual([
    "added p1 by anonymous",
    "identify u1 in []",
    "added p1 by u1",
    "added p1 by anonymous",
    "identify u2 in []",
    "added p1 by u2",
  ])
})

it("knows the user from the first render of the layout that signs them in", async () => {
  function Shell() {
    const [signedIn, setSignedIn] = useState(false)
    if (!signedIn) return <button onClick={() => setSignedIn(true)}>In</button>
    return (
      <>
        <View id="p1" />
        <Identify user={{ id: "u1" }} />
      </>
    )
  }
  render(
    <App>
      <Shell />
    </App>,
  )
  await userEvent.click(screen.getByRole("button"))
  await settle()
  expect(summary()).toEqual(["identify u1 in []", "viewed p1 by u1"])
})

it("adds up the groups of several Identify and follows a change of organisation", async () => {
  const acme = { id: "acme", type: "organization", name: "Acme" }
  const tree = (organization: ReactNode) => (
    <App>
      <Identify user={{ id: "u1" }} groups={[{ id: "beta" }]} />
      {organization}
      <AddButton />
    </App>
  )
  const { rerender } = render(tree(<Identify groups={[acme]} />))
  const button = screen.getByRole("button")
  await userEvent.click(button)
  rerender(tree(<Identify groups={[{ id: "globex" }]} />))
  await userEvent.click(button)
  rerender(tree(null))
  await userEvent.click(button)
  await settle()
  expect(summary()).toEqual([
    "group acme",
    "identify u1 in [beta,acme]",
    "added p1 by u1",
    "identify u1 in [beta,globex]",
    "added p1 by u1",
    "identify u1 in [beta]",
    "added p1 by u1",
  ])
  expect(
    analytics.messages
      .filter(({ type }) => type === "track")
      .map(({ groupIds }) => groupIds),
  ).toEqual([["beta", "acme"], ["beta", "globex"], ["beta"]])
})

it("stores a profile again only when it changes", async () => {
  const tree = (plan: string) => (
    <App>
      <Identify user={{ id: "u1", properties: { plan } }} />
    </App>
  )
  const { rerender } = render(tree("free"))
  await settle()
  for (const plan of ["free", "pro", "pro"]) {
    rerender(tree(plan))
    await settle()
  }
  expect(analytics.messages).toMatchObject([
    { user: { properties: { plan: "free" } } },
    { user: { properties: { plan: "pro" } } },
  ])
})

it("keeps events until the person consents, in the order they happened", async () => {
  const tree = (consent: "pending" | "granted") => (
    <App consent={consent}>
      <Identify user={{ id: "u1" }} />
      <Page route="/" />
      <AddButton />
    </App>
  )
  const { rerender } = render(tree("pending"))
  await userEvent.click(screen.getByRole("button"))
  await settle()
  expect(analytics.messages).toEqual([])

  const before = Date.now()
  rerender(tree("granted"))
  await settle()
  expect(summary()).toEqual([
    "identify u1 in []",
    "page / by u1",
    "added p1 by u1",
  ])
  expect(analytics.messages.at(-1)?.timestamp.getTime()).toBeLessThan(
    before + 1,
  )
})

it("discards what waited when the person refuses, and starts afresh if they change their mind", async () => {
  const tree = (consent: "pending" | "denied" | "granted") => (
    <App consent={consent}>
      <Identify user={{ id: "u1" }} />
      <Page route="/" />
      <AddButton />
    </App>
  )
  const { rerender } = render(tree("pending"))
  const button = screen.getByRole("button")
  await userEvent.click(button)
  rerender(tree("denied"))
  await userEvent.click(button)
  await settle()
  expect(analytics.messages).toEqual([])

  rerender(tree("granted"))
  await userEvent.click(button)
  await settle()
  expect(summary()).toEqual([
    "identify u1 in []",
    "page / by u1",
    "added p1 by u1",
  ])
})

it("drops a message that beforeSend still holds when the person refuses", async () => {
  let release = () => {}
  const beforeSend = async (message: Message) => {
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return message
  }
  const tree = (consent: "granted" | "denied") => (
    <App consent={consent} beforeSend={beforeSend}>
      <View id="p1" />
    </App>
  )
  const { rerender } = render(tree("granted"))
  rerender(tree("denied"))
  release()
  await settle()
  expect(analytics.messages).toEqual([])
})

it("sends what is left when the person leaves, but never without consent", async () => {
  render(
    <App>
      <Identify pending />
      <Page route="/" />
    </App>,
  )
  dispatchEvent(new Event("pagehide"))
  expect(summary()).toEqual(["page / by anonymous"])
  cleanup()

  analytics = createTestProvider()
  render(
    <App consent="pending">
      <View id="p1" />
    </App>,
  )
  dispatchEvent(new Event("pagehide"))
  await settle()
  expect(analytics.messages).toEqual([])
})

it("does not let a slow message hold up the others for long, or when the page is hidden", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const sent: Message[] = []
  const provider = {
    send(message: Message) {
      sent.push(message)
      return new Promise<void>(() => {})
    },
  }
  function Views() {
    useTrackView(viewed({ id: "1" }))
    useTrackView(viewed({ id: "2" }))
    useTrackView(viewed({ id: "3" }))
    useTrackView(viewed({ id: "4" }))
    return null
  }
  render(
    <App provider={provider}>
      <Views />
    </App>,
  )
  expect(sent).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(sent).toHaveLength(2)
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
  document.dispatchEvent(new Event("visibilitychange"))
  expect(sent).toHaveLength(4)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

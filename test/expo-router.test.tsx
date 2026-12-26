import { JSDOM } from "jsdom"
import { act, StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { afterAll, expect, it, vi } from "vitest"
import { createTestProvider, defineEvent } from "../src/index.js"
import { PageViews } from "../src/expo-router/index.js"
import { AnalyticsProvider, useTrackView } from "../src/react/index.js"

const screen = vi.hoisted(() => {
  // As in React Native: a `window`, but no `document`.
  vi.stubGlobal("window", globalThis)
  // React DOM, which stands in for React Native here, looks for it.
  vi.stubGlobal("HTMLIFrameElement", class {})
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  return { segments: ["(tabs)", "(home)"], pathname: "/" }
})
vi.mock("expo-router", () => ({
  useSegments: () => screen.segments,
  usePathname: () => screen.pathname,
}))
afterAll(() => vi.unstubAllGlobals())

const viewed = defineEvent<{ id: string }>("viewed")

function Order({ id }: { id: string }) {
  useTrackView(viewed({ id }))
  return null
}

it("reports each screen with its route, its groups left out", async () => {
  const provider = createTestProvider()
  const { document } = new JSDOM("<main></main>").window
  const root = createRoot(document.querySelector("main")!)
  const show = (id: string) =>
    act(async () =>
      root.render(
        <StrictMode>
          <AnalyticsProvider provider={provider} consent="granted">
            <PageViews />
            <Order id={id} />
          </AnalyticsProvider>
        </StrictMode>,
      ),
    )

  await show("1")
  screen.segments = ["(tabs)", "orders", "[id]"]
  for (const id of ["1", "2"]) {
    screen.pathname = `/orders/${id}`
    // What a screen shows is not viewed again when another one opens above it.
    await show(id)
  }
  screen.segments = ["(tabs)", "+not-found"]
  screen.pathname = "/typo"
  await show("2")
  await act(async () => root.unmount())
  await new Promise((resolve) => setTimeout(resolve, 5))

  expect(
    provider.messages.map(({ type, page }) =>
      [type, page?.route, page?.url].join(" "),
    ),
  ).toEqual([
    "page / /",
    "track / /",
    "page /orders/[id] /orders/1",
    "page /orders/[id] /orders/2",
    "page * /typo",
  ])
})

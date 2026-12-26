// @vitest-environment jsdom
import { act } from "@testing-library/react"
import { hydrateRoot, type Root } from "react-dom/client"
import { renderToString } from "react-dom/server"
import { expect, it, vi } from "vitest"
import { createTestProvider, defineEvent } from "../src/index.js"
import {
  AnalyticsProvider,
  Identify,
  trackClick,
  usePageView,
  useTrackView,
  useTrackVisible,
} from "../src/react/index.js"

const viewed = defineEvent("viewed")
const added = defineEvent<{ id: string }>("added")

function Page() {
  usePageView({ route: "/" })
  useTrackView(viewed())
  const ref = useTrackVisible(null)
  return (
    <button ref={ref} {...trackClick(added({ id: `"p1"` }))}>
      Add
    </button>
  )
}

it("sends nothing from the server and everything once hydrated", async () => {
  const analytics = createTestProvider()
  const app = (
    <AnalyticsProvider provider={analytics} consent="granted">
      <Identify user={{ id: "u1" }} />
      <Page />
    </AnalyticsProvider>
  )
  const container = document.body.appendChild(document.createElement("div"))
  container.innerHTML = renderToString(app)
  expect(container.textContent).toBe("Add")
  expect(analytics.messages).toEqual([])

  const error = vi.spyOn(console, "error")
  let root: Root | undefined
  await act(async () => {
    root = hydrateRoot(container, app)
  })
  container.querySelector("button")?.click()
  await new Promise((resolve) => setTimeout(resolve, 5))

  expect(analytics.messages.map(({ type }) => type)).toEqual([
    "identify",
    "page",
    "track",
    "track",
  ])
  expect(analytics.events).toEqual([viewed(), added({ id: `"p1"` })])
  expect(error).not.toHaveBeenCalled()
  act(() => root?.unmount())
})

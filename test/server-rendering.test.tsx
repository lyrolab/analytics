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

const seen = defineEvent("seen")

function Page() {
  usePageView({ route: "/" })
  useTrackView(seen())
  return (
    <button ref={useTrackVisible(seen())} {...trackClick(seen())}>
      Add
    </button>
  )
}

it("renders without a browser, a warning or a message", () => {
  const error = vi.spyOn(console, "error")
  const provider = createTestProvider()
  const html = renderToString(
    <AnalyticsProvider provider={provider} consent="granted">
      <Identify user={{ id: "u1" }} />
      <Page />
    </AnalyticsProvider>,
  )
  expect(html).toBe('<button data-track-click="seen">Add</button>')
  expect(provider.messages).toEqual([])
  expect(error).not.toHaveBeenCalled()
})

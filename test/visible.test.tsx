// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { StrictMode, useState } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  type AnalyticsEvent,
  createTestProvider,
  defineEvent,
  type TestProvider,
} from "../src/index.js"
import {
  AnalyticsProvider,
  usePageView,
  useTrackVisible,
} from "../src/react/index.js"

const seen = defineEvent<{ id: string }>("seen")

/** The observers at work, by the element each one watches. */
const watching = new Map<Element, FakeObserver>()

class FakeObserver {
  private element: Element | undefined
  constructor(
    readonly notify: (entries: Partial<IntersectionObserverEntry>[]) => void,
  ) {}
  unobserve(element: Element) {
    watching.delete(element)
  }
  observe(element: Element) {
    this.element = element
    watching.set(element, this)
  }
  disconnect() {
    if (this.element) watching.delete(this.element)
  }
}

let analytics: TestProvider

beforeEach(() => {
  analytics = createTestProvider()
  vi.stubGlobal("IntersectionObserver", FakeObserver)
})
afterEach(() => {
  cleanup()
  expect(watching.size).toBe(0)
  vi.unstubAllGlobals()
})

const SCREEN = 800

/** Shows `ratio` of the only watched element, `height` pixels tall. */
const scroll = (ratio: number, height = 100) => {
  expect(watching.size).toBe(1)
  const [observer] = watching.values()
  act(() =>
    observer?.notify([
      {
        isIntersecting: ratio > 0,
        intersectionRatio: ratio,
        intersectionRect: { height: ratio * height } as DOMRectReadOnly,
        rootBounds: { height: SCREEN } as DOMRectReadOnly,
      },
    ]),
  )
}

function Section({ event }: { event: AnalyticsEvent | null }) {
  const ref = useTrackVisible(event)
  return <section ref={ref} />
}

const app = (event: AnalyticsEvent | null, key?: string) => (
  <StrictMode>
    <AnalyticsProvider provider={analytics} consent="granted">
      <Section key={key} event={event} />
    </AnalyticsProvider>
  </StrictMode>
)

it("reports once, when half of the element is on the screen", () => {
  const { rerender } = render(app(seen({ id: "a" })))
  scroll(0)
  scroll(0.4)
  expect(analytics.events).toEqual([])
  for (const ratio of [0.5, 1, 0, 1]) scroll(ratio)
  rerender(app(seen({ id: "a" })))
  expect(analytics.events).toEqual([seen({ id: "a" })])
})

it("reports an element taller than the screen when it fills half of it", () => {
  render(app(seen({ id: "a" })))
  scroll(0.03, 10_000)
  expect(analytics.events).toEqual([])
  scroll(0.04, 10_000)
  expect(analytics.events).toEqual([seen({ id: "a" })])
})

it("waits for the event when the element is seen first", () => {
  const { rerender } = render(app(null))
  scroll(1)
  expect(analytics.events).toEqual([])
  rerender(app(seen({ id: "a" })))
  expect(analytics.events).toEqual([seen({ id: "a" })])
})

it("does not take the place an element had on the previous page for its place on the new one", async () => {
  function Product({ id }: { id: string }) {
    usePageView({ route: "/products/$id", url: `/products/${id}` })
    return <Section event={seen({ id })} />
  }
  const tree = (id: string) => (
    <StrictMode>
      <AnalyticsProvider provider={analytics} consent="granted">
        <Product id={id} />
      </AnalyticsProvider>
    </StrictMode>
  )
  const settle = () =>
    act(() => new Promise((resolve) => setTimeout(resolve, 5)))
  const { rerender } = render(tree("1"))
  scroll(1)
  await settle()
  rerender(tree("2"))
  await settle()
  expect(analytics.events).toEqual([seen({ id: "1" })])
  scroll(1)
  await settle()
  expect(analytics.events).toEqual([seen({ id: "1" }), seen({ id: "2" })])
})

it("starts over with another component", async () => {
  const { rerender } = render(app(seen({ id: "a" }), "a"))
  scroll(1)
  rerender(app(seen({ id: "b" }), "b"))
  scroll(1)
  await act(async () => {})
  expect(analytics.events).toEqual([seen({ id: "a" }), seen({ id: "b" })])
})

it("follows an element that comes and goes, and still reports it once", () => {
  function Toggled() {
    const [shown, setShown] = useState(false)
    const ref = useTrackVisible(seen({ id: "a" }))
    return (
      <>
        <button onClick={() => setShown(!shown)}>Toggle</button>
        {shown && <section ref={ref} />}
      </>
    )
  }
  render(
    <AnalyticsProvider provider={analytics} consent="granted">
      <Toggled />
    </AnalyticsProvider>,
  )
  const toggle = () => fireEvent.click(screen.getByRole("button"))
  expect(watching.size).toBe(0)
  toggle()
  scroll(1)
  toggle()
  expect(watching.size).toBe(0)
  toggle()
  scroll(1)
  expect(analytics.events).toEqual([seen({ id: "a" })])
})

it("reports nothing where elements cannot be observed", () => {
  vi.stubGlobal("IntersectionObserver", undefined)
  render(app(seen({ id: "a" })))
  expect(analytics.events).toEqual([])
})

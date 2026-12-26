// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { type ReactNode, StrictMode, useState } from "react"
import { createPortal } from "react-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  createTestProvider,
  defineEvent,
  type TestProvider,
} from "../src/index.js"
import { AnalyticsProvider, Identify, trackClick } from "../src/react/index.js"

const clicked = defineEvent<{ id: string }>("clicked")
const cardOpened = defineEvent("card_opened")

let analytics: TestProvider

beforeEach(() => {
  analytics = createTestProvider()
})
afterEach(cleanup)

const show = (children: ReactNode) =>
  render(
    <StrictMode>
      <AnalyticsProvider provider={analytics} consent="granted">
        <Identify user={{ id: "u1" }} />
        {children}
      </AnalyticsProvider>
    </StrictMode>,
  )
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const click = async (text: string) => {
  await userEvent.click(screen.getByText(text))
  await settle()
}

it("reports a click with its properties intact and leaves onClick alone", async () => {
  const event = defineEvent<object>("saved")({
    text: `"quotes" & <tags> é 🛒`,
    price: 19.9,
    is_new: true,
    coupon: null,
    ids: [1, 2],
    size: { width: 3 },
  })
  const onClick = vi.fn()
  show(
    <button {...trackClick(event)} onClick={onClick}>
      Save
    </button>,
  )
  await click("Save")
  expect(analytics.events).toEqual([event])
  expect(onClick).toHaveBeenCalledOnce()
  expect(analytics.messages.at(-1)?.userId).toBe("u1")
})

it("reports the properties of the last render", async () => {
  function Counter() {
    const [count, setCount] = useState(0)
    return (
      <button
        {...trackClick(clicked({ id: String(count) }))}
        onClick={() => setCount(count + 1)}
      >
        Next
      </button>
    )
  }
  show(<Counter />)
  await click("Next")
  await click("Next")
  expect(analytics.events).toEqual([clicked({ id: "0" }), clicked({ id: "1" })])
})

it("is not hidden by stopPropagation or by a handler that removes the element", async () => {
  function Banner() {
    const [open, setOpen] = useState(true)
    if (!open) return null
    return (
      <button
        {...trackClick(cardOpened())}
        onClick={(click) => {
          click.stopPropagation()
          setOpen(false)
        }}
      >
        Close
      </button>
    )
  }
  show(<Banner />)
  await click("Close")
  expect(screen.queryByText("Close")).toBeNull()
  expect(analytics.events).toEqual([cardOpened()])
})

it("reports the innermost of nested elements only", async () => {
  show(
    <article {...trackClick(cardOpened())}>
      <h2>Lamp</h2>
      <button {...trackClick(clicked({ id: "buy" }))}>
        <span>Buy</span>
      </button>
    </article>,
  )
  await click("Buy")
  await click("Lamp")
  expect(analytics.events).toEqual([clicked({ id: "buy" }), cardOpened()])
})

it("counts Enter and Space on a button, and Enter on a link", async () => {
  show(
    <>
      <button {...trackClick(clicked({ id: "button" }))}>Button</button>
      <a href="#details" {...trackClick(clicked({ id: "link" }))}>
        Link
      </a>
    </>,
  )
  const user = userEvent.setup()
  await user.tab()
  await user.keyboard("{Enter} ")
  await user.tab()
  await user.keyboard("{Enter}")
  await settle()
  expect(analytics.events).toEqual([
    clicked({ id: "button" }),
    clicked({ id: "button" }),
    clicked({ id: "link" }),
  ])
})

it("counts a link opened with the middle button, and no other use of it", async () => {
  show(
    <article {...trackClick(cardOpened())}>
      <p>Lamp</p>
      <a href="/lamp" {...trackClick(clicked({ id: "link" }))}>
        <span>Details</span>
      </a>
    </article>,
  )
  const press = (text: string, button: number) =>
    fireEvent(
      screen.getByText(text),
      new MouseEvent("auxclick", { bubbles: true, button }),
    )
  press("Lamp", 1)
  press("Details", 2)
  press("Details", 1)
  await settle()
  expect(analytics.events).toEqual([clicked({ id: "link" })])
})

it("ignores what is disabled, inside a tracked element too", async () => {
  show(
    <article {...trackClick(cardOpened())}>
      <button disabled {...trackClick(clicked({ id: "1" }))}>
        <span>Disabled</span>
      </button>
      <button aria-disabled="true" {...trackClick(clicked({ id: "2" }))}>
        Unavailable
      </button>
      <fieldset disabled>
        <button {...trackClick(clicked({ id: "3" }))}>In a fieldset</button>
      </fieldset>
    </article>,
  )
  for (const text of ["Disabled", "Unavailable", "In a fieldset"]) {
    fireEvent.click(screen.getByText(text))
    await settle()
  }
  expect(analytics.events).toEqual([])
})

it("follows the document inside a portal, not the components", async () => {
  show(
    <article {...trackClick(cardOpened())}>
      {createPortal(
        <>
          <p>Overlay</p>
          <button {...trackClick(clicked({ id: "menu" }))}>Menu</button>
        </>,
        document.body,
      )}
    </article>,
  )
  await click("Overlay")
  await click("Menu")
  expect(analytics.events).toEqual([clicked({ id: "menu" })])
})

it("counts a label and its control as one click", async () => {
  show(
    <>
      <label {...trackClick(clicked({ id: "around" }))}>
        <input type="checkbox" /> Around
      </label>
      <div {...trackClick(clicked({ id: "beside" }))}>
        <input id="beside" type="checkbox" />
        <label htmlFor="beside">Beside</label>
      </div>
      <label>
        <input type="checkbox" {...trackClick(clicked({ id: "inside" }))} />
        Inside
      </label>
      <label>
        <input type="checkbox" />
        <a href="#terms" {...trackClick(clicked({ id: "terms" }))}>
          Terms
        </a>
      </label>
    </>,
  )
  for (const text of ["Around", "Beside", "Inside", "Terms"]) await click(text)
  expect(analytics.events).toEqual([
    clicked({ id: "around" }),
    clicked({ id: "beside" }),
    clicked({ id: "inside" }),
    clicked({ id: "terms" }),
  ])
})

it("reports each click once when several providers are mounted", async () => {
  const second = createTestProvider()
  show(<button {...trackClick(cardOpened())}>Open</button>)
  const { unmount } = render(
    <AnalyticsProvider provider={second} consent="granted" />,
  )
  await click("Open")
  expect([analytics.events, second.events]).toEqual([[], [cardOpened()]])
  unmount()
  await click("Open")
  expect([analytics.events, second.events]).toEqual([
    [cardOpened()],
    [cardOpened()],
  ])
})

it("stops listening when the provider goes", async () => {
  const { unmount } = show(null)
  unmount()
  render(<button {...trackClick(cardOpened())}>Open</button>)
  await click("Open")
  expect(analytics.messages.filter(({ type }) => type === "track")).toEqual([])
})

it("never breaks the page over properties it cannot write or read", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  const circular: { self?: object } = {}
  circular.self = circular
  expect(trackClick(defineEvent<object>("odd")(circular))).toEqual({})
  expect(error).toHaveBeenCalledOnce()
  error.mockRestore()

  show(
    <button data-track-click="odd" data-track-properties="{">
      Odd
    </button>,
  )
  await click("Odd")
  expect(analytics.events).toEqual([])
})

// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { StrictMode } from "react"
import {
  BrowserRouter,
  Link,
  matchPath,
  Redirect,
  Route,
  Switch,
  useLocation,
  useParams,
} from "react-router-dom"
import { afterEach, expect, it } from "vitest"
import { createTestProvider, defineEvent } from "../src/index.js"
import {
  AnalyticsProvider,
  usePageView,
  useTrackView,
} from "../src/react/index.js"

// The component the README gives for a router without an entry point of its own.
const paths = ["/", "/products/:id", "/orders"]

function PageViews() {
  const { pathname } = useLocation()
  const route = paths.find((path) => matchPath(pathname, { path, exact: true }))
  usePageView({ route: route ?? "*" })
  return null
}

const viewed = defineEvent<{ id: string }>("viewed")

function Product() {
  const { id } = useParams<{ id: string }>()
  useTrackView(viewed({ id }))
  return <h1>Product {id}</h1>
}

afterEach(cleanup)

it("reports each page of a React Router app before the views of that page", async () => {
  history.replaceState(null, "", "/shop/?utm_source=news")
  const provider = createTestProvider()
  render(
    <StrictMode>
      <AnalyticsProvider provider={provider} consent="granted">
        <BrowserRouter basename="/shop">
          <PageViews />
          <Link to="/products/1">One</Link>
          <Link to="/products/2">Two</Link>
          <Link to="/products/2?tab=reviews">Reviews</Link>
          <Link to="/typo">Typo</Link>
          <Link to="/old">Old</Link>
          <Switch>
            <Route path="/products/:id" component={Product} />
            <Redirect from="/old" to="/orders" />
          </Switch>
        </BrowserRouter>
      </AnalyticsProvider>
    </StrictMode>,
  )
  for (const name of ["One", "Two", "Reviews", "Typo", "Old"]) {
    await userEvent.click(screen.getByText(name))
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
  }
  await act(() => new Promise((resolve) => setTimeout(resolve, 5)))

  expect(
    provider.messages.map(({ type, page }) =>
      [type, page?.route, page?.url?.replace(location.origin, "")].join(" "),
    ),
  ).toEqual([
    "page / /shop/?utm_source=news",
    "page /products/:id /shop/products/1",
    "track /products/:id /shop/products/1",
    "page /products/:id /shop/products/2",
    "track /products/:id /shop/products/2",
    "page * /shop/typo",
    "page /orders /shop/orders",
  ])
  expect(provider.events).toEqual([viewed({ id: "1" }), viewed({ id: "2" })])
})

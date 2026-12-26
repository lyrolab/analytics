// @vitest-environment jsdom
import {
  type AnyRoute,
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  notFound,
  Outlet,
  redirect,
  type RouterOptions,
  RouterProvider,
  useParams,
  useRouterState,
} from "@tanstack/react-router"
import { act, cleanup, render } from "@testing-library/react"
import { StrictMode } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createTestProvider, defineEvent } from "../src/index.js"
import { AnalyticsProvider, useTrackView } from "../src/react/index.js"
import { PageViews } from "../src/tanstack-router/index.js"

const viewed = defineEvent<{ id: string }>("viewed")
const wait = (delay: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, delay))

const slow = {
  pendingMs: 1,
  pendingMinMs: 1,
  pendingComponent: () => <p>Loading</p>,
}
const redirectLate = async () => {
  await wait(20)
  throw redirect({ to: "/products" })
}

const start = async (
  address: string,
  options: Pick<RouterOptions<AnyRoute, "never">, "basepath" | "rewrite"> = {},
) => {
  history.replaceState(null, "", address)
  const analytics = createTestProvider()
  const root = createRootRoute({
    component: function Root() {
      // As a progress bar does: renders the root again at every step of a navigation.
      useRouterState()
      return (
        <AnalyticsProvider provider={analytics} consent="granted">
          <PageViews />
          <Outlet />
        </AnalyticsProvider>
      )
    },
    notFoundComponent: () => <p>Not found</p>,
  })
  const layout = createRoute({ getParentRoute: () => root, id: "_shop" })
  const shop = createRoute({
    getParentRoute: () => root,
    path: "shops/$shopId",
    component: function Shop() {
      const { shopId = "" } = useParams({ strict: false }) as {
        shopId?: string
      }
      useTrackView(viewed({ id: shopId }))
      return <Outlet />
    },
  })
  const guarded = createRoute({
    getParentRoute: () => root,
    id: "_guarded",
    ...slow,
    loader: redirectLate,
  })
  const products = createRoute({
    getParentRoute: () => layout,
    path: "products",
  })
  const routeTree = root.addChildren([
    createRoute({ getParentRoute: () => root, path: "/" }),
    createRoute({
      getParentRoute: () => root,
      path: "old",
      beforeLoad: () => {
        throw redirect({ to: "/products" })
      },
    }),
    createRoute({
      getParentRoute: () => root,
      path: "slow-old",
      ...slow,
      loader: redirectLate,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "gone/$id",
      loader: () => {
        throw notFound()
      },
    }),
    createRoute({
      getParentRoute: () => root,
      path: "broken",
      loader: () => {
        throw new Error("broken")
      },
      errorComponent: () => <p>Broken</p>,
    }),
    shop.addChildren([
      createRoute({
        getParentRoute: () => shop,
        path: "details",
        ...slow,
        loader: () => wait(20),
      }),
      createRoute({
        getParentRoute: () => shop,
        path: "old",
        ...slow,
        loader: redirectLate,
      }),
    ]),
    guarded.addChildren([
      createRoute({ getParentRoute: () => guarded, path: "secret" }),
    ]),
    layout.addChildren([
      products.addChildren([
        createRoute({ getParentRoute: () => products, path: "/" }),
        createRoute({
          getParentRoute: () => products,
          path: "$productId",
          ...slow,
          loader: () => wait(10),
          component: function Product() {
            const { productId = "" } = useParams({ strict: false }) as {
              productId?: string
            }
            useTrackView(viewed({ id: productId }))
            return <p>{productId}</p>
          },
        }),
      ]),
    ]),
  ])
  const router = createRouter({
    routeTree,
    ...options,
    history: createBrowserHistory(),
  })
  render(
    <StrictMode>
      <RouterProvider router={router as never} />
    </StrictMode>,
  )
  await act(() => wait(80))
  await wait(5)
  const go = async (href: string) => {
    await act(async () => {
      router.history.push(href)
      await wait(80)
    })
    // React 18 renders at the end of `act`, and a page is reported a task later.
    await wait(5)
  }
  const pages = () =>
    analytics.messages.flatMap((message) =>
      message.type === "page"
        ? [
            `${message.page.route} ${message.page.url?.replace(location.origin, "")}`,
          ]
        : [],
    )
  return { analytics, go, pages }
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {})
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it("reports each page with its route, once its loader is done, before its views", async () => {
  const { analytics, go, pages } = await start("/?utm_source=news")
  await go("/products")
  await go("/products/1")
  await go("/products/2")
  await go("/products/2?tab=reviews")
  await go("/products/2#top")
  await go("/")

  expect(pages()).toEqual([
    "/ /?utm_source=news",
    "/products /products",
    "/products/$productId /products/1",
    "/products/$productId /products/2",
    "/ /",
  ])
  expect(
    analytics.messages.map((message) =>
      message.type === "track"
        ? `viewed on ${message.page?.url?.replace(location.origin, "")}`
        : message.type,
    ),
  ).toEqual([
    "page",
    "page",
    "page",
    "viewed on /products/1",
    "page",
    "viewed on /products/2",
    "page",
  ])
})

it("reports where a redirect leads and not where it starts", async () => {
  const { go, pages } = await start("/old")
  await go("/")
  await go("/slow-old")
  await go("/")
  await go("/secret")
  expect(pages()).toEqual([
    "/products /products",
    "/ /",
    "/products /products",
    "/ /",
    "/products /products",
  ])
})

it("reports an address without a route under *, and keeps the route of one that failed", async () => {
  const { go, pages } = await start("/nowhere/1")
  await go("/gone/1")
  await go("/broken")
  await go("/products/1/2/3")
  await go("/products/1/2/4")
  await go("/nowhere/2")
  await go("/products/1")
  expect(pages()).toEqual([
    "* /nowhere/1",
    "/gone/$id /gone/1",
    "/broken /broken",
    "* /products/1/2/3",
    "* /products/1/2/4",
    "* /nowhere/2",
    "/products/$productId /products/1",
  ])
})

it("reports the full address of an app served under a path", async () => {
  const { go, pages } = await start("/shop/products/1?utm_source=news", {
    basepath: "/shop",
  })
  await go("/shop/")
  expect(pages()).toEqual([
    "/products/$productId /shop/products/1?utm_source=news",
    "/ /shop/",
  ])
})

it("reports the address people see when the router rewrites it", async () => {
  const { go, pages } = await start("/fr/products/1?utm_source=news", {
    rewrite: {
      input: ({ url }) => {
        url.pathname = url.pathname.replace(/^\/fr/, "")
        return url
      },
      output: ({ url }) => {
        url.pathname = `/fr${url.pathname}`
        return url
      },
    },
  })
  await go("/fr/products/@lamp?tab=reviews")
  await go("/fr/Products")
  expect(pages()).toEqual([
    "/products/$productId /fr/products/1?utm_source=news",
    "/products/$productId /fr/products/@lamp?tab=reviews",
    "/products /fr/Products",
  ])
})

it("keeps the views of an address with an accent, a space or capitals on their page", async () => {
  const { analytics, go } = await start("/products/1")
  await go("/products/caf%C3%A9%20cr%C3%A8me")
  await go("/products/%C3%89cole")
  await go("/Products/Lamp")
  expect(
    analytics.messages.map(
      ({ type, page }) =>
        `${type} ${decodeURIComponent(page?.url?.replace(location.origin, "") ?? "")}`,
    ),
  ).toEqual([
    "page /products/1",
    "track /products/1",
    "page /products/café crème",
    "track /products/café crème",
    "page /products/École",
    "track /products/École",
    "page /Products/Lamp",
    "track /Products/Lamp",
  ])
})

it("keeps the views of a layout on their page while the page inside it loads", async () => {
  const { analytics, go } = await start("/shops/1/details")
  await go("/")
  await go("/shops/1/details")
  await go("/shops/2/details")
  await go("/shops/2")
  expect(
    analytics.messages.map(
      ({ type, page }) => `${type} ${page?.url?.replace(location.origin, "")}`,
    ),
  ).toEqual([
    "page /shops/1/details",
    "track /shops/1/details",
    "page /",
    "page /shops/1/details",
    "track /shops/1/details",
    "page /shops/2/details",
    "track /shops/2/details",
    "page /shops/2",
  ])
})

it("leaves out a page that redirects while its layout is there", async () => {
  const { pages } = await start("/shops/1/old")
  expect(pages()).toEqual(["/products /products"])
})

# @lyrolab/analytics

Product analytics for React, React Native and NestJS, delivered to [OpenPanel](https://openpanel.dev).

Declare an event next to the feature, then report it:

```tsx
import { defineEvent } from "@lyrolab/analytics"
import { trackClick } from "@lyrolab/analytics/react"

const addedToCart = defineEvent<{ product_id: string }>("added_to_cart")

export function AddToCartButton({ product }: { product: Product }) {
  const { add } = useCart()
  return (
    <button
      {...trackClick(addedToCart({ product_id: product.id }))}
      onClick={() => add(product)}
    >
      Add to cart
    </button>
  )
}
```

A new page needs no code: the router reports it.

A feature never deals with OpenPanel, the current user, consent or `useEffect`. The app settles those once, in its root.

## Set up an app

```sh
npm install @lyrolab/analytics
```

Before:

```tsx
// src/routes/__root.tsx
export const Route = createRootRoute({ component: Outlet })
```

After:

```tsx
// src/routes/__root.tsx
import { openPanel } from "@lyrolab/analytics/openpanel"
import { AnalyticsProvider, Identify } from "@lyrolab/analytics/react"
import { PageViews } from "@lyrolab/analytics/tanstack-router"

export const Route = createRootRoute({ component: Root })

const provider = openPanel({
  clientId: import.meta.env.VITE_OPENPANEL_CLIENT_ID,
})

function Root() {
  const { user, isLoading } = useAuth()
  return (
    <AnalyticsProvider provider={provider} consent="not-required">
      <Identify pending={isLoading} user={user && { id: user.id }} />
      <PageViews />
      <Outlet />
    </AnalyticsProvider>
  )
}
```

In the OpenPanel project, allow the domain of the app. The client id is public. The client secret is not: keep it on servers. If OpenPanel refuses the client, the secret or the domain with a 401, `openPanel` logs one error with what to check.

In development, `provider={null}` sends nothing and `provider={{ send: console.log }}` shows everything in the console. Without an `AnalyticsProvider` nothing is reported, so components can be tested on their own.

## Report from a feature

### Something the person clicked

```tsx
<a {...trackClick(demoRequested())} href="/demo">
```

`trackClick` returns attributes for any element that reaches the page. It leaves `onClick` alone and counts the keyboard, and links that leave the app. Between nested elements the innermost one counts, and a disabled one never does. The properties are written in the page, where anyone who opens the developer tools can read them.

### Something that worked

A click only says that someone tried. For what came out of it, report the outcome:

```tsx
const track = useTrack()

const placeOrder = useMutation({
  mutationFn: createOrder,
  onSuccess: (order) => track(orderPlaced({ order_id: order.id })),
})
```

`track` never throws, never waits and never changes between renders. A sign-in or a sign-up is best reported from the server, with its `userId`: in the browser, an event reported in the same breath still belongs to the visitor who was signed out.

### Something the person saw

When it appears:

```tsx
useTrackView(productViewed({ product_id: product.id }))
```

When it is scrolled into view, on the web:

```tsx
const reviews = useTrackVisible(reviewsSeen())

return <section ref={reviews}>…</section>
```

Both report once, however many times the component renders. `null` waits, for a dialog that is closed or data that is not there yet:

```tsx
useTrackView(open ? sizeGuideOpened() : null)
```

Each opening counts, and so does each product when the router goes from one product page to the next. `useTrackView` follows mounting: a panel that remounts on a resize counts again, and one that mounts already open counts too. When that matters, report from the handler that opens it.

For a panel that shows one item after another on the same page, give it a `key`:

```tsx
<OrderPanel key={order.id} order={order} />
```

### Pages

`<PageViews />` reports each page once per visit, with its address, its title, the referrer and its route, such as `/products/$productId`, to count all products together. An address without a route is reported under `*`. A change of search parameters or hash is not a new page. Parameters that carry sign-in codes and tokens are removed from the address, as recent versions of OpenPanel do themselves.

With another router, one small component does the same. For React Router 5:

```tsx
import { usePageView } from "@lyrolab/analytics/react"
import { matchPath, useLocation } from "react-router-dom"

const paths = ["/", "/products/:id", "/orders"]

export function PageViews() {
  const { pathname } = useLocation()
  const route = paths.find((path) => matchPath(pathname, { path, exact: true }))
  usePageView({ route: route ?? "*" })
  return null
}
```

It goes once inside the router, and `usePageView` nowhere else.

## Events

```ts
export const checkoutStarted = defineEvent("checkout_started")

export const orderPlaced = defineEvent<{ order_id: string; coupon?: string }>(
  "order_placed",
)
```

There is no central list to update. Properties are anything JSON can hold. OpenPanel keeps a few names for itself: the events `session_start`, `session_end`, `screen_view` and `revenue`, and the properties `path`, `referrer` and those starting with `__`.

## People and groups

`<Identify />` goes wherever the app knows who is there, and holds for as long as it is mounted:

```tsx
<Identify
  pending={isLoading}
  user={{
    id: user.id,
    email: user.email,
    properties: { plan: user.plan },
  }}
  groups={[
    { id: organization.id, type: "organization", name: organization.name },
  ]}
/>
```

- Only `id` is required, for a user and for a group. The rest is stored on their profile, so leave out what you do not want stored.
- `user={null}` is an anonymous visitor, and so is an app without `<Identify />`. OpenPanel still has their sessions and funnels. It takes them for a new visitor the next day, unless `openPanel()` gets a `deviceId`: a function returning a random id that you store on the device.
- `pending` keeps events in memory until the user is known, so the first page is not reported as anonymous. Use a loading flag, which ends even when the request fails. A `user` given meanwhile, from a cached session for example, gets no event until they are confirmed: once without `pending`.
- Several can be mounted: one in the root for the user, one in a signed-in layout for the organisation. If only a layout knows the user, put it at the top of that layout, above any `Suspense`.

## Consent

`consent` has no default. It takes one of:

| Value            | Events                                            |
| ---------------- | ------------------------------------------------- |
| `"not-required"` | are sent                                          |
| `"granted"`      | are sent                                          |
| `"pending"`      | wait in memory, and are lost if the person leaves |
| `"denied"`       | are discarded, those waiting too                  |

```tsx
<AnalyticsProvider provider={provider} consent={useCookieChoice()}>
```

OpenPanel opens no session for events that waited more than 15 minutes.

## Your own rules

`beforeSend` sees every message before it leaves. Change it, or return `null` to drop it:

```tsx
const beforeSend: BeforeSend = (message) => {
  // The preview that editors see is not a visit.
  if (message.page?.route === "/preview/$pageId") return null
  return message
}

<AnalyticsProvider provider={provider} consent="granted" beforeSend={beforeSend}>
```

By default, OpenPanel receives the full address and the title of each page. Only parameters that look like a code, a token or an email are removed, so a search in `?q=`, an id in a path or a name in a title is sent. To send routes only, which leaves out the referrer and `utm_` parameters too:

```tsx
const beforeSend: BeforeSend = (message) =>
  message.page ? { ...message, page: { route: message.page.route } } : message
```

## React Native

The same components and hooks, with the screens of Expo Router:

```tsx
// src/app/_layout.tsx
import { PageViews } from "@lyrolab/analytics/expo-router"
import { openPanel } from "@lyrolab/analytics/openpanel"
import { AnalyticsProvider } from "@lyrolab/analytics/react"
import Constants from "expo-constants"
import { Stack } from "expo-router"

const provider = openPanel({
  clientId: process.env.EXPO_PUBLIC_OPENPANEL_CLIENT_ID!,
  userAgent: () => Constants.getWebViewUserAgentAsync(),
  deviceId: () => settings.getString("device_id"),
})

export default function RootLayout() {
  return (
    <AnalyticsProvider provider={provider} consent="not-required">
      <PageViews />
      <Stack />
    </AnalyticsProvider>
  )
}
```

- `userAgent` is required: without it OpenPanel takes the phone for a server and opens no session.
- `deviceId` returns a random id that you store on the device. Without it, a phone that leaves the Wi-Fi is a new visitor.
- A native app has no domain to allow. Give it an OpenPanel client of its own, with the setting that ignores CORS and the secret.
- `trackClick` and `useTrackVisible` are for the web. Use `useTrack` and `useTrackView` here.
- A screen that only redirects can count as a page. Drop its route in `beforeSend`.
- Events reported offline are lost after a few attempts.

## NestJS

```ts
// app.module.ts
import { AnalyticsModule } from "@lyrolab/analytics/nestjs"

@Module({
  imports: [
    AnalyticsModule.forRoot({
      provider: openPanel({
        clientId: process.env.OPENPANEL_CLIENT_ID!,
        clientSecret: process.env.OPENPANEL_CLIENT_SECRET!,
      }),
      context: (request: AuthenticatedRequest) => ({
        userId: request.user?.id,
      }),
    }),
  ],
})
export class AppModule {}
```

```ts
@Injectable()
export class OrdersService {
  constructor(private readonly analytics: AnalyticsService) {}

  async ship(order: Order) {
    // …
    this.analytics.track(orderShipped({ order_id: order.id }))
  }
}
```

During an HTTP request the event is about the user of the request. In a queue job, a webhook or a websocket message, say who it is about:

```ts
this.analytics.track(orderPaid({ order_id: order.id }), {
  userId: order.customerId,
  groupIds: [order.organizationId],
  revenue: order.totalInCents,
})
```

`userId: null` says that it is about nobody. The event joins the session of that user if they were active in the last 30 minutes. Without a user it belongs to no visitor, so report what guests do from the browser. `timestamp` says when it happened, if not now. `forRootAsync` takes `imports`, `inject` and `useFactory`. Call `app.enableShutdownHooks()` so that the last events leave when the app stops, which they may delay by five seconds at most.

## Scripts and other servers

```ts
import { createAnalytics } from "@lyrolab/analytics"

const analytics = createAnalytics({ provider })

analytics.track(trialExpired(), { userId: account.ownerId })
await analytics.flush()
```

`analytics.identify({ user, groups })` stores profiles from a server.

## Revenue

`revenue` is a positive integer in the smallest unit of the currency, 4990 for 49.90. OpenPanel adds amounts up as they are, so keep to one currency. It is reported from a server because OpenPanel refuses it without the client secret.

## Send through your own server

For an OpenPanel that browsers cannot reach, or to keep requests on your domain, set `apiUrl` to a route of your own and relay it:

```ts
import { openPanelRelay } from "@lyrolab/analytics/openpanel"
import type { Request } from "express"

@Controller("insights")
export class InsightsController {
  private readonly relay = openPanelRelay({
    apiUrl: process.env.OPENPANEL_API_URL!,
    clientId: process.env.OPENPANEL_CLIENT_ID!,
  })

  @Post("track")
  @HttpCode(202)
  track(@Req() request: Request) {
    return this.relay(request)
  }
}
```

```ts
openPanel({ clientId, apiUrl: "https://api.shop.example/insights" })
```

The relay sends every event for its own `clientId`, whatever the visitor's says. Without it, anyone could write to another project of that OpenPanel through your server. If it is given but empty, the relay logs an error and sends nothing. An app with a client of its own, such as a native one, needs a relay of its own.

The route is yours, with its rate limit and access rules. It must accept signed-out visitors and, on another domain than the app, allow that domain with CORS. Behind a proxy, set Express's `trust proxy` so that `request.ip` is the visitor's.

If OpenPanel itself is behind a proxy that asks for headers, such as a service token, give them to the relay:

```ts
openPanelRelay({
  apiUrl: process.env.OPENPANEL_API_URL!,
  clientId: process.env.OPENPANEL_CLIENT_ID!,
  headers: { "X-Service-Token": process.env.SERVICE_TOKEN! },
})
```

They are added to every request, and a visitor cannot replace them. `openPanel` takes the same `headers` on a server. Never set them in a browser, where they would be public.

## Test

```tsx
import { createTestProvider } from "@lyrolab/analytics"

const analytics = createTestProvider()

render(
  <AnalyticsProvider provider={analytics} consent="granted">
    <AddToCartButton product={product} />
  </AnalyticsProvider>,
)
await userEvent.click(screen.getByRole("button"))

expect(analytics.events).toEqual([addedToCart({ product_id: "p1" })])
```

Several events reported at once arrive one after the other: wait for the last one with `waitFor`. `events` is a new array at each read, so read it when asserting and do not destructure it. `createTestProvider()` works in `AnalyticsModule.forRoot` too.

## pnpm workspaces

Next to a mobile app, pnpm 9 and 10 link Expo Router, and React Native with it, to the web apps and servers that use this library. A lockfile written by them keeps the link. If the mobile app does not use the library, remove it with an override:

```yaml
# pnpm-workspace.yaml, or "pnpm.overrides" in the root package.json for pnpm 9 and early 10
overrides:
  "@lyrolab/analytics>expo-router": "-"
```

If the mobile app uses it too, leave the override out, since `/expo-router` needs that link. pnpm 11 with a new lockfile links Expo Router to the mobile app only.

## Requirements

React 18.3 or 19, and whichever of these the app uses: TanStack Router 1.132, Expo Router 58, NestJS 11 on Express. OpenPanel 2.3 or later, hosted or [self-hosted](https://openpanel.dev/docs/self-hosting/self-hosting).

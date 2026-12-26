# @lyrolab/analytics

Typed product analytics for a web app and its server, delivered to [OpenPanel](https://openpanel.dev).

- **One typed catalog per project.** An event that is not in it cannot be sent, and neither can free
  text, an id or an undeclared property.
- **Consent first.** Nothing leaves until consent is `granted`.
- **No OpenPanel credential in the browser.** The web app posts to your own server, which checks
  each event and forwards it.
- **Never breaks the caller.** `track` returns nothing and does not throw in production.

No runtime dependency. ES modules and CommonJS. Node 20 or later on the server.

| Entry point                           | Holds                                                                 |
| ------------------------------------- | --------------------------------------------------------------------- |
| `@lyrolab/analytics`                  | Catalog, client, and the console, sampling and other neutral adapters |
| `@lyrolab/analytics/openpanel/web`    | `createOpenPanelWebAdapter`                                           |
| `@lyrolab/analytics/openpanel/server` | `createOpenPanelServerAdapter`, `relayWebEvent`                       |
| `@lyrolab/analytics/testing`          | `createTestAnalytics`, memory adapter, adapter conformance cases      |

A browser bundle never contains the server entry point: a named import from it fails the build.

## Install

```bash
npm i @lyrolab/analytics
```

## 1. Define the catalog

The catalog belongs to your project. Put it where the web app and the server can both import it.

```ts
// analytics/catalog.ts
import { defineCatalog, event, p } from "@lyrolab/analytics"

export const catalog = defineCatalog({
  "order.created": event({
    emitter: "server",
    properties: { is_first: p.boolean(), items: p.integer({ max: 500 }) },
  }),
  "checkout.started": event({
    emitter: "web",
    properties: { method: p.enum(["card", "transfer"]).optional() },
  }),
  // `anonymous`: may also be sent for a visitor who has no account.
  "signup.clicked": event({ emitter: "web", anonymous: true }),
})
```

Names are `<feature>.<action>`. `emitter` says which side sends the event: `server` for an outcome
(an order exists), `web` for what only the browser knows, `both` when it has to be. Raise `version`
when a property is removed, renamed or changes meaning.

`defineCatalog` throws on a property that could hold personal data or name one precise thing
(`user_id`, `product_slug`), so a mistake fails as the module loads.

## 2. Set up the server

```ts
// analytics/server.ts
import { createAnalyticsClient, createConsoleAdapter } from "@lyrolab/analytics"
import { createOpenPanelServerAdapter } from "@lyrolab/analytics/openpanel/server"
import { catalog } from "./catalog.js"

const { NODE_ENV, OPENPANEL_API_URL, OPENPANEL_CLIENT_ID } = process.env
const { OPENPANEL_CLIENT_SECRET } = process.env

const createAdapter = () => {
  if (OPENPANEL_API_URL && OPENPANEL_CLIENT_ID && OPENPANEL_CLIENT_SECRET) {
    return createOpenPanelServerAdapter({
      apiUrl: OPENPANEL_API_URL, // https://openpanel.example.com/api
      clientId: OPENPANEL_CLIENT_ID,
      clientSecret: OPENPANEL_CLIENT_SECRET,
      // Optional: for an instance behind an access proxy.
      // headers: { "x-proxy-token": process.env.PROXY_TOKEN ?? "" },
      onError: (error) => console.warn(error.message),
    })
  }
  // `null` turns analytics off. The console prints account ids: keep it out of production logs.
  return NODE_ENV === "production" ? null : createConsoleAdapter()
}

export const adapter = createAdapter()

export const analytics = createAnalyticsClient({
  catalog,
  source: "server",
  adapter,
})
```

Use a `write` client of OpenPanel. A server works for many accounts, so each call names its account
and that account's consent:

```ts
analytics.track(
  "order.created",
  { is_first: true, items: 3 },
  { userId: account.id, consent: { analytics: account.analyticsConsent } },
)
```

Always pass `userId` here. `identify` sets one account for the whole client, which suits a browser
and not a server that works for many.

Send what waits before the process ends:

```ts
process.on("SIGTERM", async () => {
  await analytics.shutdown()
  process.exit(0)
})
```

### Failures

A message is sent **once**. OpenPanel does not recognise a duplicate, so an event that timed out may
or may not have been recorded, and a second try could count it twice. If you call `track` in a job
that may run again, guard it there: `CallOptions.id` does not make OpenPanel drop the second one.

`onError` gets a `DeliveryError` with a `reason` (`timeout`, `network`, `rejected`,
`invalid_request`, `overloaded`) and, for `rejected`, the HTTP `status`. It never holds the original
error, a URL or a header, so it can be logged. Redirects are refused and reported as `network`.

At most 100 events of the server wait for an answer at once. Past that the client keeps up to 500
more and drops the oldest (`onDrop` tells you). Relayed events have a limit of 100 of their own, and
new ones are dropped past it (`overloaded`), so web traffic never takes the place of server events.

### What reaches OpenPanel

| Message    | Request                                                                                         |
| ---------- | ----------------------------------------------------------------------------------------------- |
| `track`    | `track`, with the account as `profileId`. A visitor has none.                                   |
| `group`    | `assign_group`. It links the account to the group, but OpenPanel does not add it to the events. |
| `identify` | `identify`, only with traits, which the `traits` option of the client must declare.             |
| `page`     | Nothing: a screen view in OpenPanel is a URL, and this library sends none.                      |

The web adapter sends `track` only.

- **Group funnels by profile.** All events come from your server, and OpenPanel opens no session for
  those. Its funnels group by session unless told otherwise, which would mix people up here, and its
  session and visit metrics stay empty or wrong. Reports on events and profiles are right.
- **Visitors cannot be told apart** when their events go through the relay: it is given no id for
  them. On the server, an `anonymousId` you pass is sent as the device id (`__deviceId`, 64
  characters at most). OpenPanel 2.3 keeps it as a plain property only.
- The time of the event is sent as `__timestamp`.
- `__geo: false` stops OpenPanel from giving the event the location of your server. It needs
  OpenPanel 3.37. An older version ignores it, stores it as a property and records that location.
- `event_version` (above 1) and `sample_rate` (below 1) are sent as properties.
- OpenPanel stores a list as one property per item (`kinds.0`, `kinds.1`) and leaves out `null`. It
  also reads a property called `path` as a page path, so pick another name.

## 3. Add the relay route

The web app posts each event to one route of your server. `relayWebEvent` checks it and forwards it.
It never throws, so the route can always answer 204.

It drops an event that is not in the catalog, that only the server may emit or that follows another
`version` of the catalog (a page left open during a deployment), any property the catalog does not
declare, everything without consent, and an event made for another account than the one of the
session. The account and its consent come from **your** session, never from the body.

With Express:

```ts
import express from "express"
import { relayWebEvent } from "@lyrolab/analytics/openpanel/server"
import { adapter } from "./analytics/server.js"
import { catalog } from "./analytics/catalog.js"

app.post(
  "/api/analytics",
  express.json({ limit: "10kb" }),
  async (req, res) => {
    const account = await findAccount(req) // your session; null for a visitor
    await relayWebEvent({
      catalog,
      adapter,
      body: req.body,
      userId: account?.id ?? null,
      consent: account ? account.analyticsConsent : visitorConsent(req),
    })
    res.sendStatus(204)
  },
)
```

With NestJS:

```ts
import { Body, Controller, HttpCode, Post, Req } from "@nestjs/common"
import type { Request } from "express"
import { relayWebEvent } from "@lyrolab/analytics/openpanel/server"
import { adapter } from "./analytics/server"
import { catalog } from "./analytics/catalog"

@Controller("api/analytics")
export class AnalyticsController {
  @Post()
  @HttpCode(204)
  @OptionalAuth() // your guard: lets visitors in
  async relay(
    @Body() body: unknown,
    @CurrentAccount() account: Account | null,
    @Req() request: Request,
  ): Promise<void> {
    await relayWebEvent({
      catalog,
      adapter,
      body,
      userId: account?.id ?? null,
      consent: account ? account.analyticsConsent : visitorConsent(request),
    })
  }
}
```

Type the body as `unknown`, so a global validation pipe leaves it alone. Rate-limit the route like
any other public one, and keep the body limit small.

`relayWebEvent` resolves to its outcome (`forwarded`, `consent`, `account_mismatch`...), which you
can count. `forwarded` means handed to the adapter: a failed delivery goes to the adapter's
`onError`.

To send only a share of the accounts, pass `accountShare: 0.2`. An account is kept or dropped whole,
and `sample_rate` tells OpenPanel, so counts can be scaled back. Wrap the server's own adapter in
`adapter && createUserSamplingAdapter(adapter, 0.2)` to keep the same accounts there, and give the relay the
unwrapped one. The relay refuses a `sample_rate` from a browser that is below a
thousandth of the rate the catalog declares.

## 4. Set up the web app

```ts
// analytics/web.ts
import { createAnalyticsClient } from "@lyrolab/analytics"
import { createOpenPanelWebAdapter } from "@lyrolab/analytics/openpanel/web"
import { catalog } from "./catalog"

export const analytics = createAnalyticsClient({
  catalog,
  source: "web",
  adapter: createOpenPanelWebAdapter({
    endpoint: "/api/analytics", // the default
    // Leave it out when the session is a cookie.
    getAuthHeaders: async () => ({
      authorization: `Bearer ${await getAccessToken()}`,
    }),
  }),
})
```

With React, tell it who is signed in and what they agreed to, then call `track`:

```tsx
export function AnalyticsSession() {
  const { account } = useSession()
  const userId = account?.id ?? null
  const visitorConsent = useConsentBanner() // "granted", "denied" or "unknown"
  const consent = account ? account.analyticsConsent : visitorConsent

  useEffect(() => {
    if (userId === null) analytics.reset()
    else analytics.identify(userId)
    analytics.setConsent({ analytics: consent })
  }, [userId, consent])

  return null
}

export function CheckoutButton() {
  return (
    <button onClick={() => analytics.track("checkout.started", {})}>
      Check out
    </button>
  )
}
```

`userId` must be the id the server's session has: the relay drops an event when the two differ.

The adapter sends the event, its properties and the account id. It sends no page URL or
referrer, and reads no cookie or storage. Auth headers and cookies are only sent to the page's own origin, never to another one and
never through a redirect, so the relay route has to be on the origin of the web app.

To write `track.checkout.started()` instead of event names, build the functions from the catalog
with `buildTrackAccessors`.

## Consent

Consent is `granted`, `denied` or `unknown`, and `unknown` blocks like `denied`. The client starts
at `unknown`. A withdrawal applies at once: events that have not left yet are dropped.

The relay checks consent again with what the server knows, so a page left open cannot send events
for an account that has since refused. For visitors, pass what your consent banner stored.

## Testing

`createTestAnalytics` is the real client over an in-memory adapter. A call that does not match the
catalog throws.

```ts
import { createTestAnalytics } from "@lyrolab/analytics/testing"

const analytics = createTestAnalytics({ catalog, source: "server" })
await createOrder({ analytics: analytics.client, account })
expect(analytics.events()).toEqual([
  {
    event: "order.created",
    properties: { is_first: true, items: 3 },
    userId: account.id,
  },
])
```

In development, pass `onViolation: throwOnViolation` to `createAnalyticsClient` to see such a call
where it is made. In production, leave it out: the offending part is dropped and the app goes on.

## Local development

`createConsoleAdapter()` prints each message and sends nothing. The server setup above uses it outside
production when OpenPanel is not configured, so web events show up in the server's console through the relay too.
You can also give it to the web client, or pass `adapter: null` to turn analytics off.

## Contributing

```bash
npm ci
npm test              # unit tests, adapter conformance and the end-to-end test
npm run lint && npm run format:check && npm run typecheck
npm run test:package  # packs the library and uses it from ESM, CommonJS and web projects
```

Commits follow [Conventional Commits](https://www.conventionalcommits.org). Merging to `main`
releases a version.

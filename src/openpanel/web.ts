import { defineAdapter, type AnalyticsAdapter } from "../adapter.js"
import { deliver, withEnvelope } from "./delivery.js"
import type { RelayBody } from "./wire.js"

export { DeliveryError, type DeliveryFailure } from "./delivery-error.js"

export interface OpenPanelWebOptions {
  /** The relay endpoint on the project's own server. `/api/analytics` by default. */
  readonly endpoint?: string
  /**
   * The headers that authenticate the account, asked for before each request. Never called for an
   * endpoint on another origin. An app that signs in with a cookie does not need it.
   */
  readonly getAuthHeaders?: () =>
    | Readonly<Record<string, string>>
    | Promise<Readonly<Record<string, string>>>
  /** Longest time a request may take, `getAuthHeaders` included. 10 seconds by default. */
  readonly timeoutMs?: number
}

const DEFAULT_ENDPOINT = "/api/analytics"
const DEFAULT_TIMEOUT_MS = 10_000

/** Resolves the endpoint the way `fetch` would, so what is checked is what is called. */
const resolveEndpoint = (endpoint: string) => {
  const page = (
    globalThis as { location?: { readonly href: string; origin: string } }
  ).location
  const url = new URL(endpoint, page?.href)
  return { url, sameOrigin: url.origin === page?.origin }
}

/**
 * Sends events to the relay on the project's own server (`relayWebEvent`), which forwards them to
 * OpenPanel. The browser holds no OpenPanel credential and loads no third-party script.
 *
 * It collects nothing by itself: a request holds the event, its properties and the account id, and
 * no page URL or referrer. It stores nothing on the device. Requests leave one at a time, in order,
 * and are not retried.
 *
 * Auth headers and cookies go to the page's own origin only, and never through a redirect.
 */
export const createOpenPanelWebAdapter = (
  options: OpenPanelWebOptions = {},
): AnalyticsAdapter => {
  /** Goes up at each withdrawal of consent: an event still waiting for its headers stays here. */
  let withdrawals = 0

  return defineAdapter({
    name: "openpanel-web",
    track: (message) => {
      const since = withdrawals
      return deliver(async () => {
        const { url, sameOrigin } = resolveEndpoint(
          options.endpoint ?? DEFAULT_ENDPOINT,
        )
        const auth = sameOrigin ? await options.getAuthHeaders?.() : undefined
        if (since !== withdrawals) return null
        const headers = new Headers(auth)
        headers.set("content-type", "application/json")
        const body: RelayBody = {
          event: message.event,
          userId: message.actor.userId,
          properties: withEnvelope(message),
        }
        return {
          url,
          headers,
          body: JSON.stringify(body),
          init: {
            credentials: sameOrigin ? "same-origin" : "omit",
            // Lets an event sent as the page closes reach the server.
            keepalive: true,
            referrerPolicy: "no-referrer",
          },
        }
      }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    },
    consent: (message) => {
      if (message.consent.analytics !== "granted") withdrawals += 1
    },
  })
}

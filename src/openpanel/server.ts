import { defineAdapter, type AnalyticsAdapter } from "../adapter.js"
import type {
  GroupMessage,
  IdentifyMessage,
  TrackMessage,
} from "../messages.js"
import { DeliveryError } from "./delivery-error.js"
import { deliver, MAX_IN_FLIGHT, withEnvelope } from "./delivery.js"

export { DeliveryError, type DeliveryFailure } from "./delivery-error.js"
export { relayWebEvent, type RelayOutcome, type RelayRequest } from "./relay.js"

export interface OpenPanelServerOptions {
  /** The API URL of the instance, without `/track`, such as `https://openpanel.example.com/api`. */
  readonly apiUrl: string
  readonly clientId: string
  /** The secret of a `write` client. Keep it on the server. */
  readonly clientSecret: string
  /** Extra headers, such as the ones an access proxy in front of the instance asks for. */
  readonly headers?: Readonly<Record<string, string>>
  /** Longest time a request may take. 5 seconds by default. */
  readonly timeoutMs?: number
  /**
   * Told about each message that was not delivered. Failures come here and not to the `onError` of
   * the client, which does not wait for each request. The error holds no secret and can be logged.
   */
  readonly onError: (error: DeliveryError) => void
}

const DEFAULT_TIMEOUT_MS = 5000

/*
 * What OpenPanel would otherwise add to an event by itself, set through the properties it reads
 * and removes. `__timestamp` is when the event happened, not when it arrived: requests may
 * overtake each other. `__geo` keeps the location of this server off the event and the profile.
 */
const NO_LOCATION = { __geo: false } as const

const trackBody = (message: TrackMessage) => {
  const { userId, anonymousId } = message.actor
  return {
    type: "track",
    payload: {
      name: message.event,
      ...(userId === null ? {} : { profileId: userId }),
      properties: {
        ...withEnvelope(message),
        ...(userId === null && anonymousId !== null
          ? { __deviceId: anonymousId }
          : {}),
        __timestamp: message.timestamp.toISOString(),
        ...NO_LOCATION,
      },
    },
  }
}

const identifyBody = ({ actor, traits }: IdentifyMessage) => ({
  type: "identify",
  payload: {
    profileId: actor.userId,
    properties: { ...traits, ...NO_LOCATION },
  },
})

const assignGroupBody = ({ actor, groupId }: GroupMessage) => ({
  type: "assign_group",
  payload: { profileId: actor.userId, groupIds: [groupId] },
})

/**
 * Sends events to the OpenPanel HTTP API, from a server.
 *
 * Each request names its account, so one adapter serves every account and concurrent requests do
 * not mix them up. A request is sent once: OpenPanel does not recognise a duplicate, so an event
 * that timed out may or may not have been recorded, and sending it again could count it twice.
 *
 * `page` and `reset` messages are ignored: OpenPanel has no use for a screen view that has no URL,
 * and there is no session to reset.
 */
export const createOpenPanelServerAdapter = (
  options: OpenPanelServerOptions,
): AnalyticsAdapter => {
  const inFlight = new Set<Promise<void>>()

  const report = (error: DeliveryError) => {
    try {
      options.onError(error)
    } catch {
      // A failing error handler must not reach the caller.
    }
  }

  const post = (body: () => object): void | Promise<void> => {
    if (inFlight.size >= MAX_IN_FLIGHT) {
      return report(new DeliveryError("overloaded"))
    }
    const request: Promise<void> = deliver(() => {
      const headers = new Headers(options.headers)
      headers.set("content-type", "application/json")
      headers.set("openpanel-client-id", options.clientId)
      headers.set("openpanel-client-secret", options.clientSecret)
      return {
        url: new URL(`${options.apiUrl.replace(/\/+$/, "")}/track`),
        headers,
        body: JSON.stringify(body()),
      }
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      .catch(report)
      .finally(() => {
        inFlight.delete(request)
      })
    inFlight.add(request)
    // Full: the client keeps its next messages until a request ends.
    if (inFlight.size >= MAX_IN_FLIGHT) return Promise.race(inFlight)
  }

  const flush = async () => {
    await Promise.all(inFlight)
  }

  return defineAdapter({
    name: "openpanel-server",
    track: (message) => post(() => trackBody(message)),
    // An event already names its account, so an identify that carries no trait adds nothing.
    identify: (message) => {
      if (message.actor.userId === null) return
      if (Object.keys(message.traits).length === 0) return
      return post(() => identifyBody(message))
    },
    group: (message) => {
      if (message.actor.userId === null) return
      return post(() => assignGroupBody(message))
    },
    flush,
    shutdown: flush,
  })
}

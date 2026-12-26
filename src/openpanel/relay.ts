import type { AnalyticsAdapter } from "../adapter.js"
import { isUserSampledIn } from "../adapters/user-sampling.js"
import type { Catalog, ConsentStatus } from "../definition.js"
import type { TrackMessage } from "../messages.js"
import { outgoingProperties } from "../outgoing.js"

export interface RelayRequest {
  readonly catalog: Catalog
  /** The server adapter. `null` when no tool is configured: every event is then dropped. */
  readonly adapter: AnalyticsAdapter | null
  /** The parsed JSON body of the request, as it came. */
  readonly body: unknown
  /** The account of the server's own session, `null` for a visitor. Never read it from the body. */
  readonly userId: string | null
  /** The answer of that account, or of that visitor, as the server knows it. */
  readonly consent: ConsentStatus
  /**
   * Share of accounts whose events are forwarded, from 0 to 1; all of them by default. An account
   * is kept whole or dropped whole. Visitors are not sampled. Set it here or with
   * `createUserSamplingAdapter`, not both: the rate would be applied twice.
   */
  readonly accountShare?: number
}

/** `forwarded` when the adapter was handed the event, or why it was dropped. */
export type RelayOutcome =
  | "forwarded"
  | "no_adapter"
  | "malformed"
  | "unknown_event"
  | "wrong_emitter"
  | "version_mismatch"
  | "consent"
  | "account_mismatch"
  | "no_account"
  | "sampled_out"
  | "adapter_failed"

/**
 * The lowest sample rate taken from a browser, as a share of the rate the catalog declares. A count
 * is scaled by the inverse of the rate, so a made-up one close to zero would drown every real event.
 */
const MIN_RATE_SHARE = 0.001

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const messageFrom = (
  request: RelayRequest,
): TrackMessage | Exclude<RelayOutcome, "forwarded"> => {
  const { catalog, body, accountShare = 1 } = request
  if (!isRecord(body) || typeof body.event !== "string") return "malformed"
  const { event, properties = {}, userId: claimed } = body
  if (!isRecord(properties)) return "malformed"

  const kept = outgoingProperties(catalog, event, properties)
  if (kept === null) return "unknown_event"
  const definition = catalog[event]
  if (definition.emitter === "server") return "wrong_emitter"
  // A page loaded before the last deployment may follow another version of the event. Its properties
  // cannot be checked against this one.
  if ((properties.event_version ?? 1) !== definition.version) {
    return "version_mismatch"
  }
  if (request.consent !== "granted") return "consent"

  // An empty id is no account. `null` in the body says that a visitor made the event, possibly just
  // before signing in: it stays a visitor's. Any other claim must be the account of the session.
  const account = request.userId || null
  if (claimed !== undefined && claimed !== null && claimed !== account) {
    return "account_mismatch"
  }
  const userId = claimed === null ? null : account
  if (userId === null && !definition.anonymous) return "no_account"
  if (userId !== null && !isUserSampledIn(userId, accountShare)) {
    return "sampled_out"
  }

  const { event_version: _, sample_rate, ...declared } = kept
  const sampleRate = typeof sample_rate === "number" ? sample_rate : 1
  // An event declared at 0 is switched off: the floor must not fall to 0 with it.
  const lowest = MIN_RATE_SHARE * (definition.sampleRate || 1)
  if (sampleRate < lowest) return "malformed"
  return {
    type: "track",
    id: globalThis.crypto.randomUUID(),
    stableId: false,
    // The clock of the server: the one of a browser can be wrong, or lie.
    timestamp: new Date(),
    source: "web",
    actor: { userId, anonymousId: null },
    event,
    version: definition.version,
    properties: declared,
    sampleRate:
      sampleRate * (userId !== null && accountShare < 1 ? accountShare : 1),
  }
}

/**
 * Takes one request of the web adapter and forwards its event.
 *
 * It trusts nothing from the browser: the event must be one the catalog lets the web emit, its
 * properties are cut down to the declared ones, and the account and its consent come from the
 * server. It never throws or rejects, so the endpoint can answer 204 whatever the outcome.
 */
export const relayWebEvent = async (
  request: RelayRequest,
): Promise<RelayOutcome> => {
  try {
    if (request.adapter === null) return "no_adapter"
    const message = messageFrom(request)
    if (typeof message === "string") return message
    await request.adapter.send(message)
    return "forwarded"
  } catch {
    return "adapter_failed"
  }
}

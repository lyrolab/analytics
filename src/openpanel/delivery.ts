import type { TrackMessage } from "../messages.js"
import type { PropertyValue } from "../schema.js"
import { DeliveryError, type DeliveryFailure } from "./delivery-error.js"

/**
 * Requests that may wait for an answer at once, so a slow instance cannot fill the memory. Events
 * of the server and events the relay forwards each have this many.
 */
export const MAX_IN_FLIGHT = 100

export interface DeliveryRequest {
  readonly url: URL
  readonly headers: Headers
  readonly body: string
  readonly init?: Pick<
    RequestInit,
    "credentials" | "keepalive" | "referrerPolicy"
  >
}

const untilAborted = <T>(
  work: T | Promise<T>,
  signal: AbortSignal,
): Promise<T> =>
  new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("aborted")))
    Promise.resolve(work).then(resolve, reject)
  })

/** Reads the body to its end, so the connection can be used again. The status has already answered. */
const drain = async (response: Response): Promise<void> => {
  try {
    const reader = response.body?.getReader()
    while (reader && !(await reader.read()).done);
  } catch {
    // A body that breaks or stalls does not change what the status said.
  }
}

/**
 * Sends one POST request, once. `prepare` returns `null` when there is nothing left to send. The
 * timeout covers everything, `prepare` and the response body included.
 *
 * Rejects with a `DeliveryError` and nothing else.
 */
export const deliver = async (
  prepare: () => DeliveryRequest | null | Promise<DeliveryRequest | null>,
  timeoutMs: number,
): Promise<void> => {
  const controller = new AbortController()
  const { signal } = controller
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const failure = (reason: DeliveryFailure) =>
    new DeliveryError(signal.aborted ? "timeout" : reason)
  try {
    let request: DeliveryRequest | null
    try {
      request = await untilAborted(prepare(), signal)
    } catch {
      throw failure("invalid_request")
    }
    if (request === null) return

    let response: Response
    try {
      response = await fetch(request.url, {
        ...request.init,
        method: "POST",
        headers: request.headers,
        body: request.body,
        redirect: "error",
        signal,
      })
    } catch {
      throw failure("network")
    }
    await drain(response)
    if (!response.ok) throw new DeliveryError("rejected", response.status)
  } finally {
    clearTimeout(timer)
  }
}

/** The declared properties of an event, with its version above 1 and its sample rate below 1. */
export const withEnvelope = (
  message: TrackMessage,
): Record<string, PropertyValue> => ({
  ...message.properties,
  ...(message.version > 1 ? { event_version: message.version } : {}),
  ...(message.sampleRate < 1 ? { sample_rate: message.sampleRate } : {}),
})

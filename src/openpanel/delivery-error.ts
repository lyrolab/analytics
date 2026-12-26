/**
 * - `timeout`: no answer in time. The request may still have been recorded.
 * - `network`: no answer at all, or a redirect, which is never followed.
 * - `rejected`: an answer outside 200 to 299. See `status`.
 * - `invalid_request`: the request could not be built, for example from a malformed URL or header.
 * - `overloaded`: too many relayed events were already waiting for an answer, so this one was not sent.
 */
export type DeliveryFailure =
  | "timeout"
  | "network"
  | "rejected"
  | "invalid_request"
  | "overloaded"

/**
 * Why a message was not delivered. It never holds the error it stands for: the text of an invalid
 * header error, for one, can quote a credential.
 */
export class DeliveryError extends Error {
  override readonly name = "DeliveryError"

  constructor(
    readonly reason: DeliveryFailure,
    /** The HTTP status, for `rejected`. */
    readonly status: number | null = null,
  ) {
    super(
      status === null
        ? `Analytics delivery failed: ${reason}`
        : `Analytics delivery failed: ${reason} (HTTP ${status})`,
    )
  }
}

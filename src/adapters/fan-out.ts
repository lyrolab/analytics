import type { AnalyticsAdapter } from "../adapter.js"
import type { AnalyticsMessage } from "../messages.js"

export interface FanOutOptions {
  /** Called when one tool fails. The other tools still get the message. */
  readonly onError?: (error: unknown, adapterName: string) => void
}

/**
 * Sends every message to several tools, for example while moving from one tool to another.
 *
 * Tools are independent: one that throws or rejects does not keep the message from the others,
 * and its failure goes to `onError`, not to the caller.
 *
 * The caller therefore never learns that one tool refused an identify or a reset. This adapter
 * keeps the caller's rule for that tool: it gets no other message until it took the identity
 * message it missed, which is tried again first. A visitor is never recorded under the account
 * that tool still holds, nor an account under the one before it.
 *
 * A consent update is the exception: every tool gets it at once, with nothing tried again before
 * it. A withdrawal also stops what this adapter still held back for a tool behind such a retry.
 */
export const createFanOutAdapter = (
  adapters: readonly AnalyticsAdapter[],
  options: FanOutOptions = {},
): AnalyticsAdapter => {
  // Stays synchronous when every tool is: the client then keeps sending in the same tick.
  const each = (
    run: (adapter: AnalyticsAdapter) => void | Promise<void>,
  ): void | Promise<void> => {
    const waiting: Promise<void>[] = []
    for (const adapter of adapters) {
      try {
        const result = run(adapter)
        if (result && typeof result.then === "function") {
          waiting.push(
            result.then(undefined, (error: unknown) =>
              options.onError?.(error, adapter.name),
            ),
          )
        }
      } catch (error) {
        options.onError?.(error, adapter.name)
      }
    }
    if (waiting.length > 0) return Promise.all(waiting).then(() => undefined)
  }

  /** The identity messages a tool did not take yet: a reset, an identify, or one then the other. */
  const owed = new Map<AnalyticsAdapter, readonly AnalyticsMessage[]>()

  const taken = (adapter: AnalyticsAdapter, message: AnalyticsMessage) => {
    const left = (owed.get(adapter) ?? []).filter((other) => other !== message)
    if (left.length > 0) owed.set(adapter, left)
    else owed.delete(adapter)
  }

  /** Goes up at each withdrawal of consent: what waits behind a retry then stays here. */
  let withdrawals = 0

  /** In order, and stops at the first one the tool refuses. */
  const deliver = (
    adapter: AnalyticsAdapter,
    messages: readonly AnalyticsMessage[],
    start = 0,
    since = withdrawals,
  ): void | Promise<void> => {
    for (let index = start; index < messages.length; index += 1) {
      // Consent was withdrawn while the tool was taking an earlier message.
      if (since !== withdrawals) return
      const message = messages[index]
      const result = adapter.send(message)
      if (result && typeof result.then === "function") {
        return result.then(() => {
          taken(adapter, message)
          return deliver(adapter, messages, index + 1, since)
        })
      }
      taken(adapter, message)
    }
  }

  const sendTo = (
    adapter: AnalyticsAdapter,
    message: AnalyticsMessage,
  ): void | Promise<void> => {
    if (message.type === "consent") return adapter.send(message)
    const missed = owed.get(adapter) ?? []
    if (message.type === "reset") {
      owed.set(adapter, [message])
      return deliver(adapter, [message])
    }
    if (message.type === "identify") {
      const identity = [
        ...missed.filter((other) => other.type === "reset"),
        message,
      ]
      owed.set(adapter, identity)
      return deliver(adapter, identity)
    }
    return deliver(adapter, [...missed, message])
  }

  return {
    name: adapters.map((adapter) => adapter.name).join("+"),
    send: (message) => {
      if (message.type === "consent" && message.consent.analytics !== "granted")
        withdrawals += 1
      return each((adapter) => sendTo(adapter, message))
    },
    flush: () => each((adapter) => adapter.flush?.()),
    shutdown: () => each((adapter) => adapter.shutdown?.()),
  }
}

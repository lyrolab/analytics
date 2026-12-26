import type { AnalyticsAdapter } from "../adapter.js"
import type { AnalyticsMessage } from "../messages.js"

export interface BatchingOptions {
  readonly name: string
  /** Sends one batch, in order. A rejection puts the batch back once. */
  readonly deliver: (
    messages: readonly AnalyticsMessage[],
  ) => void | Promise<void>
  /** A batch leaves as soon as it holds this many messages. */
  readonly maxBatchSize?: number
  /** A batch that is not full leaves after this delay. */
  readonly flushIntervalMs?: number
  /** Messages kept while the tool is slow or down. The oldest are dropped past it. */
  readonly maxQueueSize?: number
  readonly onError?: (error: unknown) => void
  readonly shutdown?: () => void | Promise<void>
}

const DEFAULTS = { maxBatchSize: 20, flushIntervalMs: 5000, maxQueueSize: 1000 }

/**
 * Turns a function that sends a batch into an adapter, for a tool whose API takes many events
 * in one request. Batching is a transport concern, so it lives here and not in the client: an
 * adapter over an SDK that already batches does not need it.
 *
 * A withdrawal of consent empties what waits here, and a batch that failed before it is not
 * sent a second time. The update itself is delivered like any message.
 */
export const createBatchingAdapter = (
  options: BatchingOptions,
): AnalyticsAdapter => {
  const maxBatchSize = options.maxBatchSize ?? DEFAULTS.maxBatchSize
  const flushIntervalMs = options.flushIntervalMs ?? DEFAULTS.flushIntervalMs
  const maxQueueSize = options.maxQueueSize ?? DEFAULTS.maxQueueSize

  let queue: AnalyticsMessage[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let draining: Promise<void> | null = null
  /** Goes up at each withdrawal of consent: a batch taken before it is not sent a second time. */
  let withdrawals = 0

  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  const drain = async (): Promise<void> => {
    stopTimer()
    while (queue.length > 0) {
      const batch = queue.slice(0, maxBatchSize)
      queue = queue.slice(batch.length)
      const since = withdrawals
      try {
        await options.deliver(batch)
      } catch {
        if (since !== withdrawals) continue
        try {
          await options.deliver(batch)
        } catch (error) {
          // Dropped after one retry: analytics never grows without bound.
          options.onError?.(error)
        }
      }
    }
  }

  const flush = (): Promise<void> => {
    draining ??= drain().finally(() => {
      draining = null
      if (queue.length > 0) schedule()
    })
    return draining
  }

  const schedule = () => {
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, flushIntervalMs)
    // A waiting batch must not keep a server process alive.
    ;(timer as { unref?: () => void }).unref?.()
  }

  return {
    name: options.name,
    send: (message) => {
      if (
        message.type === "consent" &&
        message.consent.analytics !== "granted"
      ) {
        // What has not left stays here. The update itself goes to the tool.
        withdrawals += 1
        queue = []
      }
      queue.push(message)
      if (queue.length > maxQueueSize) queue.shift()
      if (queue.length >= maxBatchSize) void flush()
      else schedule()
    },
    flush,
    shutdown: async () => {
      await flush()
      await options.shutdown?.()
    },
  }
}

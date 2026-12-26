import type { AnalyticsAdapter } from "../adapter.js"
import { hashToUnit } from "../sampling.js"

/**
 * True for the same share of accounts wherever it runs. The web app and the server call it with
 * the same id and the same rate, so an account is kept by both or by neither.
 */
export const isUserSampledIn = (userId: string, rate: number): boolean => {
  if (rate >= 1) return true
  if (rate <= 0) return false
  return hashToUnit(`user:${userId}`) < rate
}

/**
 * Keeps a fixed share of accounts for one tool, to cap what a tool billed per event costs.
 *
 * An account is kept whole or dropped whole, so funnels and retention stay true for the kept
 * share. A kept event carries the rate in `sampleRate`, so counts can be scaled back up. A
 * message with no account (a visitor) is not sampled: there is no stable id to decide on. Nor is
 * a consent update: the tool may have started for an account before this one, and must hear a
 * withdrawal whoever is signed in.
 */
export const createUserSamplingAdapter = (
  adapter: AnalyticsAdapter,
  rate: number,
): AnalyticsAdapter => {
  if (rate >= 1) return adapter
  return {
    name: adapter.name,
    send: (message) => {
      const { userId } = message.actor
      if (userId === null || message.type === "consent")
        return adapter.send(message)
      if (!isUserSampledIn(userId, rate)) return
      return adapter.send(
        message.type === "track"
          ? { ...message, sampleRate: message.sampleRate * rate }
          : message,
      )
    },
    flush: adapter.flush && (() => adapter.flush?.()),
    shutdown: adapter.shutdown && (() => adapter.shutdown?.()),
  }
}

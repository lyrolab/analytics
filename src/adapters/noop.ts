import type { AnalyticsAdapter } from "../adapter.js"

/** Accepts every message and sends nothing. For an environment with no analytics tool. */
export const createNoopAdapter = (): AnalyticsAdapter => ({
  name: "noop",
  send: () => undefined,
})

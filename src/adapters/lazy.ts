import type { AnalyticsAdapter } from "../adapter.js"

/**
 * Builds a tool on the first message it has to take, and not before.
 *
 * For a tool behind a filter, such as a share of the accounts: its SDK then never starts for an
 * account it receives nothing from. `create` returns `null` when the tool has no settings, and
 * the messages are then dropped. A `create` that throws is tried again on the next message.
 */
export const createLazyAdapter = (
  name: string,
  create: () => AnalyticsAdapter | null,
): AnalyticsAdapter => {
  // `undefined` until the first try, `null` once the tool turned out to have no settings.
  let adapter: AnalyticsAdapter | null | undefined
  return {
    name,
    send: (message) => {
      if (adapter === undefined) {
        // A tool that never started holds no account to clear and no consent to update.
        if (message.type === "reset" || message.type === "consent") return
        adapter = create()
      }
      return adapter?.send(message)
    },
    flush: () => adapter?.flush?.(),
    shutdown: () => adapter?.shutdown?.(),
  }
}

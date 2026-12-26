import { defineAdapter, type AnalyticsAdapter } from "../adapter.js"

export interface ConsoleAdapterOptions {
  /** Where lines go. The console by default. */
  readonly log?: (line: string, detail?: unknown) => void
}

/** Prints each message, for local development. Nothing leaves the machine. */
export const createConsoleAdapter = (
  options: ConsoleAdapterOptions = {},
): AnalyticsAdapter => {
  const log =
    options.log ??
    ((line: string, detail?: unknown) =>
      detail === undefined ? console.log(line) : console.log(line, detail))
  const who = (userId: string | null) => userId ?? "visitor"
  return defineAdapter({
    name: "console",
    track: (message) =>
      log(
        `[analytics] track ${message.event} v${message.version} (${who(message.actor.userId)})`,
        message.properties,
      ),
    identify: (message) =>
      log(`[analytics] identify ${who(message.actor.userId)}`, message.traits),
    page: (message) =>
      log(`[analytics] page ${message.name}`, message.properties),
    group: (message) =>
      log(
        `[analytics] group ${message.groupType} ${message.groupId}`,
        message.traits,
      ),
    reset: () => log("[analytics] reset"),
    consent: (message) =>
      log(`[analytics] consent ${message.consent.analytics}`),
  })
}

import type { AnalyticsEvent } from "./events.js"
import type { Message, Provider } from "./messages.js"

/** Keeps messages in memory for tests. */
export interface TestProvider extends Provider {
  /** The events reported so far, equal to what their creators return. */
  readonly events: AnalyticsEvent[]
  readonly messages: Message[]
}

export function createTestProvider(): TestProvider {
  const messages: Message[] = []
  return {
    messages,
    get events() {
      return messages.flatMap((message) =>
        message.type === "track" ? [message.event] : [],
      )
    },
    send(message) {
      messages.push(message)
    },
  }
}

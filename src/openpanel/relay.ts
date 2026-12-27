import { usableHeaders } from "./headers.js"

/** What the relay reads from a request. An Express request fits as it is. */
export interface RelayRequest {
  body: unknown
  headers: Record<string, string | string[] | undefined>
  /** The address of the visitor. */
  ip?: string
}

// What OpenPanel reads to authorise a browser, to know its device and to tell people from robots.
const FORWARDED = [
  "openpanel-client-id",
  "openpanel-sdk-name",
  "openpanel-sdk-version",
  "origin",
  "user-agent",
  "accept-language",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
]
const CLIENT_ID = "openpanel-client-id"
const ATTEMPTS = 3
const RETRY_AFTER_MS = 500
const TIMEOUT_MS = 10_000

const wait = (delay: number) =>
  new Promise((resolve) => setTimeout(resolve, delay))

/**
 * Forwards what browsers send to an OpenPanel they cannot reach, with the visitor's
 * address and browser headers. Retries, never throws and adds no secret but your `headers`.
 */
export function openPanelRelay(options: {
  apiUrl: string
  /**
   * The only client the relay sends for, whatever the visitor asks. Without it, a visitor chooses
   * the project they write to. Given but empty, nothing is sent.
   */
  clientId?: string
  /** Added to every request, over those of the visitor. For a proxy in front of OpenPanel. */
  headers?: Record<string, string>
}): (request: RelayRequest) => Promise<void> {
  const { apiUrl, headers: configured } = options
  const added = usableHeaders(configured ?? {})
  // An environment variable that is not set must not open the relay to every client.
  if ("clientId" in options) {
    const own = usableHeaders({ [CLIENT_ID]: options.clientId ?? "" })
    const clientId = own.get(CLIENT_ID)
    if (!clientId) {
      console.error(
        "[analytics] The relay sends nothing: its client id is missing or not valid.",
      )
      return async () => {}
    }
    added.set(CLIENT_ID, clientId)
  }
  // Even one that is left out is not the visitor's to set.
  const reserved = Object.keys(configured ?? {}).map((name) =>
    name.toLowerCase(),
  )
  const fromVisitor = FORWARDED.filter((name) => !reserved.includes(name))
  return async ({ body, headers, ip }) => {
    const forwarded = new Headers({ "content-type": "application/json" })
    for (const name of fromVisitor) {
      const value = headers[name]
      if (value) forwarded.set(name, String(value))
    }
    if (ip) forwarded.set("openpanel-client-ip", ip)
    added.forEach((value, name) => forwarded.set(name, value))
    const content = typeof body === "string" ? body : JSON.stringify(body)

    for (let attempt = 1; ; attempt += 1) {
      let failure: unknown
      try {
        const response = await fetch(`${apiUrl}/track`, {
          method: "POST",
          headers: forwarded,
          body: content,
          // A login page must neither receive the headers nor pass for OpenPanel.
          redirect: configured ? "manual" : "follow",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        await response.body?.cancel()
        if (response.ok) return
        failure = `OpenPanel answered ${response.status}.`
        if (response.status < 500 && response.status !== 429) attempt = ATTEMPTS
      } catch (error) {
        failure = error
      }
      if (attempt >= ATTEMPTS) {
        console.error("[analytics] An event was not relayed.", failure)
        return
      }
      await wait(RETRY_AFTER_MS * attempt)
    }
  }
}

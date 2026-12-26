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
const ATTEMPTS = 3
const RETRY_AFTER_MS = 500
const TIMEOUT_MS = 10_000

const wait = (delay: number) =>
  new Promise((resolve) => setTimeout(resolve, delay))

/**
 * Forwards what browsers send to an OpenPanel they cannot reach, with the visitor's
 * address and browser headers. Retries, never throws and never adds a secret.
 */
export function openPanelRelay({
  apiUrl,
}: {
  apiUrl: string
}): (request: RelayRequest) => Promise<void> {
  return async ({ body, headers, ip }) => {
    const forwarded = new Headers({ "content-type": "application/json" })
    for (const name of FORWARDED) {
      const value = headers[name]
      if (value) forwarded.set(name, String(value))
    }
    if (ip) forwarded.set("openpanel-client-ip", ip)
    const content = typeof body === "string" ? body : JSON.stringify(body)

    for (let attempt = 1; ; attempt += 1) {
      let failure: unknown
      try {
        const response = await fetch(`${apiUrl}/track`, {
          method: "POST",
          headers: forwarded,
          body: content,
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

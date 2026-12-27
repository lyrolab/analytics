import type { TrackHandlerPayload } from "@openpanel/sdk"
import { usableHeaders } from "./headers.js"

export interface ClientOptions {
  clientId: string
  clientSecret?: string
  apiUrl?: string
  headers?: Record<string, string>
  userAgent?: () => Promise<string | null>
}

const CLOUD = "https://api.openpanel.dev"
// What OpenPanel's own SDK says of itself.
const SDK = { name: "node", version: "1.4.0" }
const RETRIES = 3
const RETRY_AFTER_MS = 500

const wait = (delay: number) =>
  new Promise((resolve) => setTimeout(resolve, delay))

/**
 * Sends what OpenPanel's own SDK sends, which does not tell a refusal from an empty answer.
 * Retries and never throws.
 */
export function createClient({
  clientId,
  clientSecret,
  apiUrl,
  headers: configured,
  userAgent,
}: ClientOptions): (payload: TrackHandlerPayload) => Promise<void> {
  const added = configured && usableHeaders(configured)
  let headers: Promise<Headers> | undefined
  let isRefusalLogged = false

  const prepare = async () => {
    const prepared = usableHeaders({
      "content-type": "application/json",
      "openpanel-client-id": clientId,
      ...(clientSecret && { "openpanel-client-secret": clientSecret }),
      "openpanel-sdk-name": SDK.name,
      "openpanel-sdk-version": SDK.version,
    })
    try {
      const agent = await userAgent?.()
      if (agent) prepared.set("user-agent", agent)
    } catch {
      // It is sent without.
    }
    added?.forEach((value, name) => prepared.set(name, value))
    return prepared
  }

  return async (payload) => {
    const request: RequestInit = {
      method: "POST",
      headers: await (headers ??= prepare()),
      body: JSON.stringify(payload),
      keepalive: true,
      // The login page of a proxy must not receive the headers.
      redirect: added ? "manual" : "follow",
    }
    for (let retry = 1; ; retry += 1) {
      let failure: unknown
      try {
        const response = await fetch(`${apiUrl || CLOUD}/track`, request)
        const answer = await response.text().catch(() => "")
        if (response.ok) {
          // A login page or the app itself can answer 200 too. It throws here.
          if (answer) JSON.parse(answer)
          return
        }
        if (response.status === 401) {
          if (!isRefusalLogged)
            console.error(
              "[analytics] OpenPanel refused an event (401), and may refuse them all. Check the client id, the client secret and, for a browser, that the project allows its domain. Revenue needs the secret. This is only logged once.",
            )
          isRefusalLogged = true
          return
        }
        failure = `OpenPanel answered ${response.status}.`
      } catch (error) {
        failure = error
      }
      if (retry > RETRIES) {
        console.error("[analytics] An event was not sent.", failure)
        return
      }
      await wait(RETRY_AFTER_MS * 2 ** (retry - 1))
    }
  }
}

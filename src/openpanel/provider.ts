import { OpenPanel, type TrackHandlerPayload } from "@openpanel/sdk"
import type { Message, Page, Provider, User } from "../messages.js"
import { usableHeaders } from "./headers.js"
import { withoutSecrets } from "./page-address.js"

export interface OpenPanelOptions {
  clientId: string
  /** Servers only. OpenPanel requires it for revenue. */
  clientSecret?: string
  /** The address of a self-hosted API or of a relay. Defaults to OpenPanel's cloud. */
  apiUrl?: string
  /** Servers only: what a browser is given is public. Added to every request, for a proxy in front of OpenPanel. */
  headers?: Record<string, string>
  /** A random id the app stores on the device, to recognise a visitor from one day to the next. */
  deviceId?: () => string | undefined
  /** Required in a native app: without it OpenPanel takes the phone for a server and opens no session. */
  userAgent?: () => Promise<string | null>
}

// OpenPanel opens no session for an old event, so a time is only sent for one that waited.
const NOTICEABLE_WAIT_MS = 5_000
// OpenPanel refuses a whole profile for one field it finds invalid. This is its own rule for emails.
const EMAIL =
  /^(?!\.)(?!.*\.\.)([\w'+\-.]*)[\w+-]@([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i
const ADDRESS = /^https?:\/\/\S+$/i

const pageProperties = ({ route, url, title, referrer }: Page) => ({
  __path: withoutSecrets(url ?? route),
  ...(title ? { __title: title } : {}),
  ...(referrer ? { __referrer: withoutSecrets(referrer) } : {}),
})

const profile = ({ id, email, avatar, properties, ...names }: User) => ({
  profileId: id,
  ...names,
  ...(email && EMAIL.test(email) ? { email } : {}),
  ...(avatar && ADDRESS.test(avatar) ? { avatar } : {}),
  ...(properties ? { properties: { ...properties } } : {}),
})

const identifyPayloads = (
  user: User,
  groupIds: string[],
): TrackHandlerPayload[] => {
  const payload = profile(user)
  const payloads: TrackHandlerPayload[] = []
  if (Object.keys(payload).length > 1)
    payloads.push({ type: "identify", payload })
  if (groupIds.length > 0)
    payloads.push({
      type: "assign_group",
      payload: { groupIds, profileId: user.id },
    })
  return payloads
}

const toPayloads = (
  message: Message,
  deviceId: string | undefined,
): TrackHandlerPayload[] => {
  if (message.type === "identify")
    return identifyPayloads(message.user, message.groupIds)
  if (message.type === "group") {
    const { properties, ...group } = message.group
    return [
      {
        type: "group",
        payload: {
          ...group,
          ...(properties && { properties: { ...properties } }),
        },
      },
    ]
  }

  const waited =
    Math.abs(Date.now() - message.timestamp.getTime()) > NOTICEABLE_WAIT_MS
  const event = (name: string, properties: object): TrackHandlerPayload => ({
    type: "track",
    payload: {
      name,
      properties: {
        ...properties,
        ...(message.page && pageProperties(message.page)),
        ...(waited && { __timestamp: message.timestamp.toISOString() }),
        ...(deviceId && { __deviceId: deviceId }),
      },
      ...(message.userId && { profileId: message.userId }),
      ...(message.groupIds.length > 0 && { groups: message.groupIds }),
    },
  })

  if (message.type === "page")
    return [
      event("screen_view", {
        ...message.properties,
        route: message.page.route,
      }),
    ]
  const { event: tracked, revenue } = message
  const payloads = [event(tracked.name, tracked.properties)]
  if (revenue !== undefined) {
    if (Number.isInteger(revenue) && revenue > 0)
      payloads.push(
        event("revenue", { ...tracked.properties, __revenue: revenue }),
      )
    else
      console.error(
        `[analytics] The revenue of "${tracked.name}" is not a positive integer: ${revenue}.`,
      )
  }
  return payloads
}

const addHeaders = ({ api }: OpenPanel, headers: Headers) => {
  // The client tells names apart by their case, and this is the only one it capitalises.
  headers.forEach((value, name) =>
    api.addHeader(name === "content-type" ? "Content-Type" : name, value),
  )
  // A login page must not receive the headers.
  const send = api.fetch.bind(api)
  api.fetch = (path, data, options) =>
    send(path, data, { ...options, redirect: "manual" })
}

/** Sends to OpenPanel. Works in a browser, in React Native and on a server. */
export function openPanel({
  deviceId,
  userAgent,
  headers,
  ...options
}: OpenPanelOptions): Provider {
  const added = headers && usableHeaders(headers)
  let client: OpenPanel | undefined

  const start = () => {
    const started = new OpenPanel(options)
    if (userAgent)
      started.api.addHeader(
        "user-agent",
        userAgent().catch(() => null),
      )
    if (added) addHeaders(started, added)
    return started
  }

  return {
    async send(message) {
      const openPanelClient = (client ??= start())
      await Promise.all(
        toPayloads(message, deviceId?.()).map((payload) =>
          openPanelClient.send(payload),
        ),
      )
    },
  }
}

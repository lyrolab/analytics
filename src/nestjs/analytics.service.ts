import type { OnApplicationShutdown } from "@nestjs/common"
import { AsyncLocalStorage } from "node:async_hooks"
import {
  type Analytics,
  createAnalytics,
  type TrackContext,
  type TrackOptions,
} from "../analytics.js"
import type { AnalyticsEvent } from "../events.js"
import type { AnalyticsOptions, Identity } from "../messages.js"

export interface AnalyticsModuleOptions extends AnalyticsOptions {
  /**
   * Who an HTTP request comes from. Read when an event is reported, so after the guards.
   * Give `request` the type it has in the app.
   */
  // A method, whose parameter can be narrowed where a function property's cannot.
  context?(request: unknown): TrackContext
}

// A provider that does not answer must not keep the app from stopping.
const SHUTDOWN_MS = 5_000

/** The HTTP request being handled. */
export const currentRequest = new AsyncLocalStorage<unknown>()

/** During an HTTP request, events are about its user unless `options` says otherwise. */
export class AnalyticsService implements Analytics, OnApplicationShutdown {
  private readonly analytics: Analytics

  constructor(private readonly options: AnalyticsModuleOptions) {
    this.analytics = createAnalytics(options)
  }

  track(event: AnalyticsEvent, options: TrackOptions = {}): void {
    // Someone else than the user of the request does not have their groups either.
    const { userId, groupIds } =
      options.userId === undefined ? this.requestContext() : options
    this.analytics.track(event, {
      ...options,
      userId,
      groupIds: options.groupIds ?? groupIds,
    })
  }

  identify(identity: Identity): void {
    this.analytics.identify(identity)
  }

  flush(): Promise<void> {
    return this.analytics.flush()
  }

  async onApplicationShutdown(): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    const tooLong = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SHUTDOWN_MS)
    })
    await Promise.race([this.flush(), tooLong])
    clearTimeout(timer)
  }

  private requestContext(): TrackContext {
    const request = currentRequest.getStore()
    if (!request || !this.options.context) return {}
    try {
      return this.options.context(request)
    } catch (error) {
      console.error("[analytics] The context of a request failed.", error)
      return {}
    }
  }
}

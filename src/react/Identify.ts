import { type ReactNode, useContext, useInsertionEffect, useState } from "react"
import type { Identity } from "../messages.js"
import { VisitorContext } from "./AnalyticsProvider.js"

export interface IdentifyProps extends Identity {
  /**
   * `true` while the user or the groups are loading: events wait for them.
   * A user given meanwhile, such as that of a cached session, is only used once it is confirmed.
   * If the person leaves first, the events are sent without a user, unless it was known before.
   */
  pending?: boolean
}

/**
 * Says who the events are about for as long as it is mounted. Renders nothing.
 * Several can be mounted: the latest `user` wins and `groups` add up.
 */
export function Identify({ user, groups, pending }: IdentifyProps): ReactNode {
  const visitor = useContext(VisitorContext)
  const [source] = useState(() => ({}))
  // Insertion effects run before those that report, and are not undone when a `Suspense` hides the tree.
  useInsertionEffect(() => {
    visitor?.identify(source, { user, groups, pending })
  })
  useInsertionEffect(() => () => visitor?.withdraw(source), [visitor, source])
  return null
}

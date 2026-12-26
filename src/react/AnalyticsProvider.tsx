import {
  createContext,
  type ReactNode,
  useEffect,
  useInsertionEffect,
  useState,
} from "react"
import type { AnalyticsOptions } from "../messages.js"
import { type Consent, Visitor } from "./visitor.js"

export const VisitorContext = createContext<Visitor | null>(null)

export interface AnalyticsProviderProps extends AnalyticsOptions {
  /** Has no default: every app states its choice. */
  consent: Consent
  children?: ReactNode
}

/** Goes once around the app. Keeps the first `provider` it gets. Sends nothing while rendering on a server. */
export function AnalyticsProvider({
  provider,
  beforeSend,
  consent,
  children,
}: AnalyticsProviderProps): ReactNode {
  const [visitor] = useState(() => new Visitor())
  // Before the effects of every component below, whose first events need these.
  useInsertionEffect(() => {
    visitor.configure({ provider, beforeSend, consent })
  }, [visitor, provider, beforeSend, consent])
  useEffect(() => visitor.listen(), [visitor])
  return (
    <VisitorContext.Provider value={visitor}>
      {children}
    </VisitorContext.Provider>
  )
}

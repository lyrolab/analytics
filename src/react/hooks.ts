import {
  type RefCallback,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import type { AnalyticsEvent } from "../events.js"
import { VisitorContext } from "./AnalyticsProvider.js"
import { Sighting } from "./visitor.js"

const ignore = () => {}
// React 18 warns about layout effects on a server, where none of them run anyway.
const useCommitEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect

/** Returns the function that reports an event. It never changes and never throws. */
export function useTrack(): (event: AnalyticsEvent) => void {
  return useContext(VisitorContext)?.track ?? ignore
}

/**
 * Reports `event` once, when the component appears. `null` waits, and starts over:
 * the next event is reported. So does a new page, if the event is a different one.
 */
export function useTrackView(event: AnalyticsEvent | null): void {
  const visitor = useContext(VisitorContext)
  const [sighting] = useState(() => new Sighting())
  useEffect(() => {
    if (visitor) sighting.update(visitor, event)
  })
}

// Close enough together to notice half a screen of an element fifty screens tall.
const THRESHOLDS = Array.from({ length: 101 }, (_, index) => index / 100)

const isMostlyVisible = ({
  isIntersecting,
  intersectionRatio,
  intersectionRect,
  rootBounds,
}: IntersectionObserverEntry) =>
  isIntersecting &&
  (intersectionRatio >= 0.5 ||
    intersectionRect.height >= (rootBounds?.height ?? innerHeight) / 2)

/**
 * Same as {@link useTrackView}, once half of the element, or half a screen of it,
 * has been scrolled into view. Web only.
 */
export function useTrackVisible(
  event: AnalyticsEvent | null,
): RefCallback<Element> {
  const visitor = useContext(VisitorContext)
  const [sighting] = useState(() => new Sighting())
  const observer = useRef<IntersectionObserver | null>(null)
  const element = useRef<Element | null>(null)
  const isVisible = useRef(false)
  const visit = useRef(visitor?.visit)
  const look = useRef(ignore)

  useEffect(() => {
    look.current = () => {
      if (visitor && (isVisible.current || !event))
        sighting.update(visitor, event)
    }
    // The new page may have scrolled since: observing again tells where the element is now.
    if (visit.current !== visitor?.visit) {
      visit.current = visitor?.visit
      isVisible.current = false
      if (element.current) {
        observer.current?.unobserve(element.current)
        observer.current?.observe(element.current)
      }
    }
    look.current()
  })

  // Called with `null` when the element goes, which React 18 and 19 both do for a ref without a cleanup.
  return useCallback((attached: Element | null) => {
    observer.current?.disconnect()
    observer.current = null
    element.current = attached
    isVisible.current = false
    if (!attached || typeof IntersectionObserver === "undefined") return
    observer.current = new IntersectionObserver(
      (entries) => {
        isVisible.current = isMostlyVisible(entries.at(-1)!)
        look.current()
      },
      { threshold: THRESHOLDS },
    )
    observer.current.observe(attached)
  }, [])
}

/**
 * Reports a page when its route or its path changes. `null` waits. Used once, by the component
 * that connects a router and renders whenever its location changes. TanStack Router and Expo Router
 * have theirs in `@lyrolab/analytics/tanstack-router` and `@lyrolab/analytics/expo-router`.
 */
export function usePageView(
  page: {
    /** The route as written in the router: `/products/:productId`. */
    route: string
    /** The path of the page, when it is not the browser's address. */
    url?: string
    /** `true` while it may still redirect. Its report waits, and is dropped if it does. */
    isLoading?: boolean
  } | null,
): void {
  const visitor = useContext(VisitorContext)
  // Before the events that the components of the new page report from their effects.
  useCommitEffect(() => {
    if (page) visitor?.open(page)
  })
}

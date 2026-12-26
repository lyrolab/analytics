import { usePathname, useSegments } from "expo-router"
import type { ReactNode } from "react"
import { usePageView } from "../react/index.js"

const NOT_FOUND = "+not-found"
const isGroup = (segment: string) => /^\(.*\)$/.test(segment)

/** Reports every screen of an Expo Router app. Goes once in the root layout, before the navigator. */
export function PageViews(): ReactNode {
  const segments: string[] = useSegments()
  const route = `/${segments.filter((segment) => !isGroup(segment)).join("/")}`
  const isNotFound = segments.at(-1) === NOT_FOUND
  usePageView({ route: isNotFound ? "*" : route, url: usePathname() })
  return null
}

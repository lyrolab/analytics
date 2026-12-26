import {
  type AnyRouteMatch,
  type AnyRouter,
  type RouterState,
  useRouterState,
} from "@tanstack/react-router"
import type { ReactNode } from "react"
import { usePageView } from "../react/index.js"

/** The router does not declare what tells an address without a route, and has renamed it once. */
interface Match extends AnyRouteMatch {
  globalNotFound?: boolean
  _notFound?: boolean
}

const isNotFound = (match: Match) =>
  match.globalNotFound === true || match._notFound === true

/** Routes match whatever the case, and the router decodes only one of the two paths compared here. */
const normalize = (path: string) => {
  const trimmed = path.replace(/\/+$/, "")
  try {
    return decodeURIComponent(trimmed).toLowerCase()
  } catch {
    return trimmed.toLowerCase()
  }
}

/** `null` on the way to a page. */
const routeOf = ({
  matches,
  location,
  status,
}: RouterState<AnyRouter["routeTree"]>): string | null => {
  const match = matches.at(-1)
  if (!match) return null
  // The location changes first, the matches in the same commit as the page they render.
  const hasArrived = normalize(match.pathname) === normalize(location.pathname)
  if (status === "pending" && !hasArrived) return null
  // Without a route for the address, the matches stop at the part of it that has one.
  if (!hasArrived && matches.some(isNotFound)) return "*"
  return match.fullPath.replace(/\/+$/, "") || "/"
}

/** A loader may still redirect, while the layouts above it are already there. */
const isLoadingOf = ({
  matches,
  status,
}: RouterState<AnyRouter["routeTree"]>): boolean =>
  status === "pending" && matches.some((match) => match.status === "pending")

/** Reports every page of a TanStack Router app. Goes once in the root route, before `<Outlet />`. */
export function PageViews(): ReactNode {
  const route = useRouterState<AnyRouter, string | null>({ select: routeOf })
  const url = useRouterState<AnyRouter, string>({
    select: ({ location }) => location.publicHref ?? location.href,
  })
  const isLoading = useRouterState<AnyRouter, boolean>({ select: isLoadingOf })
  usePageView(route === null ? null : { route, url, isLoading })
  return null
}

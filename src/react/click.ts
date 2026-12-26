import type { AnalyticsEvent } from "../events.js"

const NAME = "data-track-click"
const PROPERTIES = "data-track-properties"

/** Attributes to spread on an element. */
export interface TrackClickAttributes {
  "data-track-click"?: string
  "data-track-properties"?: string
}

/**
 * Reports `event` when the element is clicked, or activated from the keyboard:
 * `<button {...trackClick(addedToCart({ product_id }))} onClick={add}>`. Web only.
 *
 * Between nested elements, the innermost one counts. A disabled element does not.
 */
export function trackClick({
  name,
  properties,
}: AnalyticsEvent): TrackClickAttributes {
  try {
    const content = JSON.stringify(properties)
    return {
      [NAME]: name,
      ...(content === "{}" ? {} : { [PROPERTIES]: content }),
    }
  } catch (error) {
    console.error(`[analytics] "${name}" cannot be written as JSON.`, error)
    return {}
  }
}

const DISABLED =
  "button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled='true']"

/** A click on a label is followed by a click on its control. Only the second one counts. */
const isRepeated = (path: Element[], tracked: Element): boolean => {
  for (const element of path) {
    // A link or a button inside a label acts on its own.
    if (element.matches("a, button, input, select, textarea")) return false
    if (element.matches("label")) {
      const { control } = element as HTMLLabelElement
      return control !== null && tracked.contains(control)
    }
  }
  return false
}

const eventOf = (click: Event): AnalyticsEvent | null => {
  const path: Element[] = []
  for (const element of click.composedPath()) {
    if (!(element instanceof Element)) continue
    if (element.matches(DISABLED)) return null
    path.push(element)
    const name = element.getAttribute(NAME)
    if (name === null) continue
    if (isRepeated(path, element)) return null
    try {
      const properties: unknown = JSON.parse(
        element.getAttribute(PROPERTIES) ?? "{}",
      )
      return { name, properties: properties as object }
    } catch {
      return null
    }
  }
  return null
}

const reporters: ((event: AnalyticsEvent) => void)[] = []

/** The middle button opens a link in a new tab, and does nothing elsewhere. */
const isMiddleClickOnLink = (click: MouseEvent) =>
  click.button === 1 &&
  click
    .composedPath()
    .some((element) => element instanceof Element && element.matches("a[href]"))

const onClick = (click: MouseEvent) => {
  if (click.type === "auxclick" && !isMiddleClickOnLink(click)) return
  const event = eventOf(click)
  if (event) reporters.at(-1)?.(event)
}

/** Listens once however many providers are mounted: the latest one reports. Returns what stops it. */
export function onTrackedClick(
  report: (event: AnalyticsEvent) => void,
): () => void {
  // Capturing comes first, so neither `stopPropagation` nor a handler that removes the element hides a click.
  if (reporters.length === 0) {
    document.addEventListener("click", onClick, true)
    document.addEventListener("auxclick", onClick, true)
  }
  reporters.push(report)
  return () => {
    reporters.splice(reporters.lastIndexOf(report), 1)
    if (reporters.length > 0) return
    document.removeEventListener("click", onClick, true)
    document.removeEventListener("auxclick", onClick, true)
  }
}

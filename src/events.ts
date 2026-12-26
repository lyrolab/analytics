/** Something that happened: a name and its properties. Built by a creator from {@link defineEvent}. */
export interface AnalyticsEvent<Properties extends object = object> {
  readonly name: string
  readonly properties: Properties
}

/** Builds one kind of event. Its argument is optional when no property is required. */
export type EventCreator<Properties extends object> = [Properties] extends [
  never,
]
  ? () => AnalyticsEvent
  : Partial<Properties> extends Properties
    ? (properties?: Properties) => AnalyticsEvent<Properties>
    : (properties: Properties) => AnalyticsEvent<Properties>

/**
 * Declares an event next to the feature that reports it.
 *
 * ```ts
 * export const addedToCart = defineEvent<{ product_id: string }>("added_to_cart")
 * ```
 */
export function defineEvent<Properties extends object = never>(
  name: string,
): EventCreator<Properties> {
  const create = (properties: object = {}): AnalyticsEvent => ({
    name,
    properties,
  })
  return create as EventCreator<Properties>
}

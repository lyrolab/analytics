import type {
  AnyEventDefinition,
  Catalog,
  EventName,
  EventProperties,
} from "./definition.js"
import type { AnalyticsSource } from "./messages.js"

/** `signup_clicked` becomes `signupClicked`. */
export type SnakeToCamel<S extends string> =
  S extends `${infer Head}_${infer Tail}`
    ? `${Head}${Capitalize<SnakeToCamel<Tail>>}`
    : S

type FeatureOf<N extends string> = N extends `${infer Feature}.${string}`
  ? Feature
  : never

type ActionOf<
  N extends string,
  Feature extends string,
> = N extends `${Feature}.${infer Action}` ? Action : never

/**
 * The arguments an accessor takes for the properties of an event. With `OmitEmpty`, an event
 * that carries no property takes none.
 */
export type PropertyArgs<
  C extends Catalog,
  N extends EventName<C>,
  OmitEmpty extends boolean,
> = OmitEmpty extends true
  ? keyof C[N]["properties"] extends never
    ? []
    : [properties: EventProperties<C, N>]
  : [properties: EventProperties<C, N>]

/**
 * `track.<feature>.<action>(...)`, one function per event, named after the event in camelCase.
 * `Lead` and `Trail` are the arguments a host puts around the properties, such as the account
 * on a server.
 */
export type TrackAccessors<
  C extends Catalog,
  Names extends EventName<C>,
  OmitEmpty extends boolean = true,
  Lead extends readonly unknown[] = [],
  Trail extends readonly unknown[] = [],
> = {
  readonly [Feature in FeatureOf<Names> as SnakeToCamel<Feature>]: {
    readonly [
      N in Extract<Names, `${Feature}.${string}`> as SnakeToCamel<
        ActionOf<N, Feature>
      >
    ]: (...args: [...Lead, ...PropertyArgs<C, N, OmitEmpty>, ...Trail]) => void
  }
}

export const snakeToCamel = (value: string): string =>
  value.replace(/_([a-z0-9])/g, (_match, char: string) => char.toUpperCase())

/**
 * Builds the accessor tree of one side from the catalog. The functions are plain properties, so
 * a test can spy on them. The caller casts the result to its `TrackAccessors` type.
 */
export const buildTrackAccessors = <Fn>(
  catalog: Catalog,
  side: AnalyticsSource,
  make: (name: string, definition: AnyEventDefinition) => Fn,
): Record<string, Record<string, Fn>> => {
  const tree: Record<string, Record<string, Fn>> = {}
  for (const [name, definition] of Object.entries(catalog)) {
    if (definition.emitter !== "both" && definition.emitter !== side) continue
    const [feature, action] = name.split(".")
    const group = (tree[snakeToCamel(feature)] ??= {})
    group[snakeToCamel(action)] = make(name, definition)
  }
  return tree
}

/** True when the event carries at least one property. */
export const hasProperties = (definition: AnyEventDefinition): boolean =>
  Object.keys(definition.properties as object).length > 0

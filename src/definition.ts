import {
  matchesWhole,
  type PropertiesOf,
  type PropertySchema,
} from "./schema.js"

/** Which side may emit an event. The side where the truth lives; `both` needs a reason. */
export type Emitter = "web" | "server" | "both"

/** The person's answer for one use of their data. `unknown` blocks like `denied`. */
export type ConsentStatus = "granted" | "denied" | "unknown"

/**
 * What the person agreed to. One category exists: `analytics`, the product-analytics choice of
 * the account. A consent platform would add its categories here.
 */
export interface ConsentState {
  readonly analytics: ConsentStatus
}

export interface EventDefinition<
  S extends PropertySchema = PropertySchema,
  E extends Emitter = Emitter,
> {
  /**
   * Version of the payload schema. Raise it when a property is removed, renamed or changes
   * meaning; adding an optional property keeps the version.
   */
  readonly version: number
  readonly emitter: E
  readonly properties: S
  /** True when the event may be sent for a visitor with no account. */
  readonly anonymous: boolean
  /**
   * Share of actors whose events are kept, from 0 to 1. Only a `web` event may go below 1: an
   * event the server emits is an outcome and is always kept.
   */
  readonly sampleRate: number
}

export interface EventOptions<S extends PropertySchema, E extends Emitter> {
  emitter: E
  properties?: S
  version?: number
  anonymous?: boolean
  sampleRate?: number
}

/**
 * Declares one event. An event with no `properties` carries none.
 *
 * `NoInfer` keeps the schema inferred from `properties` alone. Written inline in
 * `defineCatalog({ ... })`, an event with no properties would otherwise take its schema from the
 * `Catalog` constraint and lose its type.
 */
export const event = <
  const E extends Emitter,
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- an event with no properties
  S extends PropertySchema = {},
>(
  options: EventOptions<S, E>,
): EventDefinition<NoInfer<S>, NoInfer<E>> => ({
  version: options.version ?? 1,
  emitter: options.emitter,
  properties: options.properties ?? ({} as S),
  anonymous: options.anonymous ?? false,
  sampleRate: options.sampleRate ?? 1,
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any schema and emitter
export type AnyEventDefinition = EventDefinition<any, Emitter>

export type Catalog = Readonly<Record<string, AnyEventDefinition>>

export type EventName<C extends Catalog> = keyof C & string

export type EventProperties<
  C extends Catalog,
  N extends EventName<C>,
> = PropertiesOf<C[N]["properties"]>

/** The event names a side may emit. */
export type EventNameFor<C extends Catalog, Side extends "web" | "server"> = {
  [N in EventName<C>]: C[N]["emitter"] extends Side | "both" ? N : never
}[EventName<C>]

const EVENT_NAME_PATTERN =
  /^[a-z][a-z0-9]*(_[a-z0-9]+)*\.[a-z][a-z0-9]*(_[a-z0-9]+)*$/

/**
 * Keys that name personal data or free content. Only a `format` property has a value set that is
 * not listed, so only one can carry them. A catalog that declares one fails `defineCatalog`, so
 * the mistake is caught when the module loads, in every test run.
 */
const FORBIDDEN_PROPERTY_KEYS =
  /(^|_)(email|username|user_?name|user_?id|password|token|secret|ip|ip_address|url|uri|referrer|message|text|body|content|note|title|description|phone|address|birth_?date|first_?name|last_?name)$/i

export interface CatalogOptions {
  /** Event names and property keys that match are refused: what no event may tell about an account. */
  readonly forbiddenNames?: RegExp
  /** Enum members that match are refused. */
  readonly forbiddenValues?: RegExp
}

/*
 * No property, whatever its kind, is named as an identifier: an id, a slug, a key or a name points
 * at one thing (a product, a page, a review), and that thing can tell what the account does. A property says which bucket of a closed set the event falls in, never which thing.
 *
 * The key is read without its naming convention first (`modelID`, `model_id`, `model-id` and
 * `modelid` are one key), so a suffix written run together (`reviewkey`) is refused too. The words
 * below end like an identifier and are not one.
 */
const IDENTIFIER_SUFFIX = /(id|ids|uuid|slug|slugs|key|keys|name|names)$/
const NOT_AN_IDENTIFIER = new Set([
  "paid",
  "unpaid",
  "prepaid",
  "valid",
  "invalid",
  "rapid",
  "fluid",
  "hybrid",
  "android",
  "rename",
])

const wordsOf = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "")

/** True when a property key, whatever its naming convention, names an identifier. */
export const namesAnIdentifier = (key: string): boolean => {
  const words = wordsOf(key)
  const last = words.at(-1) ?? ""
  return !NOT_AN_IDENTIFIER.has(last) && IDENTIFIER_SUFFIX.test(words.join(""))
}

/** True when `|` splits the whole pattern (`^a|b$`), outside any group or character class. */
const hasTopLevelAlternation = (source: string): boolean => {
  let depth = 0
  let inClass = false
  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    if (char === "\\") index++
    else if (inClass) inClass = char !== "]"
    else if (char === "[") inClass = true
    else if (char === "(") depth++
    else if (char === ")") depth--
    else if (char === "|" && depth === 0) return true
  }
  return false
}

/*
 * An enum member is a short lowercase word: no `/` or `:`, so a path-like id (`brand/model`) or a
 * namespaced id (`supplier:<slug>`) cannot be declared as one. A set past `MAX_ENUM_MEMBERS` is a
 * list of things, not a funnel outcome: a list of products mirrored into an enum
 * would identify the one the account picked as surely as the id.
 */
const ENUM_MEMBER = /^[a-z0-9][a-z0-9_.-]{0,59}$/
export const MAX_ENUM_MEMBERS = 40

/** A `g` or `y` pattern keeps a position between calls, so it is tested without those flags. */
const matchesPart = (pattern: RegExp, value: string): boolean =>
  new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "")).test(value)

export class CatalogError extends Error {}

/**
 * Checks a catalog and returns it unchanged.
 *
 * Names are `<feature>.<action>` in snake_case, versions are positive integers, only web events
 * are sampled, every string property is a short closed set or an anchored format, no property is
 * named as an identifier or as personal data, and nothing matches the words the host forbids.
 */
export const defineCatalog = <const C extends Catalog>(
  catalog: C,
  options: CatalogOptions = {},
): C => {
  for (const [name, definition] of Object.entries(catalog)) {
    if (!EVENT_NAME_PATTERN.test(name)) {
      throw new CatalogError(
        `Event "${name}" must be <feature>.<action> in snake_case`,
      )
    }
    if (!Number.isInteger(definition.version) || definition.version < 1) {
      throw new CatalogError(`Event "${name}" needs a version of 1 or more`)
    }
    if (!(definition.sampleRate >= 0 && definition.sampleRate <= 1)) {
      throw new CatalogError(`Event "${name}" needs a sampleRate from 0 to 1`)
    }
    if (definition.sampleRate < 1 && definition.emitter !== "web") {
      throw new CatalogError(
        `Event "${name}" is emitted by the server, so it cannot be sampled`,
      )
    }
    if (options.forbiddenNames && matchesPart(options.forbiddenNames, name)) {
      throw new CatalogError(
        `Event "${name}" has a name the catalog options forbid`,
      )
    }
    const schema: PropertySchema = definition.properties
    for (const [key, declared] of Object.entries(schema)) {
      const { spec } = declared
      if (namesAnIdentifier(key)) {
        throw new CatalogError(
          `Event "${name}" declares "${key}", which names an identifier: send a closed set instead`,
        )
      }
      if (spec.kind === "format") {
        if (FORBIDDEN_PROPERTY_KEYS.test(key)) {
          throw new CatalogError(
            `Event "${name}" declares "${key}", which names personal data or free content`,
          )
        }
        const source = spec.pattern?.source ?? ""
        // `^a|b$` is anchored on one side of each branch only, and `m` anchors on each line: the
        // value is checked as a whole string at runtime (`matchesWhole`), and these are refused
        // here so that a format reads as what it accepts.
        if (
          !source.startsWith("^") ||
          !source.endsWith("$") ||
          hasTopLevelAlternation(source) ||
          /[gmsy]/.test(spec.pattern?.flags ?? "")
        ) {
          throw new CatalogError(
            `Event "${name}" declares "${key}" with a format that is not anchored on the whole value`,
          )
        }
        if (
          !spec.example ||
          !spec.pattern ||
          !matchesWhole(spec.pattern, spec.example)
        ) {
          throw new CatalogError(
            `Event "${name}" declares "${key}" with no example that fits its format`,
          )
        }
      }
      if (spec.kind === "enum" || spec.kind === "enum_list") {
        const members = spec.values ?? []
        if (members.length === 0 || members.length > MAX_ENUM_MEMBERS) {
          throw new CatalogError(
            `Event "${name}" lets "${key}" take ${members.length} values: a closed set has 1 to ${MAX_ENUM_MEMBERS}`,
          )
        }
        const odd = members.find((member) => !ENUM_MEMBER.test(member))
        if (odd !== undefined) {
          throw new CatalogError(
            `Event "${name}" lets "${key}" be "${odd}", which is not a short lowercase word`,
          )
        }
      }
      if (options.forbiddenNames && matchesPart(options.forbiddenNames, key)) {
        throw new CatalogError(
          `Event "${name}" declares "${key}", which the catalog options forbid`,
        )
      }
      const value = declared.spec.values?.find(
        (member) =>
          options.forbiddenValues &&
          matchesPart(options.forbiddenValues, member),
      )
      if (value !== undefined) {
        throw new CatalogError(
          `Event "${name}" lets "${key}" be "${value}", which the catalog options forbid`,
        )
      }
    }
  }
  return catalog
}

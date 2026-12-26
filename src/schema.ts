/**
 * Property kinds an event may carry.
 *
 * Every kind is bounded: none accepts unrestricted text. `outgoingProperties` checks the schema
 * again at delivery.
 */

export type PropertyValue = string | number | boolean | null | readonly string[]

export type PropertyKind =
  | "enum"
  | "enum_list"
  | "boolean"
  | "integer"
  | "number"
  | "format"

export interface PropertySpec {
  readonly kind: PropertyKind
  readonly optional: boolean
  readonly nullable: boolean
  /** Allowed members, for `enum` and `enum_list`. */
  readonly values?: readonly string[]
  /** Inclusive bounds, for `integer` and `number`. */
  readonly min?: number
  readonly max?: number
  /** Longest accepted value, for `format`. */
  readonly maxLength?: number
  /** The whole-value shape, anchored with `^` and `$`, for `format`. */
  readonly pattern?: RegExp
  /** A value that fits `pattern`, for the test fixtures and the audit list. */
  readonly example?: string
}

/**
 * A declared property. `T` is the TypeScript type of its value and `Optional` tells whether the
 * key may be left out. Both exist only at the type level.
 */
export interface Property<T, Optional extends boolean = false> {
  readonly spec: PropertySpec
  readonly __type?: T
  readonly __optional?: Optional
  /** The key may be left out. */
  optional(): Property<T, true>
  /** The value may be `null`. */
  nullable(): Property<T | null, Optional>
}

export type PropertySchema = Readonly<
  Record<string, Property<unknown, boolean>>
>

type RequiredKeys<S extends PropertySchema> = {
  [K in keyof S]: S[K] extends Property<unknown, true> ? never : K
}[keyof S]

type OptionalKeys<S extends PropertySchema> = {
  [K in keyof S]: S[K] extends Property<unknown, true> ? K : never
}[keyof S]

type TypeOf<P> = P extends Property<infer T, boolean> ? T : never

type Simplify<T> = { [K in keyof T]: T[K] } & {}

/** The object a caller passes for a schema. An empty schema takes an empty object. */
export type PropertiesOf<S extends PropertySchema> = keyof S extends never
  ? Record<string, never>
  : Simplify<
      { [K in RequiredKeys<S>]: TypeOf<S[K]> } & {
        [K in OptionalKeys<S>]?: TypeOf<S[K]>
      }
    >

const property = <T, Optional extends boolean = false>(
  spec: PropertySpec,
): Property<T, Optional> => ({
  spec,
  optional: () => property<T, true>({ ...spec, optional: true }),
  nullable: () => property<T | null, Optional>({ ...spec, nullable: true }),
})

const base = { optional: false, nullable: false } as const

export const DEFAULT_FORMAT_MAX_LENGTH = 100

/** Builders for the property kinds. */
export const p = {
  /** One member of a closed set. */
  enum: <const V extends readonly string[]>(values: V): Property<V[number]> =>
    property({ ...base, kind: "enum", values }),
  /** A list whose members all come from a closed set. It holds at most as many items as the set. */
  enumList: <const V extends readonly string[]>(
    values: V,
  ): Property<V[number][]> => property({ ...base, kind: "enum_list", values }),
  boolean: (): Property<boolean> => property({ ...base, kind: "boolean" }),
  /** A whole number, zero or more unless bounds say otherwise. Use it for counts and durations. */
  integer: (bounds: { min?: number; max?: number } = {}): Property<number> =>
    property({
      ...base,
      kind: "integer",
      min: bounds.min ?? 0,
      max: bounds.max ?? Number.MAX_SAFE_INTEGER,
    }),
  number: (bounds: { min?: number; max?: number } = {}): Property<number> =>
    property({
      ...base,
      kind: "number",
      min: bounds.min ?? -Number.MAX_VALUE,
      max: bounds.max ?? Number.MAX_VALUE,
    }),
  /**
   * A value whose set is not listed but whose shape is fixed and says nothing of the account:
   * the same for every account, such as a catalogue version. Never a content key, a slug, a model
   * id or a name, whatever its shape: those are closed sets (`enum`) or are not sent. The catalog
   * refuses a pattern that is not anchored.
   */
  format: (options: {
    pattern: RegExp
    example: string
    maxLength?: number
  }): Property<string> =>
    property({
      ...base,
      kind: "format",
      maxLength: options.maxLength ?? DEFAULT_FORMAT_MAX_LENGTH,
      pattern: options.pattern,
      example: options.example,
    }),
}

/**
 * True when the whole value fits the pattern, whatever its anchors and flags: `/^a|b$/` accepts
 * `a` and `b` only, and `/^abc$/m` does not accept `x\nabc`.
 */
export const matchesWhole = (pattern: RegExp, value: string): boolean =>
  new RegExp(
    `^(?:${pattern.source})$`,
    pattern.flags.replace(/[gmy]/g, ""),
  ).test(value)

const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/
const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A machine name: a page or group name the host passes to the client, never an event property.
 * A value shaped like a database id or a UUID is always refused.
 */
export const isSlug = (
  value: unknown,
  options: { maxLength?: number; pattern?: RegExp } = {},
): value is string => {
  if (typeof value !== "string" || value === "") return false
  return (
    value.length <= (options.maxLength ?? DEFAULT_FORMAT_MAX_LENGTH) &&
    matchesWhole(options.pattern ?? SLUG_PATTERN, value) &&
    !OBJECT_ID_PATTERN.test(value) &&
    !UUID_PATTERN.test(value)
  )
}

const inBounds = (value: number, spec: PropertySpec) =>
  value >= (spec.min ?? -Number.MAX_VALUE) &&
  value <= (spec.max ?? Number.MAX_VALUE)

const isValid = (spec: PropertySpec, value: unknown): boolean => {
  if (value === null) return spec.nullable
  switch (spec.kind) {
    case "enum":
      return typeof value === "string" && (spec.values ?? []).includes(value)
    case "enum_list":
      return (
        Array.isArray(value) &&
        // No longer than its closed set, or repeats would make it as long as a sender likes.
        value.length <= (spec.values ?? []).length &&
        value.every(
          (item) =>
            typeof item === "string" && (spec.values ?? []).includes(item),
        )
      )
    case "boolean":
      return typeof value === "boolean"
    case "integer":
      return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        inBounds(value, spec)
      )
    case "number":
      return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        inBounds(value, spec)
      )
    case "format":
      return spec.pattern !== undefined && isSlug(value, spec)
  }
}

export type ViolationReason = "undeclared" | "invalid" | "missing"

export interface PropertyViolation {
  readonly property: string
  readonly reason: ViolationReason
}

export interface SanitizedProperties {
  readonly properties: Record<string, PropertyValue>
  readonly violations: readonly PropertyViolation[]
}

/**
 * Keeps the declared properties whose value fits their kind and reports the rest.
 *
 * A property that is undeclared or does not fit is dropped, never repaired, and the event still
 * goes out: the count stays right and nothing unexpected reaches a vendor.
 */
export const sanitizeProperties = (
  schema: PropertySchema,
  input: Readonly<Record<string, unknown>> | undefined,
): SanitizedProperties => {
  const properties: Record<string, PropertyValue> = {}
  const violations: PropertyViolation[] = []
  const given = input ?? {}

  for (const key of Object.keys(given)) {
    if (!Object.prototype.hasOwnProperty.call(schema, key)) {
      violations.push({ property: key, reason: "undeclared" })
    }
  }

  for (const [key, declared] of Object.entries(schema)) {
    const value = given[key]
    if (value === undefined) {
      if (!declared.spec.optional) {
        violations.push({ property: key, reason: "missing" })
      }
      continue
    }
    if (!isValid(declared.spec, value)) {
      violations.push({ property: key, reason: "invalid" })
      continue
    }
    properties[key] = Array.isArray(value)
      ? [...(value as string[])]
      : (value as PropertyValue)
  }

  return { properties, violations }
}

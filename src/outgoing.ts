import type { Catalog } from "./definition.js"
import { sanitizeProperties, type PropertyValue } from "./schema.js"

/**
 * What an adapter adds to the declared properties of an event: the catalog version (when above 1)
 * and the sample rate (when below 1). Both are bounded numbers, the same for every account.
 */
export const ENVELOPE_PROPERTIES = ["event_version", "sample_rate"] as const

/**
 * The property keys an event of the catalog may carry when it leaves: its declared properties
 * and the envelope. `null` for a name the catalog does not have.
 *
 * An adapter whose SDK adds properties of its own keeps only these, plus a short list of the
 * SDK's own that it reviewed. Anything else the SDK adds is
 * dropped, whatever its name: an allowlist, so a property a new SDK version adds never leaves.
 */
export const outgoingPropertyKeys = (
  catalog: Catalog,
  event: string,
): ReadonlySet<string> | null => {
  if (!Object.prototype.hasOwnProperty.call(catalog, event)) return null
  return new Set([
    ...Object.keys(catalog[event].properties),
    ...ENVELOPE_PROPERTIES,
  ])
}

/**
 * The properties of an event of the catalog as they may leave, checked again at the transport:
 * each declared property whose value fits the catalog (a member of its closed set, a bounded
 * number...), `event_version` when it is the catalog's version of the event, and `sample_rate`
 * when it is a number above 0 and below 1. Anything else is dropped, so a direct call of the SDK
 * that passes the client by cannot put a free string in an allowed key. `null` for a name the
 * catalog does not have.
 */
export const outgoingProperties = (
  catalog: Catalog,
  event: string,
  properties: Readonly<Record<string, unknown>> | undefined,
): Record<string, PropertyValue> | null => {
  if (!Object.prototype.hasOwnProperty.call(catalog, event)) return null
  const definition = catalog[event]
  const given = properties ?? {}
  const declared = Object.fromEntries(
    Object.keys(definition.properties)
      .filter((key) => Object.prototype.hasOwnProperty.call(given, key))
      .map((key) => [key, given[key]]),
  )
  const kept: Record<string, PropertyValue> = {
    ...sanitizeProperties(definition.properties, declared).properties,
  }
  if (definition.version > 1 && given.event_version === definition.version)
    kept.event_version = definition.version
  const rate = given.sample_rate
  if (typeof rate === "number" && rate > 0 && rate < 1) kept.sample_rate = rate
  return kept
}

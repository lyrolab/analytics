import type { AnyEventDefinition, Catalog } from "../definition.js"
import type { PropertySpec, PropertySchema, PropertyValue } from "../schema.js"

const sampleOf = (spec: PropertySpec): PropertyValue => {
  switch (spec.kind) {
    case "enum":
      return (spec.values ?? [])[0]
    case "enum_list":
      return [...(spec.values ?? [])]
    case "boolean":
      return true
    case "integer":
    case "number":
      return spec.min ?? 0
    case "format":
      return spec.example ?? ""
  }
}

/** A payload that fits the schema of one event, with every property set. */
export const fixtureFor = (
  definition: AnyEventDefinition,
): Record<string, PropertyValue> => {
  const schema: PropertySchema = definition.properties
  return Object.fromEntries(
    Object.entries(schema).map(([key, declared]) => [
      key,
      sampleOf(declared.spec),
    ]),
  )
}

/** One valid payload per event of a catalog, for tests that walk every event. */
export const fixturesOf = (
  catalog: Catalog,
): {
  name: string
  definition: AnyEventDefinition
  properties: Record<string, PropertyValue>
}[] =>
  Object.entries(catalog).map(([name, definition]) => ({
    name,
    definition,
    properties: fixtureFor(definition),
  }))

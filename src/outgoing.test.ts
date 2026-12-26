import { describe, expect, it } from "vitest"
import { defineCatalog, event } from "./definition.js"
import { outgoingProperties } from "./outgoing.js"
import { p } from "./schema.js"

const catalog = defineCatalog({
  "review.star_clicked": event({
    emitter: "web",
    version: 2,
    properties: {
      review: p.enum(["after_delivery"]),
      score: p.integer({ min: 1, max: 5 }),
    },
  }),
  "checkout.started": event({
    emitter: "web",
    properties: { locale: p.enum(["en", "fr"]) },
  }),
})

describe("outgoingProperties", () => {
  it("keeps the declared values that fit the catalog and the envelope", () => {
    expect(
      outgoingProperties(catalog, "review.star_clicked", {
        review: "after_delivery",
        score: 4,
        event_version: 2,
        sample_rate: 0.25,
      }),
    ).toEqual({
      review: "after_delivery",
      score: 4,
      event_version: 2,
      sample_rate: 0.25,
    })
  })

  it.each([
    ["a free string in a closed set", { review: "a free string", score: 4 }],
    ["a number out of its bounds", { review: "after_delivery", score: 6 }],
    ["a string where a number goes", { review: "after_delivery", score: "5" }],
  ])("drops %s", (_label, properties) => {
    const sent = outgoingProperties(catalog, "review.star_clicked", properties)
    expect(sent).not.toEqual(expect.objectContaining(properties))
    expect(JSON.stringify(sent)).not.toContain("a free string")
  })

  it("drops an envelope that is not the catalog's", () => {
    expect(
      outgoingProperties(catalog, "checkout.started", {
        locale: "en",
        event_version: "a free string",
        sample_rate: "a free string",
      }),
    ).toEqual({ locale: "en" })
    expect(
      outgoingProperties(catalog, "checkout.started", {
        locale: "en",
        event_version: 7,
        sample_rate: 1.5,
      }),
    ).toEqual({ locale: "en" })
  })

  it("drops an undeclared property and refuses an event the catalog does not have", () => {
    expect(
      outgoingProperties(catalog, "checkout.started", {
        locale: "fr",
        product: "blue-shirt",
      }),
    ).toEqual({ locale: "fr" })
    expect(outgoingProperties(catalog, "cart.unknown", {})).toBeNull()
  })
})

import { describe, expect, it } from "vitest"
import { isSlug, matchesWhole, p, sanitizeProperties } from "./schema.js"

describe("isSlug", () => {
  it.each(["home_page", "order.created", "checkout", "v2:beta", "e01-intro"])(
    "accepts the machine name %s",
    (value) => expect(isSlug(value)).toBe(true),
  )

  it.each([
    ["an email", "someone@example.com"],
    ["a URL", "https://example.com/a"],
    ["a sentence", "please help me"],
    ["a database id", "64b7f3c2a1d4e5f6a7b8c9d0"],
    ["a UUID", "3f2b8c1e-9d4a-4f6b-8a1c-2e5d7f9b0c3a"],
    ["an empty string", ""],
    ["a value past the length limit", "a".repeat(101)],
  ])("refuses %s", (_label, value) => expect(isSlug(value)).toBe(false))

  it("refuses an id even when a custom pattern would let it through", () => {
    expect(
      isSlug("64b7f3c2a1d4e5f6a7b8c9d0", { pattern: /^[a-z0-9/]+$/ }),
    ).toBe(false)
  })
})

describe("a format property", () => {
  const schema = {
    catalogue_version: p.format({
      pattern: /^catalogue:v[0-9]+$/,
      example: "catalogue:v5",
    }),
  }

  it("keeps a value of its format only", () => {
    expect(
      sanitizeProperties(schema, { catalogue_version: "catalogue:v5" })
        .properties,
    ).toEqual({ catalogue_version: "catalogue:v5" })
    for (const value of ["acme/model-1", "catalogue:v5x", "", 5]) {
      expect(
        sanitizeProperties(schema, { catalogue_version: value }).properties,
      ).toEqual({})
    }
  })
})

describe("sanitizeProperties", () => {
  const schema = {
    source: p.enum(["card", "drawer"]),
    kinds: p.enumList(["photo", "video"]),
    count: p.integer({ max: 20 }),
    delivery: p.enum(["express", "other"]).optional(),
    link_type: p.enum(["profile"]).nullable(),
  }

  it("keeps the declared properties that fit", () => {
    const input = {
      source: "card",
      kinds: ["photo"],
      count: 3,
      delivery: "other",
      link_type: null,
    }
    expect(sanitizeProperties(schema, input)).toEqual({
      properties: input,
      violations: [],
    })
  })

  it("drops what is undeclared, invalid or missing and reports each", () => {
    const result = sanitizeProperties(schema, {
      source: "banner",
      kinds: ["photo", "audio"],
      count: 21,
      link_type: null,
      email: "someone@example.com",
    })
    expect(result.properties).toEqual({ link_type: null })
    expect(result.violations).toEqual([
      { property: "email", reason: "undeclared" },
      { property: "source", reason: "invalid" },
      { property: "kinds", reason: "invalid" },
      { property: "count", reason: "invalid" },
    ])
  })

  it("reports a required property that was left out", () => {
    expect(
      sanitizeProperties({ source: p.enum(["card"]) }, {}).violations,
    ).toEqual([{ property: "source", reason: "missing" }])
  })

  it("refuses a list longer than its closed set", () => {
    const kinds = Array.from({ length: 1000 }, () => "photo")
    expect(sanitizeProperties(schema, { kinds }).properties).toEqual({})
  })

  it("refuses a fractional or out-of-range integer", () => {
    const bounded = { ms: p.integer({ min: 1000, max: 15_000 }) }
    for (const ms of [999, 15_001, 1000.5, Number.NaN]) {
      expect(sanitizeProperties(bounded, { ms }).properties).toEqual({})
    }
  })
})

describe("matchesWhole", () => {
  it.each([
    [
      "an alternation anchored on one side of each branch",
      /^a|b$/,
      "a-and-more",
    ],
    [
      "an alternation anchored on one side of each branch",
      /^a|b$/,
      "more-then-b",
    ],
    ["the multiline flag", /^abc$/m, "x\nabc"],
    ["the multiline flag", /^abc$/m, "abc\nx"],
    ["a global pattern used twice", /^abc$/g, "abcabc"],
  ])("refuses a value that only fits part of %s", (_label, pattern, value) => {
    expect(matchesWhole(pattern, value)).toBe(false)
    expect(isSlug(value, { pattern })).toBe(false)
  })

  it("accepts each branch of an alternation as a whole value", () => {
    expect(matchesWhole(/^a|b$/, "a")).toBe(true)
    expect(matchesWhole(/^a|b$/, "b")).toBe(true)
  })
})

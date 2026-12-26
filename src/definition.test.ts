import { describe, expect, it } from "vitest"
import {
  CatalogError,
  defineCatalog,
  event,
  type AnyEventDefinition,
} from "./definition.js"
import { p } from "./schema.js"

type RefusedCatalog = [string, Readonly<Record<string, AnyEventDefinition>>]

describe("defineCatalog", () => {
  it.each<RefusedCatalog>([
    ["a name with no feature", { order_created: event({ emitter: "web" }) }],
    ["a camelCase name", { "order.wasCreated": event({ emitter: "web" }) }],
    [
      "a version below 1",
      { "order.created": event({ emitter: "web", version: 0 }) },
    ],
    [
      "a sampled server event",
      { "order.created": event({ emitter: "server", sampleRate: 0.5 }) },
    ],
    [
      "a sampled event both sides emit",
      { "order.created": event({ emitter: "both", sampleRate: 0.5 }) },
    ],
    [
      "a format named after personal data",
      {
        "order.created": event({
          emitter: "web",
          properties: {
            customer_username: p.format({ pattern: /^[a-z]+$/, example: "a" }),
          },
        }),
      },
    ],
    [
      "a format that would hold a URL",
      {
        "order.created": event({
          emitter: "web",
          properties: {
            referrer: p.format({ pattern: /^[a-z]+$/, example: "a" }),
          },
        }),
      },
    ],
    [
      "a format that is not anchored",
      {
        "order.created": event({
          emitter: "web",
          properties: {
            catalogue_version: p.format({ pattern: /v[0-9]+/, example: "v1" }),
          },
        }),
      },
    ],
    [
      "a format anchored on one branch of an alternation only",
      {
        "order.created": event({
          emitter: "web",
          properties: {
            catalogue_version: p.format({ pattern: /^a|b$/, example: "a" }),
          },
        }),
      },
    ],
    [
      "a format anchored on each line (the multiline flag)",
      {
        "order.created": event({
          emitter: "web",
          properties: {
            catalogue_version: p.format({ pattern: /^abc$/m, example: "abc" }),
          },
        }),
      },
    ],
    [
      "a format whose example does not fit it",
      {
        "order.created": event({
          emitter: "web",
          properties: {
            catalogue_version: p.format({ pattern: /^v[0-9]+$/, example: "x" }),
          },
        }),
      },
    ],
    ...[
      "supplier_slug",
      "modelId",
      "review_key",
      "key",
      "product_name",
      "order_id",
      "modelID",
      "reviewkey",
      "ReviewKey",
      "supplier-slug",
      "productNames",
      "session_uuid",
    ].map((key): RefusedCatalog => [
      `a property named as an identifier (${key})`,
      {
        "order.created": event({
          emitter: "web",
          properties: { [key]: p.enum(["a", "b"]) },
        }),
      },
    ]),
    [
      "an enum member shaped like a model id",
      {
        "product_list.model_picked": event({
          emitter: "web",
          properties: { model: p.enum(["acme/model-1"]) },
        }),
      },
    ],
    [
      "an enum member shaped like a namespaced supplier id",
      {
        "checkout.method_selected": event({
          emitter: "web",
          properties: { method: p.enum(["card", "supplier:acme"]) },
        }),
      },
    ],
    [
      "an enum that lists more members than a funnel outcome has",
      {
        "product_list.model_picked": event({
          emitter: "web",
          properties: {
            model: p.enum(
              Array.from({ length: 41 }, (_, index) => `model-${index}`),
            ),
          },
        }),
      },
    ],
  ])("refuses %s", (_label, catalog) => {
    expect(() => defineCatalog(catalog)).toThrow(CatalogError)
  })

  it("refuses the names and values the host forbids, whatever the flags of the pattern", () => {
    const forbidden = { forbiddenNames: /discount/g, forbiddenValues: /staff/g }
    const refused: Readonly<Record<string, AnyEventDefinition>>[] = [
      { "discount.viewed": event({ emitter: "web" }) },
      {
        "form.sent": event({
          emitter: "web",
          properties: { has_discount: p.boolean() },
        }),
      },
      {
        "form.sent": event({
          emitter: "web",
          properties: { topics: p.enumList(["staff", "other"]) },
        }),
      },
    ]
    for (const catalog of refused) {
      expect(() => defineCatalog(catalog, forbidden)).toThrow(CatalogError)
      expect(() => defineCatalog(catalog, forbidden)).toThrow(CatalogError)
      expect(() => defineCatalog(catalog)).not.toThrow()
    }
  })

  it("accepts a sampled web event and a bounded property named like content", () => {
    expect(() =>
      defineCatalog({
        "page.scrolled": event({
          emitter: "web",
          sampleRate: 0.1,
          properties: { had_message: p.boolean() },
        }),
      }),
    ).not.toThrow()
  })

  it("accepts a key that only ends like an identifier", () => {
    expect(() =>
      defineCatalog({
        "subscription.started": event({
          emitter: "server",
          properties: {
            is_paid: p.boolean(),
            was_valid: p.boolean(),
            kinds: p.enumList(["photo"]),
          },
        }),
      }),
    ).not.toThrow()
  })
})

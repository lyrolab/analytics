import { describe, expect, it, vi } from "vitest"
import {
  buildTrackAccessors,
  hasProperties,
  type TrackAccessors,
} from "./accessors.js"
import { defineCatalog, event, type EventNameFor } from "./definition.js"
import { p } from "./schema.js"

const catalog = defineCatalog({
  "gift_card.applied_by_itself": event({
    emitter: "web",
    properties: { reason: p.enum(["loyalty", "other"]) },
  }),
  "gift_card.offer_missed": event({ emitter: "web" }),
  "order.created": event({
    emitter: "server",
    properties: { is_first: p.boolean() },
  }),
})

describe("buildTrackAccessors", () => {
  it("names each accessor after its event and keeps to one side", () => {
    const track = vi.fn()
    const accessors = buildTrackAccessors(
      catalog,
      "web",
      (name, definition) => (properties?: object) =>
        track(name, hasProperties(definition) ? properties : {}),
    ) as unknown as TrackAccessors<
      typeof catalog,
      EventNameFor<typeof catalog, "web">
    >

    accessors.giftCard.appliedByItself({ reason: "loyalty" })
    accessors.giftCard.offerMissed()

    expect(track.mock.calls).toEqual([
      ["gift_card.applied_by_itself", { reason: "loyalty" }],
      ["gift_card.offer_missed", {}],
    ])
    expect(Object.keys(accessors)).toEqual(["giftCard"])
    // @ts-expect-error -- a server event has no web accessor
    expect(accessors.order).toBeUndefined()
    // @ts-expect-error -- the properties are required
    accessors.giftCard.appliedByItself()
  })
})

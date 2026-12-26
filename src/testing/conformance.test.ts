import { describe, expect, it } from "vitest"
import { createBatchingAdapter } from "../adapters/batching.js"
import { createAnalyticsClient } from "../client.js"
import { defineCatalog, event } from "../definition.js"
import type { AnalyticsMessage } from "../messages.js"
import { p } from "../schema.js"
import { adapterConformanceCases, type DeliveredEvent } from "./conformance.js"

/**
 * A second vendor, written the way a real one would be: a tool with an HTTP batch endpoint and
 * its own payload format. This file is everything a new tool needs from the shared package.
 */
interface AcmeRow {
  kind: "event"
  name: string
  person: string | null
  sent_at: string
  dedupe_key: string
  attributes: Record<string, unknown>
}

const createAcmeAdapter = (post: (rows: AcmeRow[]) => Promise<void>) =>
  createBatchingAdapter({
    name: "acme",
    maxBatchSize: 2,
    deliver: (messages) =>
      post(
        messages
          .filter(
            (
              message,
            ): message is Extract<AnalyticsMessage, { type: "track" }> =>
              message.type === "track",
          )
          .map((message) => ({
            kind: "event",
            name: message.event,
            person: message.actor.userId,
            sent_at: message.timestamp.toISOString(),
            dedupe_key: message.id,
            attributes: {
              ...message.properties,
              ...(message.version > 1 ? { schema: message.version } : {}),
              ...(message.sampleRate < 1 ? { weight: message.sampleRate } : {}),
            },
          })),
      ),
  })

const probe = () => {
  const rows: AcmeRow[] = []
  return {
    adapter: createAcmeAdapter(async (batch) => {
      rows.push(...batch)
    }),
    rows,
    delivered: (): DeliveredEvent[] =>
      rows.map((row) => ({
        event: row.name,
        userId: row.person,
        properties: row.attributes,
      })),
  }
}

describe("a second adapter", () => {
  for (const check of adapterConformanceCases({
    source: "server",
    createProbe: probe,
    envelopeKeys: { version: "schema", sampleRate: "weight" },
  })) {
    it(check.name, check.run)
  }

  it("receives catalog events through the same client, with nothing else to change", async () => {
    const catalog = defineCatalog({
      "order.created": event({
        emitter: "server",
        properties: { is_first: p.boolean() },
      }),
    })
    const { adapter, rows } = probe()
    const client = createAnalyticsClient({ catalog, source: "server", adapter })
    for (const userId of ["user-1", "user-2", "user-3"]) {
      client.track(
        "order.created",
        { is_first: true },
        { userId, consent: { analytics: "granted" } },
      )
    }
    await client.shutdown()
    expect(rows.map((row) => [row.name, row.person, row.attributes])).toEqual([
      ["order.created", "user-1", { is_first: true }],
      ["order.created", "user-2", { is_first: true }],
      ["order.created", "user-3", { is_first: true }],
    ])
  })
})

describe("the conformance cases", () => {
  it("fail an adapter that adds context of its own", async () => {
    const leaky = () => {
      const base = probe()
      return {
        adapter: base.adapter,
        delivered: () =>
          base.delivered().map((received) => ({
            ...received,
            properties: { ...received.properties, page_path: "/cart" },
          })),
      }
    }
    const [, addsNothing] = adapterConformanceCases({
      source: "server",
      createProbe: leaky,
      envelopeKeys: { version: "schema", sampleRate: "weight" },
    })
    await expect(addsNothing.run()).rejects.toThrow(/page_path/)
  })
})

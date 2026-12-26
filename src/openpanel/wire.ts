import type { PropertyValue } from "../schema.js"

/** What the web adapter posts and the relay reads. The relay treats every part of it as a claim. */
export interface RelayBody {
  readonly event: string
  /** The account the event was made for, `null` for a visitor. */
  readonly userId: string | null
  /** The declared properties and the envelope (`event_version`, `sample_rate`). */
  readonly properties: Readonly<Record<string, PropertyValue>>
}

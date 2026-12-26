/**
 * Maps a key to a stable number in [0, 1).
 *
 * Sampling is decided per actor and event, not per call: an actor either sends every occurrence
 * of an event or none, so a funnel built on sampled events keeps whole people, not fragments.
 */
export const hashToUnit = (key: string): number => {
  // FNV-1a, 32 bits.
  let hash = 0x811c9dc5
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  // A final mix (the one of MurmurHash3): without it, ids that differ only by a counter at the
  // end, as database ids do, land close together and a rate keeps the wrong share of them.
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x85ebca6b)
  hash ^= hash >>> 13
  hash = Math.imul(hash, 0xc2b2ae35)
  hash ^= hash >>> 16
  return (hash >>> 0) / 0x100000000
}

export const isSampledIn = (
  actorKey: string,
  event: string,
  rate: number,
): boolean => {
  if (rate >= 1) return true
  if (rate <= 0) return false
  return hashToUnit(`${actorKey}:${event}`) < rate
}

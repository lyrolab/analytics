import type { AdapterFactory, AnalyticsAdapter } from "./adapter.js"
import type {
  Catalog,
  ConsentState,
  EventNameFor,
  EventProperties,
} from "./definition.js"
import type { Actor, AnalyticsMessage, AnalyticsSource } from "./messages.js"
import { isSampledIn } from "./sampling.js"
import {
  isSlug,
  sanitizeProperties,
  type PropertySchema,
  type PropertyValue,
} from "./schema.js"

export type ViolationKind =
  | "unknown_event"
  | "wrong_emitter"
  | "undeclared_property"
  | "invalid_property"
  | "missing_property"
  | "invalid_name"

/** A call that does not match the catalog. The offending part was dropped. */
export interface Violation {
  readonly kind: ViolationKind
  readonly event: string
  readonly property?: string
}

export type DropReason =
  | "no_adapter"
  | "adapter_failed"
  | "consent"
  | "no_actor"
  | "sampled_out"
  | "closed"
  | "invalid"
  | "queue_full"

export interface SamplingOptions<Name extends string = string> {
  /** Rate for web events that set none. */
  readonly default?: number
  /** Per-event rates. They win over the catalog, so volume can be cut by configuration. */
  readonly events?: Readonly<Partial<Record<Name, number>>>
}

export interface AnalyticsClientOptions<
  C extends Catalog,
  Side extends AnalyticsSource,
> {
  readonly catalog: C
  readonly source: Side
  /**
   * `null` turns every call into a no-op. A factory is run on the first message; when it returns
   * `null` (no tool configured yet) that message is dropped and the next one asks again.
   */
  readonly adapter: AnalyticsAdapter | AdapterFactory | null
  /** Starting consent. `unknown` when left out, which blocks like `denied`. */
  readonly consent?: Partial<ConsentState>
  readonly sampling?: SamplingOptions<EventNameFor<C, Side>>
  /** Traits `identify` and `group` may carry. None by default: no profile data leaves. */
  readonly traits?: PropertySchema
  /** Calls kept while the adapter loads. The oldest are dropped past it. */
  readonly maxPending?: number
  /**
   * Told about every call that does not match the catalog. A host that throws here (tests) makes
   * the call throw, so the mistake is seen where it is made.
   */
  readonly onViolation?: (violation: Violation) => void
  readonly onDrop?: (reason: DropReason, event: string) => void
  readonly onError?: (error: unknown) => void
  readonly now?: () => Date
  readonly generateId?: () => string
}

export interface CallOptions {
  /**
   * The account this message is about, for a host that serves many (a server). It replaces the
   * session identity for this call and sends no identify message.
   */
  readonly userId?: string | null
  readonly anonymousId?: string | null
  /** Consent of that account, in place of the client's. */
  readonly consent?: Partial<ConsentState>
  /** Reuse on a retry so a tool can drop the duplicate. */
  readonly id?: string
  readonly timestamp?: Date
}

export interface AnalyticsClient<
  C extends Catalog,
  Side extends AnalyticsSource,
> {
  /** Records that something happened. Fire-and-forget: returns nothing. */
  track<N extends EventNameFor<C, Side>>(
    name: N,
    properties: EventProperties<C, N>,
    options?: CallOptions,
  ): void
  /**
   * Sets who the session belongs to; `null` for a visitor. Nothing is sent until that person's
   * first message, so an account that triggers no event costs no call.
   */
  identify(
    userId: string | null,
    traits?: Readonly<Record<string, unknown>>,
  ): void
  /** Records a screen view. `name` is a route name, never a URL. */
  page(
    name: string,
    properties?: Readonly<Record<string, unknown>>,
    options?: CallOptions,
  ): void
  /** Ties the actor to a group, such as an organisation. */
  group(
    groupType: string,
    groupId: string,
    traits?: Readonly<Record<string, unknown>>,
    options?: CallOptions,
  ): void
  /** Forgets the session identity now, for a sign-out. */
  reset(): void
  setConsent(update: Partial<ConsentState>): void
  getConsent(): ConsentState
  /** Delivers what waits. Never rejects. */
  flush(): Promise<void>
  /** Flushes, stops the adapter and ignores later calls. Never rejects. */
  shutdown(): Promise<void>
}

const DEFAULT_MAX_PENDING = 500

const fallbackUuid = (): string =>
  "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16)
    return (char === "x" ? random : (random & 0x3) | 0x8).toString(16)
  })

const defaultGenerateId = (): string => {
  const webCrypto = (globalThis as { crypto?: { randomUUID?: () => string } })
    .crypto
  return webCrypto?.randomUUID ? webCrypto.randomUUID() : fallbackUuid()
}

const isPromise = <T>(value: unknown): value is Promise<T> =>
  typeof (value as { then?: unknown } | undefined)?.then === "function"

type AdapterState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly adapter: AnalyticsAdapter }

/** Who the session belonged to when a call was made, for a call about the session. */
interface SessionIdentity {
  readonly actor: Actor
  readonly traits: Record<string, PropertyValue>
}

/**
 * A call that waits for the tool. What the tool must be told first (a reset, an identify) is
 * worked out when the call is sent, from what the tool took so far, never when it is made: a
 * call that was dropped, refused or overtaken in between then cannot leave a wrong belief behind.
 */
interface PendingCall {
  /** Null for a reset the caller asked for: only the identity matters. */
  readonly message: AnalyticsMessage | null
  /** Null for a call that names its own account, and for a consent update. */
  readonly identity: SessionIdentity | null
}

const VISITOR: Actor = { userId: null, anonymousId: null }

/** Values a page property may hold: no schema declares them, so only bounded kinds pass. */
const sanitizeLoose = (
  input: Readonly<Record<string, unknown>> | undefined,
): Record<string, PropertyValue> => {
  const kept: Record<string, PropertyValue> = {}
  for (const [key, value] of Object.entries(input ?? {})) {
    if (
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value)) ||
      isSlug(value)
    ) {
      kept[key] = value
    }
  }
  return kept
}

/**
 * Creates the vendor-neutral analytics client.
 *
 * Every call is checked against the catalog, then passes the same gates in the same order:
 * adapter, consent, actor, sampling. What is left is cut down to the declared properties and
 * handed to the adapter, synchronously when the adapter is. No gate and no adapter failure ever
 * reaches the caller.
 */
export const createAnalyticsClient = <
  C extends Catalog,
  Side extends AnalyticsSource,
>(
  options: AnalyticsClientOptions<C, Side>,
): AnalyticsClient<C, Side> => {
  const {
    catalog,
    source,
    traits: traitSchema = {},
    maxPending = DEFAULT_MAX_PENDING,
    now = () => new Date(),
    generateId = defaultGenerateId,
  } = options

  let consent: ConsentState = { analytics: "unknown", ...options.consent }
  let sessionUserId: string | null = null
  let sessionTraits: Record<string, PropertyValue> = {}
  /**
   * The account the tool holds, as far as its answers tell; null for nobody. Set by a message
   * the tool took, never by one that only waits.
   */
  let held: string | null = null
  /** False after the tool refused an identify or a reset: it then holds `held`, or nobody. */
  let heldForSure = true
  /** True while a reset the tool refused has not been taken: it is tried again first. */
  let resetOwed = false
  let adapterState: AdapterState = { status: "idle" }
  let closed = false
  let pending: PendingCall[] = []
  let pumping = false
  let inFlight: Promise<void> | null = null
  /** Withdrawals of consent on their way to the tool, sent out of turn. */
  const aside = new Set<Promise<void>>()
  /** Goes up at each withdrawal of consent: a call that started before it stops where it is. */
  let withdrawals = 0
  // Stands in for an actor key when a visitor has no id, so sampling still holds per session.
  const sessionSalt = generateId()

  const reportError = (error: unknown) => {
    try {
      options.onError?.(error)
    } catch {
      // A failing error handler must not reach the caller either.
    }
  }

  const drop = (reason: DropReason, event: string) => {
    try {
      options.onDrop?.(reason, event)
    } catch {
      // Observability only.
    }
  }

  const violation = (found: Violation) => options.onViolation?.(found)

  const isGranted = (override: Partial<ConsentState> | undefined) =>
    ({ ...consent, ...override }).analytics === "granted"

  const envelope = (actor: Actor, call: CallOptions | undefined) => ({
    id: call?.id ?? generateId(),
    stableId: call?.id !== undefined,
    timestamp: call?.timestamp ?? now(),
    source,
    actor,
  })

  const actorOf = (call: CallOptions | undefined): Actor => ({
    userId: call?.userId !== undefined ? call.userId : sessionUserId,
    anonymousId: call?.anonymousId ?? null,
  })

  const identityOf = (
    actor: Actor,
    call: CallOptions | undefined,
  ): SessionIdentity | null =>
    call?.userId !== undefined
      ? null
      : { actor, traits: actor.userId === null ? {} : sessionTraits }

  const consentUpdate = (): AnalyticsMessage => ({
    ...envelope({ userId: sessionUserId, anonymousId: null }, undefined),
    type: "consent",
    consent,
  })

  /** Reports the events among messages that will not leave. */
  const dropMessages = (
    messages: readonly (AnalyticsMessage | null)[],
    reason: DropReason,
  ) => {
    for (const message of messages) {
      if (message?.type === "track") drop(reason, message.event)
    }
  }

  const dropPending = (reason: DropReason) => {
    const dropped = pending
    pending = []
    dropMessages(
      dropped.map((call) => call.message),
      reason,
    )
  }

  /**
   * The reset or identify the tool needs before a message of this identity, from what it holds
   * now. An account must not inherit what the tool keeps for the one before it (a device or a
   * session id), any more than a visitor does.
   */
  const identityMessages = (
    identity: SessionIdentity | null,
  ): AnalyticsMessage[] => {
    if (identity === null) return []
    const { userId } = identity.actor
    if (held === userId && heldForSure) return []
    const reset: AnalyticsMessage[] =
      resetOwed || (held !== null && held !== userId)
        ? [
            {
              ...envelope(
                userId === null ? identity.actor : VISITOR,
                undefined,
              ),
              type: "reset",
            },
          ]
        : []
    if (userId === null) return reset
    return [
      ...reset,
      {
        ...envelope(identity.actor, undefined),
        type: "identify",
        traits: identity.traits,
      },
    ]
  }

  const onSent = (message: AnalyticsMessage) => {
    if (message.type === "reset") {
      held = null
      heldForSure = true
      resetOwed = false
    }
    if (message.type === "identify") {
      held = message.actor.userId
      heldForSure = true
    }
  }

  const onSendFailure = (message: AnalyticsMessage, error: unknown) => {
    // The tool may or may not have taken it: it is told again before the next message.
    if (message.type === "identify") {
      held = message.actor.userId
      heldForSure = false
    }
    if (message.type === "reset") {
      heldForSure = false
      resetOwed = true
    }
    reportError(error)
  }

  /** Sends messages in order and stops at the first failure: the rest was built on it. */
  const sendMessages = (
    adapter: AnalyticsAdapter,
    messages: readonly AnalyticsMessage[],
    start: number,
    since: number,
  ): void | Promise<void> => {
    const failed = (index: number, error: unknown) => {
      onSendFailure(messages[index], error)
      dropMessages(
        messages.slice(index + 1),
        since !== withdrawals ? "consent" : "adapter_failed",
      )
    }
    for (let index = start; index < messages.length; index += 1) {
      if (since !== withdrawals) {
        // Consent was withdrawn while the tool was taking an earlier message of this call.
        return dropMessages(messages.slice(index), "consent")
      }
      const message = messages[index]
      try {
        const result = adapter.send(message)
        if (isPromise<unknown>(result)) {
          return result.then(
            () => {
              onSent(message)
              return sendMessages(adapter, messages, index + 1, since)
            },
            (error: unknown) => failed(index, error),
          )
        }
        onSent(message)
      } catch (error) {
        return failed(index, error)
      }
    }
  }

  const sendCall = (
    adapter: AnalyticsAdapter,
    call: PendingCall,
  ): void | Promise<void> =>
    sendMessages(
      adapter,
      [
        ...identityMessages(call.identity),
        ...(call.message ? [call.message] : []),
      ],
      0,
      withdrawals,
    )

  /** For a withdrawal of consent: it does not wait behind what is being sent. */
  const sendAside = (adapter: AnalyticsAdapter, message: AnalyticsMessage) => {
    try {
      const result = adapter.send(message)
      if (!isPromise<unknown>(result)) return
      const sending: Promise<void> = result
        .then(undefined, reportError)
        .then(() => {
          aside.delete(sending)
        })
      aside.add(sending)
    } catch (error) {
      reportError(error)
    }
  }

  const onAdapterFailure = (error: unknown) => {
    // Start over on the next call.
    adapterState = { status: "idle" }
    dropPending("adapter_failed")
    reportError(error)
  }

  /** Starts the adapter when needed. Returns it when it is ready now. */
  const ensureAdapter = (): AnalyticsAdapter | Promise<void> | null => {
    if (adapterState.status === "ready") return adapterState.adapter
    if (adapterState.status === "loading") return null
    const configured = options.adapter
    if (configured === null) {
      dropPending("no_adapter")
      return null
    }
    if (typeof configured !== "function") {
      adapterState = { status: "ready", adapter: configured }
      return configured
    }
    try {
      const startedWith = consent.analytics
      const created = configured({ source, consent })
      if (created === null) {
        // No tool is configured yet: ask again on the next call.
        dropPending("no_adapter")
        return null
      }
      if (!isPromise<AnalyticsAdapter | null>(created)) {
        adapterState = { status: "ready", adapter: created }
        return created
      }
      adapterState = { status: "loading" }
      return created.then(
        (adapter) => {
          if (adapter === null) {
            adapterState = { status: "idle" }
            return dropPending("no_adapter")
          }
          adapterState = { status: "ready", adapter }
          if (consent.analytics !== startedWith) {
            // Consent changed while the tool was starting: it hears it before anything else.
            pending.unshift({ message: consentUpdate(), identity: null })
          }
          return pump()
        },
        (error: unknown) => onAdapterFailure(error),
      )
    } catch (error) {
      onAdapterFailure(error)
      return null
    }
  }

  /** Hands the waiting calls to the adapter, one after the other. */
  const pump = (): void | Promise<void> => {
    if (pumping) return
    // Nothing to send starts no tool: a flush or a shutdown of an unused client leaves it idle.
    if (pending.length === 0) return
    const adapter = ensureAdapter()
    if (adapter === null) return
    if (isPromise<unknown>(adapter)) {
      const starting: Promise<void> = adapter.finally(() => {
        // A send that started meanwhile owns `inFlight` now, and clears it itself.
        if (inFlight === starting) inFlight = null
      })
      inFlight = starting
      return starting
    }
    pumping = true
    while (pending.length > 0) {
      const call = pending.shift() as PendingCall
      const result = sendCall(adapter, call)
      if (isPromise<unknown>(result)) {
        const sending: Promise<void> = result.then(() => {
          pumping = false
          if (inFlight === sending) inFlight = null
          return pump()
        })
        inFlight = sending
        return sending
      }
    }
    pumping = false
  }

  const enqueue = (call: PendingCall) => {
    pending.push(call)
    if (pending.length > maxPending) {
      // The oldest call gives way. A consent update never does, nor a reset the caller asked for.
      const oldest = pending.findIndex(
        (waiting) =>
          waiting.message !== null && waiting.message.type !== "consent",
      )
      if (oldest !== -1) {
        const [dropped] = pending.splice(oldest, 1)
        dropMessages([dropped.message], "queue_full")
      }
    }
    void pump()
  }

  const track: AnalyticsClient<C, Side>["track"] = (name, properties, call) => {
    const definition = Object.prototype.hasOwnProperty.call(catalog, name)
      ? catalog[name]
      : undefined
    if (!definition) {
      violation({ kind: "unknown_event", event: name })
      return drop("invalid", name)
    }
    if (definition.emitter !== "both" && definition.emitter !== source) {
      violation({ kind: "wrong_emitter", event: name })
      return drop("invalid", name)
    }
    const sanitized = sanitizeProperties(
      definition.properties,
      properties as Readonly<Record<string, unknown>> | undefined,
    )
    for (const found of sanitized.violations) {
      violation({
        kind: `${found.reason}_property`,
        event: name,
        property: found.property,
      })
    }

    if (closed) return drop("closed", name)
    if (options.adapter === null) return drop("no_adapter", name)
    if (!isGranted(call?.consent)) return drop("consent", name)
    const actor = actorOf(call)
    if (actor.userId === null && !definition.anonymous) {
      return drop("no_actor", name)
    }
    // An event the server emits is an outcome: it is never sampled.
    const sampleRate =
      definition.emitter !== "web"
        ? 1
        : (options.sampling?.events?.[name] ??
          (definition.sampleRate < 1
            ? definition.sampleRate
            : (options.sampling?.default ?? 1)))
    const actorKey = actor.userId ?? actor.anonymousId ?? sessionSalt
    if (!isSampledIn(actorKey, name, sampleRate)) {
      return drop("sampled_out", name)
    }

    enqueue({
      identity: identityOf(actor, call),
      message: {
        ...envelope(actor, call),
        type: "track",
        event: name,
        version: definition.version,
        properties: sanitized.properties,
        sampleRate,
      },
    })
  }

  const sanitizeTraits = (
    event: string,
    traits: Readonly<Record<string, unknown>> | undefined,
  ) => {
    const sanitized = sanitizeProperties(traitSchema, traits)
    for (const found of sanitized.violations) {
      if (found.reason === "missing") continue
      violation({
        kind: `${found.reason}_property`,
        event,
        property: found.property,
      })
    }
    return sanitized.properties
  }

  const identify: AnalyticsClient<C, Side>["identify"] = (userId, traits) => {
    const kept = sanitizeTraits("identify", traits)
    if (closed) return
    sessionUserId = userId
    sessionTraits = userId === null ? {} : kept
  }

  const page: AnalyticsClient<C, Side>["page"] = (name, properties, call) => {
    if (!isSlug(name)) {
      violation({ kind: "invalid_name", event: "page" })
      return drop("invalid", "page")
    }
    if (closed) return drop("closed", "page")
    if (options.adapter === null) return drop("no_adapter", "page")
    if (!isGranted(call?.consent)) return drop("consent", "page")
    const actor = actorOf(call)
    if (actor.userId === null) return drop("no_actor", "page")
    enqueue({
      identity: identityOf(actor, call),
      message: {
        ...envelope(actor, call),
        type: "page",
        name,
        properties: sanitizeLoose(properties),
      },
    })
  }

  const group: AnalyticsClient<C, Side>["group"] = (
    groupType,
    groupId,
    traits,
    call,
  ) => {
    if (!isSlug(groupType) || typeof groupId !== "string" || groupId === "") {
      violation({ kind: "invalid_name", event: "group" })
      return drop("invalid", "group")
    }
    const kept = sanitizeTraits("group", traits)
    if (closed) return drop("closed", "group")
    if (options.adapter === null) return drop("no_adapter", "group")
    if (!isGranted(call?.consent)) return drop("consent", "group")
    const actor = actorOf(call)
    if (actor.userId === null) return drop("no_actor", "group")
    enqueue({
      identity: identityOf(actor, call),
      message: {
        ...envelope(actor, call),
        type: "group",
        groupType,
        groupId,
        traits: kept,
      },
    })
  }

  const reset: AnalyticsClient<C, Side>["reset"] = () => {
    if (closed) return
    sessionUserId = null
    sessionTraits = {}
    // Nothing to clear when the tool holds nobody and nothing on its way can change that.
    const quiet =
      pending.length === 0 && !pumping && adapterState.status !== "loading"
    if (held === null && quiet) return
    enqueue({ message: null, identity: { actor: VISITOR, traits: {} } })
  }

  const setConsent: AnalyticsClient<C, Side>["setConsent"] = (update) => {
    if (closed) return
    const next: ConsentState = { ...consent, ...update }
    if (next.analytics === consent.analytics) return
    consent = next
    // Only a started tool has anything to update. One that is starting hears it when it is ready.
    const started =
      adapterState.status === "ready" ? adapterState.adapter : null
    if (consent.analytics !== "granted") {
      // A withdrawal applies to what has not left yet, the rest of a call on its way included,
      // and the tool hears it now, not after what is being sent.
      withdrawals += 1
      // Whoever the tool holds is announced again, as they are then, once consent is back.
      heldForSure = false
      dropPending("consent")
      if (started) sendAside(started, consentUpdate())
      return
    }
    if (started) enqueue({ message: consentUpdate(), identity: null })
  }

  const settle = async (work: () => void | Promise<void>) => {
    try {
      await work()
    } catch (error) {
      reportError(error)
    }
  }

  /** The adapter there is something to flush or close in: one given ready-made, or one that started. */
  const liveAdapter = (): AnalyticsAdapter | null => {
    if (adapterState.status === "ready") return adapterState.adapter
    const configured = options.adapter
    return typeof configured === "function" ? null : configured
  }

  const idle = async () => {
    while (inFlight || aside.size > 0) {
      await settle(() => inFlight ?? undefined)
      await settle(() => Promise.all(aside).then(() => undefined))
    }
  }

  const flush = async (): Promise<void> => {
    await idle()
    await settle(() => pump())
    await idle()
    const adapter = liveAdapter()
    if (adapter) await settle(() => adapter.flush?.())
  }

  const shutdown = async (): Promise<void> => {
    if (closed) return
    await flush()
    closed = true
    // A call made while the flush was running would wait for ever: it is said to be dropped.
    dropPending("closed")
    const adapter = liveAdapter()
    if (adapter) await settle(() => adapter.shutdown?.())
  }

  return {
    track,
    identify,
    page,
    group,
    reset,
    setConsent,
    getConsent: () => consent,
    flush,
    shutdown,
  }
}

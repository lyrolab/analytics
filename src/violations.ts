import type { Violation } from "./client.js"

/** A call that does not match the catalog, raised where it is made. */
export class AnalyticsViolationError extends Error {
  constructor(readonly violation: Violation) {
    super(describeViolation(violation))
    this.name = "AnalyticsViolationError"
  }
}

export const describeViolation = (violation: Violation): string => {
  const subject = violation.property
    ? `"${violation.event}" property "${violation.property}"`
    : `"${violation.event}"`
  switch (violation.kind) {
    case "unknown_event":
      return `Analytics event ${subject} is not in the catalog`
    case "wrong_emitter":
      return `Analytics event ${subject} is not emitted from this side`
    case "undeclared_property":
      return `Analytics event ${subject} is not declared in the catalog`
    case "invalid_property":
      return `Analytics event ${subject} does not fit its declared kind`
    case "missing_property":
      return `Analytics event ${subject} is required and was left out`
    case "invalid_name":
      return `Analytics ${subject} call has an invalid name`
  }
}

/** An `onViolation` for tests: the mistake fails the test that makes it. */
export const throwOnViolation = (violation: Violation): never => {
  throw new AnalyticsViolationError(violation)
}

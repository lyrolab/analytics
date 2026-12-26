// What `fetch` refuses in a value, though `Headers` accepts some of it.
const REFUSED = /[^\t\x20-\x7e\x80-\xff]/

/** Leaves out the values that `fetch` would refuse: its error can show them, and the event is lost. */
export function usableHeaders(configured: Record<string, string>): Headers {
  const usable = new Headers()
  for (const [name, value] of Object.entries(configured)) {
    try {
      // An environment variable that is not set.
      if (typeof value !== "string" || REFUSED.test(value.trim()))
        throw new TypeError("not a header value")
      usable.set(name, value)
    } catch {
      console.error(
        `[analytics] The header "${name}" is not sent: its name or its value is not valid.`,
      )
    }
  }
  return usable
}

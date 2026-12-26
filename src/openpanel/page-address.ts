// The parameters OpenPanel 3 leaves out of the addresses it stores. Earlier versions store them.
const WORDS = new Set(
  "token accesstoken idtoken refreshtoken jwt password passwd pwd secret key apikey auth oauth authorization credential credentials sig signature otp session sessionid sid nonce magic reset invite".split(
    " ",
  ),
)
const WHOLE_NAMES = new Set(["code", "state", "pass"])
const PREFIX = /^(reset|magic|invite)/
const KEPT = /^(utm_.*|ref|gclid|fbclid|msclkid|ttclid|li_fat_id)$/i
const SEPARATORS = /[_\-.\s[\]]+/
const JWT = /^eyJ[\w-]*\.[\w-]+\.[\w-]*$/
const EMAIL = /^[^\s@]+@[^\s@]+$/

const isPrivate = (name: string, value: string): boolean => {
  if (KEPT.test(name)) return false
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(SEPARATORS)
  const joined = words.join("")
  return (
    WHOLE_NAMES.has(name.toLowerCase()) ||
    WORDS.has(joined) ||
    PREFIX.test(joined) ||
    words.some((word) => WORDS.has(word)) ||
    JWT.test(value) ||
    EMAIL.test(value)
  )
}

const decode = (text: string): string => {
  const spaced = text.replaceAll("+", " ")
  try {
    return decodeURIComponent(spaced).trim()
  } catch {
    return spaced.trim()
  }
}

/** Leaves out the fragment, the credentials and the parameters that may carry a code or a token. */
export const withoutSecrets = (address: string): string => {
  const [beforeFragment = ""] = address.split("#", 1)
  const [base = "", ...rest] = beforeFragment.split("?")
  const query = rest
    .join("?")
    .split("&")
    .filter((parameter) => {
      const [name = "", ...value] = parameter.split("=")
      return (
        parameter !== "" && !isPrivate(decode(name), decode(value.join("=")))
      )
    })
    .join("&")
  const cleaned = base.replace(/^([a-z][a-z0-9+.-]*:)?\/\/[^/]*@/i, "$1//")
  return query ? `${cleaned}?${query}` : cleaned
}

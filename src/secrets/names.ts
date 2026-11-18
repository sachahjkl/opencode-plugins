// Pure rules of the secrets plugin: no OpenCode import, so `bun test` covers them without a server.

export const NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/

export function isName(value: string): boolean {
  return NAME_PATTERN.test(value)
}

// The secret name is the variable name, so `$NAME` and `${NAME}` in a command are the only references.
export function referencedNames(command: string): Set<string> {
  const names = new Set<string>()
  for (const match of command.matchAll(/\$\{([A-Z][A-Z0-9_]{0,63})\}|\$([A-Z][A-Z0-9_]{0,63})/g)) {
    const name = match[1] ?? match[2]
    if (name) names.add(name)
  }
  return names
}

export interface ListedSecret {
  readonly name: string
  readonly description: string
}

// Parses the standard error of `secret-tool search --all`: one `attribute.<key> = <value>` line per attribute, item
// after item, with no separator. Each attribute occurs once per item, so a repeated key starts the next item. The
// values are on standard output, which the caller does not read.
export function parseSearchAttributes(stderr: string, service: string): ListedSecret[] {
  const items: Map<string, string>[] = []
  let current = new Map<string, string>()
  for (const line of stderr.split("\n")) {
    const match = /^attribute\.([^ ]+) = (.*)$/.exec(line)
    if (!match) continue
    const [, key = "", value = ""] = match
    if (current.has(key)) {
      items.push(current)
      current = new Map()
    }
    current.set(key, value)
  }
  if (current.size > 0) items.push(current)
  const secrets: ListedSecret[] = []
  for (const item of items) {
    const name = item.get("name")
    if (item.get("service") !== service || !name || !isName(name)) continue
    secrets.push({ name, description: item.get("description") ?? "" })
  }
  return secrets.sort((a, b) => a.name.localeCompare(b.name))
}

// Values shorter than this match too much ordinary text to be replaced.
export const MIN_REDACTED_LENGTH = 8

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

interface Entry {
  readonly name: string
  readonly pattern: RegExp
}

export class Redactor {
  readonly #values = new Map<string, Entry>()

  add(name: string, value: string): void {
    if (value.length < MIN_REDACTED_LENGTH) return
    // Whole words only: a value inside a longer word is ordinary text, and replacing it there tells the model which
    // letters the value has.
    const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(value)}(?![A-Za-z0-9_])`, "g")
    this.#values.set(value, { name, pattern })
  }

  get size(): number {
    return this.#values.size
  }

  redact(text: string): string {
    let result = text
    // Longest first, so that a value that contains another one is replaced whole.
    const values = [...this.#values.keys()].sort((a, b) => b.length - a.length)
    for (const value of values) {
      if (!result.includes(value)) continue
      const entry = this.#values.get(value)
      if (entry) result = result.replace(entry.pattern, `[secret:${entry.name}]`)
    }
    return result
  }

  // Replaces the values in every string of a JSON-like value, in place for objects and arrays.
  redactDeep<T>(value: T): T {
    if (this.#values.size === 0) return value
    if (typeof value === "string") return this.redact(value) as T
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) value[index] = this.redactDeep(value[index])
      return value
    }
    if (value !== null && typeof value === "object") {
      const record = value as Record<string, unknown>
      for (const key of Object.keys(record)) record[key] = this.redactDeep(record[key])
      return value
    }
    return value
  }
}

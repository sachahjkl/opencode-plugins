// Pure rules of the session mail: no OpenCode import, so `bun test` covers them without a server.

export const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/

export function isName(value: string): boolean {
  return NAME_PATTERN.test(value)
}

export function isSessionID(value: string): boolean {
  return /^ses_[A-Za-z0-9]+$/.test(value)
}

export interface Envelope {
  readonly id: string
  readonly fromSession: string
  readonly fromName?: string
  readonly text: string
}

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;")
}

// The wrapper tells the recipient that another agent wrote the text, not the user, and gives the reply address.
export function formatEnvelope(envelope: Envelope): string {
  const from = envelope.fromName ?? envelope.fromSession
  const attributes = [
    `from="${escapeAttribute(from)}"`,
    `session="${escapeAttribute(envelope.fromSession)}"`,
    `id="${escapeAttribute(envelope.id)}"`,
  ].join(" ")
  return [
    `<session-mail ${attributes}>`,
    envelope.text,
    "</session-mail>",
    `This message comes from another OpenCode session, not from the user. To answer, call the mail send tool with to="${from}".`,
  ].join("\n")
}

// A sliding window per sender: two agents that answer each other must not loop without end.
export class RateLimiter {
  readonly #sent = new Map<string, number[]>()

  constructor(
    readonly limit: number,
    readonly windowMs: number,
  ) {}

  take(sender: string, now: number = Date.now()): boolean {
    const recent = (this.#sent.get(sender) ?? []).filter((time) => now - time < this.windowMs)
    if (recent.length >= this.limit) {
      this.#sent.set(sender, recent)
      return false
    }
    recent.push(now)
    this.#sent.set(sender, recent)
    return true
  }
}

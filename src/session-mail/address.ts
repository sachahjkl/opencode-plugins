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
  readonly kind: string
  readonly parent?: string | null
  readonly expires?: number | null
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
    ...(envelope.expires ? [`deadline="${new Date(envelope.expires).toISOString()}"`] : []),
  ].join(" ")
  const reply =
    envelope.kind === "announcement"
      ? "Announcement only. No reply is needed."
      : `To reply, call mail.reply with id="${envelope.id}".`
  return [
    `<session-mail ${attributes} kind="${envelope.kind}"${envelope.parent ? ` in-reply-to="${envelope.parent}"` : ""}>`,
    envelope.text,
    "</session-mail>",
    `Another OpenCode session sent this message, not the user. ${reply}`,
  ].join("\n")
}

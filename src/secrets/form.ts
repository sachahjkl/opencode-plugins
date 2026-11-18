import { basename } from "node:path"
import type { Plugin } from "@opencode/plugin"

// The plugin context has no form API; the public CLI reaches the same server with its own discovery and
// authentication. The payloads hold no secret: the CLI writes its arguments to opencode.log.
export class Forms {
  readonly #bin: string

  constructor(bin?: string) {
    // Inside the server, the executable is the opencode binary itself, which avoids a PATH lookup.
    this.#bin = bin ?? (basename(process.execPath).startsWith("opencode") ? process.execPath : "opencode")
  }

  async #api(method: string, path: string, data?: unknown): Promise<unknown> {
    const args = [this.#bin, "api", method, path]
    if (data !== undefined) args.push("--data", JSON.stringify(data))
    const child = Bun.spawn(args, { stdin: "ignore", stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    if (code !== 0) throw new Error(`opencode api ${method} ${path} failed: ${stderr.trim() || stdout.trim()}`)
    return stdout.trim() === "" ? undefined : JSON.parse(stdout)
  }

  async create(sessionID: string, payload: unknown): Promise<string> {
    const response = (await this.#api("post", `/api/session/${sessionID}/form`, payload)) as { data?: { id?: string } }
    const id = response?.data?.id
    if (!id) throw new Error("the server returned no form ID")
    return id
  }

  async cancel(sessionID: string, formID: string): Promise<void> {
    await this.#api("delete", `/api/session/${sessionID}/form/${formID}`)
  }
}

export type FormOutcome = { readonly status: "answered"; readonly value: string } | { readonly status: "cancelled" }

type Context = Parameters<Plugin.Plugin["setup"]>[0]

// Ask the user one string through a form and wait for the answer.
export async function askString(
  ctx: Context,
  forms: Forms,
  sessionID: string,
  form: { title: string; field: Record<string, unknown> },
  signal: AbortSignal,
): Promise<FormOutcome> {
  const stop = new AbortController()
  const onAbort = () => stop.abort()
  signal.addEventListener("abort", onAbort)
  const events = ctx.event.subscribe({ types: ["form.replied", "form.cancelled"], signal: stop.signal })
  const iterator = events[Symbol.asyncIterator]()
  // Start the subscription before the form exists, so that an answer cannot arrive before the listener.
  let next = iterator.next()
  let formID: string | undefined
  let settled = false
  try {
    formID = await forms.create(sessionID, {
      title: form.title,
      metadata: { secrets: true },
      fields: [{ key: "value", type: "string", required: true, minLength: 1, ...form.field }],
    })
    for (;;) {
      const result = await next
      if (result.done) throw new Error("the request stopped before an answer")
      const event = result.value
      if (event.data.id === formID) {
        settled = true
        if (event.type === "form.replied") {
          const value = (event.data.answer as Record<string, unknown>).value
          if (typeof value === "string" && value.length > 0) return { status: "answered", value }
        }
        return { status: "cancelled" }
      }
      next = iterator.next()
    }
  } finally {
    signal.removeEventListener("abort", onAbort)
    stop.abort()
    await iterator.return?.().catch(() => {})
    // A stopped tool call must not leave a form that waits for an answer nobody reads.
    if (formID && !settled) await forms.cancel(sessionID, formID).catch(() => {})
  }
}

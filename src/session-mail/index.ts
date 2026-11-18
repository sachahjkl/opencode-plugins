import { randomUUID } from "node:crypto"
import { Plugin } from "@opencode/plugin"
import { formatEnvelope, isName, isSessionID, RateLimiter } from "./address.ts"
import { Registry } from "./registry.ts"

const NAMESPACE = "mail"

function text(input: unknown, key: string): string | undefined {
  const value = (input as Record<string, unknown>)[key]
  return typeof value === "string" ? value.trim() : undefined
}

export default Plugin.define({
  id: "session-mail",
  async setup(ctx) {
    const registry = new Registry(typeof ctx.options.directory === "string" ? ctx.options.directory : undefined)
    const limit = typeof ctx.options.maxPerWindow === "number" ? ctx.options.maxPerWindow : 30
    const windowMs = typeof ctx.options.windowMinutes === "number" ? ctx.options.windowMinutes * 60_000 : 600_000
    const limiter = new RateLimiter(limit, windowMs)

    const session = async (sessionID: string) => {
      try {
        return await ctx.session.get({ sessionID })
      } catch {
        return undefined
      }
    }
    const isLive = async (sessionID: string) => (await session(sessionID)) !== undefined

    // A name of a deleted session is removed when someone uses it, so a stale name never receives mail.
    const resolve = async (address: string): Promise<string> => {
      if (isSessionID(address)) {
        if (await isLive(address)) return address
        throw new Error(`no session ${address}`)
      }
      const name = address.toLowerCase()
      if (!isName(name)) throw new Error(`"${address}" is neither a session ID (ses_...) nor a valid name`)
      const sessionID = await registry.resolve(name)
      if (!sessionID)
        throw new Error(
          `no session has the name "${name}". Call the peers tool of the ${NAMESPACE} namespace to see the names.`,
        )
      if (await isLive(sessionID)) return sessionID
      await registry.remove(name)
      throw new Error(`the session of "${name}" no longer exists; the name is free again`)
    }

    const describe = async (sessionID: string, name?: string) => {
      const info = await session(sessionID)
      const parts = [name ? `${name} (${sessionID})` : sessionID]
      if (info?.title) parts.push(`"${info.title}"`)
      if (info?.location?.directory) parts.push(info.location.directory)
      return parts.join(" - ")
    }

    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: NAMESPACE,
        description:
          "Messages between OpenCode sessions. Each session has an address: its session ID, or a name that it claims.",
      })

      editor.add({
        name: "whoami",
        description: "Return the address of this session: its session ID and its name, if it has one.",
        input: { type: "object", properties: {}, additionalProperties: false },
        options: { namespace: NAMESPACE },
        execute: async (_input, context) => {
          const name = await registry.nameOf(context.sessionID)
          return {
            content: name
              ? `name: ${name}\nsession: ${context.sessionID}`
              : `session: ${context.sessionID}\nThis session has no name. Call the name tool of the ${NAMESPACE} namespace to claim one.`,
          }
        },
      })

      editor.add({
        name: "name",
        description:
          "Claim a name for this session, so that other sessions can send messages to it. A name is 2 to 32 characters: lowercase letters, digits and '-'. A session has one name; a new claim replaces the old one.",
        input: {
          type: "object",
          properties: { name: { type: "string", description: "The name to claim, for example 'wren-build'." } },
          required: ["name"],
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE },
        execute: async (input, context) => {
          const name = (text(input, "name") ?? "").toLowerCase()
          if (!isName(name)) throw new Error(`invalid name "${name}": use 2 to 32 lowercase letters, digits and '-'`)
          const result = await registry.claim(name, context.sessionID, isLive)
          if (result.status === "taken") throw new Error(`the name "${name}" belongs to ${await describe(result.by)}`)
          return {
            content: result.released
              ? `This session is now "${name}". The old name "${result.released}" is free.`
              : `This session is now "${name}".`,
          }
        },
      })

      editor.add({
        name: "peers",
        description:
          "List the sessions that have a name. With recent: true, also list the recent top-level sessions without a name (reachable by session ID).",
        input: {
          type: "object",
          properties: { recent: { type: "boolean", description: "Also list recent sessions without a name." } },
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE },
        execute: async (input, context) => {
          const entries = await registry.list()
          const lines: string[] = []
          for (const entry of entries) {
            if (!(await isLive(entry.sessionID))) {
              await registry.remove(entry.name)
              continue
            }
            const self = entry.sessionID === context.sessionID ? " (this session)" : ""
            lines.push(`- ${await describe(entry.sessionID, entry.name)}${self}`)
          }
          if ((input as { recent?: boolean }).recent === true) {
            const named = new Set(entries.map((entry) => entry.sessionID))
            const page = await ctx.session.list({ limit: 20, parentID: null, order: "desc" })
            for (const info of page.data) {
              if (named.has(info.id) || info.id === context.sessionID) continue
              lines.push(`- ${info.id} - "${info.title ?? ""}" - ${info.location.directory}`)
            }
          }
          return { content: lines.length > 0 ? lines.join("\n") : "No session has a name." }
        },
      })

      editor.add({
        name: "send",
        description:
          "Send a message to another session. 'to' is a name or a session ID. With mode 'wake' (default), the message becomes a turn of the recipient: it starts now if idle, or after its current work. With mode 'notice', the recipient sees it at its next turn and does not start.",
        input: {
          type: "object",
          properties: {
            to: { type: "string", description: "A name (see peers) or a session ID (ses_...)." },
            text: { type: "string", description: "The message." },
            mode: { type: "string", enum: ["wake", "notice"], description: "Default: wake." },
          },
          required: ["to", "text"],
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE },
        execute: async (input, context) => {
          const to = text(input, "to") ?? ""
          const body = text(input, "text") ?? ""
          if (body.length === 0) throw new Error("the message is empty")
          const target = await resolve(to)
          if (target === context.sessionID) throw new Error("a session cannot send a message to itself")
          if (!limiter.take(context.sessionID)) {
            throw new Error(`this session sent ${limit} messages in the window; wait before you send more`)
          }
          const id = randomUUID().slice(0, 8)
          const fromName = await registry.nameOf(context.sessionID)
          const message = formatEnvelope({ id, fromSession: context.sessionID, fromName, text: body })
          const metadata = { sessionMail: { id, from: context.sessionID, ...(fromName ? { fromName } : {}) } }
          if ((input as { mode?: string }).mode === "notice") {
            await ctx.session.synthetic({
              sessionID: target,
              text: message,
              description: `Message from ${fromName ?? context.sessionID}`,
              metadata,
              resume: false,
            })
          } else {
            await ctx.session.prompt({ sessionID: target, text: message, delivery: "queue", metadata })
          }
          return {
            content: `Sent message ${id} to ${await describe(target, isName(to.toLowerCase()) ? to.toLowerCase() : undefined)}.`,
          }
        },
      })
    })
  },
})

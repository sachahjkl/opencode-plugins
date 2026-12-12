import { randomUUID } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { Plugin } from "@opencode/plugin"
import { formatEnvelope, isName, isSessionID } from "./address.ts"
import { Api, projectOf } from "./api.ts"
import { expandPath, iconDataURI, imageType, parseModel } from "./project.ts"
import { type Letter, Registry } from "./registry.ts"
import { Mail } from "./rpc.ts"

const NAMESPACE = "mail"
const PROJECT_NAMESPACE = "project"

function text(input: unknown, key: string): string | undefined {
  const value = (input as Record<string, unknown>)[key]
  return typeof value === "string" ? value.trim() : undefined
}

export default Plugin.define({
  id: "session-mail",
  async setup(ctx) {
    const registry = await Registry.open(typeof ctx.options.directory === "string" ? ctx.options.directory : undefined)
    const limit = typeof ctx.options.maxPerWindow === "number" ? ctx.options.maxPerWindow : 30
    const windowMs = typeof ctx.options.windowMinutes === "number" ? ctx.options.windowMinutes * 60_000 : 600_000
    const api = new Api(typeof ctx.options.opencode === "string" ? ctx.options.opencode : undefined)

    const directoryOf = async (input: string) => {
      const directory = expandPath(input, homedir())
      const info = await stat(directory).catch(() => undefined)
      if (!info?.isDirectory()) throw new Error(`${directory} is not a directory`)
      return directory
    }

    const session = async (sessionID: string) => {
      try {
        return await ctx.session.get({ sessionID })
      } catch (error) {
        if ((error as { _tag?: string })?._tag === "SessionNotFoundError") return undefined
        throw error
      }
    }
    const isLive = async (id: string) => (await session(id)) !== undefined
    const resolve = async (address: string) => {
      const name = address.toLowerCase()
      const id = isSessionID(address) ? address : registry.resolve(name)
      if (!id) throw new Error(`unknown mail address: ${address}`)
      if (await isLive(id)) return id
      if (isName(name)) registry.remove(name, id)
      throw new Error(`no session ${id}`)
    }
    const active = async () => {
      const result = (await api.call("get", "/api/session/active")) as { data: Record<string, { type: string }> }
      return new Set(Object.keys(result.data).filter((id) => isSessionID(id) && result.data[id]?.type === "running"))
    }
    const describe = (id: string, name = registry.nameOf(id)) => (name ? `${name} (${id})` : id)

    const deliver = async (
      sender: string,
      recipient: string,
      body: string,
      mode: "wake" | "notice" | "start",
      kind: Letter["kind"] = "message",
      parent: string | null = null,
      timeout?: number,
    ) => {
      if (!body) throw new Error("the message is empty")
      const id = randomUUID()
      const fromName = registry.nameOf(sender)
      const created = Date.now()
      const expires = timeout ? created + timeout * 1000 : null
      const message = formatEnvelope({ id, fromSession: sender, fromName, text: body, kind, parent, expires })
      const metadata = { sessionMail: { id, from: sender, ...(fromName ? { fromName } : {}), kind, parent } }
      registry.reserve({ id, sender, recipient, body, kind, parent, created, expires }, limit, windowMs)
      try {
        if (mode === "start") {
          await ctx.session.prompt({ sessionID: recipient, text: message, metadata, delivery: "steer" })
        } else {
          await ctx.session.synthetic({
            sessionID: recipient,
            text: message,
            metadata,
            description: fromName ? `Mail · ${fromName}` : "Mail",
            delivery: "steer",
            resume: mode === "wake",
          })
        }
      } catch (error) {
        registry.reject(id)
        throw error
      }
      registry.accept(id)
      return id
    }

    const messages = (sessionID: string, pending = false, before?: string) =>
      registry.inbox(sessionID, pending, before).map((row) => {
        const peer = row.sender === sessionID ? `to ${describe(row.recipient)}` : `from ${describe(row.sender)}`
        const title = `${new Date(row.created).toISOString()} ${row.kind} ${peer} · ${row.state}`
        const body = `${row.body}\n\nID: ${row.id}${row.parent ? `\nIn reply to: ${row.parent}` : ""}${row.expires ? `\nDeadline: ${new Date(row.expires).toISOString()}` : ""}`
        return { id: row.id, title, body }
      })

    await ctx.rpc.register(Mail, {
      inbox: async (input) => {
        const { sessionID, before } = input as { sessionID: string; before?: string }
        return { messages: messages(sessionID, false, before) }
      },
    })

    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: NAMESPACE,
        description:
          "Messages between OpenCode sessions, and new top-level sessions. Each session has an address: its session ID, or a name that it claims. Start a dedicated session, not a subagent, for work in another project or work that lasts beyond the current task.",
      })

      editor.add({
        name: "whoami",
        description: "Return the address of this session: its session ID and its name, if it has one.",
        input: { type: "object", properties: {}, additionalProperties: false },
        options: { namespace: NAMESPACE },
        execute: async (_input, context) => {
          const name = registry.nameOf(context.sessionID)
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
          if (result.status === "taken") throw new Error(`the name "${name}" belongs to ${describe(result.by)}`)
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
          "List named and running sessions with project directory, activity and incoming questions. Set recent to include recent idle sessions.",
        input: {
          type: "object",
          properties: { recent: { type: "boolean" } },
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE },
        execute: async (input, context) => {
          const running = await active()
          const ids = new Set([...registry.list().map((entry) => entry.sessionID), ...running])
          const pending = registry.pending()
          const recent = (input as { recent?: boolean }).recent
            ? (await ctx.session.list({ limit: 20, parentID: null, order: "desc" })).data
            : []
          const known = new Map(recent.map((info) => [info.id, info]))
          for (const id of known.keys()) ids.add(id)
          const lines = await Promise.all(
            [...ids].map(async (id) => {
              const info = known.get(id) ?? (await session(id))
              if (!info) return undefined
              const self = id === context.sessionID ? " (this session)" : ""
              return `${describe(id)}${self} · ${running.has(id) ? "running" : "idle"} · ${pending.get(id) ?? 0} pending · ${info.title ?? ""} · ${info.location.directory}`
            }),
          )
          return { content: lines.filter(Boolean).join("\n") || "No sessions found." }
        },
      })

      editor.add({
        name: "ask",
        description:
          "Ask another session a question. Continue working. Its reply steers this session. A deadline expires the question without waking you.",
        input: {
          type: "object",
          properties: {
            to: { type: "string", description: "Name or session ID." },
            text: { type: "string" },
            timeoutSeconds: {
              type: "integer",
              minimum: 1,
              maximum: 2592000,
              description: "Optional deadline, in seconds from now.",
            },
          },
          required: ["to", "text"],
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE },
        execute: async (input, context) => {
          const target = await resolve(text(input, "to") ?? "")
          const timeout = (input as { timeoutSeconds?: number }).timeoutSeconds
          const id = await deliver(
            context.sessionID,
            target,
            text(input, "text") ?? "",
            "wake",
            "question",
            null,
            timeout,
          )
          return { content: `Question ${id} accepted by ${describe(target)}. Continue working.` }
        },
      })

      editor.add({
        name: "reply",
        description:
          "Reply to an incoming message ID. The original sender receives the reply even after a rename. A question accepts one answer.",
        input: {
          type: "object",
          properties: { id: { type: "string" }, text: { type: "string" } },
          required: ["id", "text"],
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE },
        execute: async (input, context) => {
          const original = registry.original(text(input, "id") ?? "", context.sessionID)
          const id = await deliver(
            context.sessionID,
            original.sender,
            text(input, "text") ?? "",
            "wake",
            original.kind === "question" ? "answer" : "message",
            original.id,
          )
          return { content: `Reply ${id} accepted by ${describe(original.sender)}.` }
        },
      })

      editor.add({
        name: "inbox",
        description:
          "Read up to 50 received and sent messages, newest first. Filter pending questions or pass the oldest ID as before.",
        input: {
          type: "object",
          properties: { pending: { type: "boolean" }, before: { type: "string" } },
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE },
        execute: async (input, context) => {
          const rows = messages(context.sessionID, (input as { pending?: boolean }).pending, text(input, "before"))
          return { content: rows.map((row) => `${row.title}\n${row.body}`).join("\n\n") || "No messages." }
        },
      })

      editor.add({
        name: "broadcast",
        description:
          "Send a one-way announcement to running sessions or a list of names and IDs. Excludes this session and duplicate recipients. Reports individual failures.",
        input: {
          type: "object",
          properties: {
            to: {
              oneOf: [
                { type: "string", enum: ["active"] },
                { type: "array", items: { type: "string" }, minItems: 1 },
              ],
              description: "Use active for all running sessions.",
            },
            text: { type: "string" },
          },
          required: ["to", "text"],
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE },
        execute: async (input, context) => {
          const { to } = input as { to: "active" | string[] }
          const body = text(input, "text")
          if (!body) throw new Error("the message is empty")
          const targets = new Set<string>()
          const results: string[] = []
          if (to === "active") {
            for (const id of await active()) targets.add(id)
          } else {
            for (const address of new Set(to)) {
              try {
                targets.add(await resolve(address.trim()))
              } catch (error) {
                results.push(`${address}: ${error}`)
              }
            }
          }
          targets.delete(context.sessionID)
          for (const target of targets) {
            try {
              const id = await deliver(context.sessionID, target, body, "wake", "announcement")
              results.push(`${target}: accepted ${id}`)
            } catch (error) {
              results.push(`${target}: ${error}`)
            }
          }
          return { content: results.join("\n") || "No other active sessions." }
        },
      })

      editor.add({
        name: "send",
        description:
          "Send a message to another session. 'to' is a name or a session ID. Mode 'wake' (default) starts an idle session or steers a busy session before its next model call. Mode 'notice' leaves the message for the next turn without starting the session.",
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
          const mode = (input as { mode?: string }).mode === "notice" ? "notice" : "wake"
          const id = await deliver(context.sessionID, target, body, mode)
          return {
            content: `Sent message ${id} to ${describe(target)}.`,
          }
        },
      })

      editor.add({
        name: "start",
        description:
          "Start a new top-level session in a project folder, as the user does in a client, and optionally send it a first message. Use this instead of a subagent when the work belongs to another project, lasts beyond the current task, or the user will follow it on its own. The new session appears in the session list, keeps its own history, and can answer you by mail. A subagent stays inside this session and reports only to it.",
        input: {
          type: "object",
          properties: {
            directory: {
              type: "string",
              description: "Absolute path of the project folder, for example ~/Projects/ardoise.",
            },
            name: { type: "string", description: "A mail name for the new session, for example 'ardoise'." },
            title: {
              type: "string",
              description: "The session title. Without it, OpenCode makes one from the first message.",
            },
            text: {
              type: "string",
              description:
                "The first message: the task, with the context that the new session needs. Without it, the session waits.",
            },
            model: { type: "string", description: "providerID/modelID. Default: the model of this session." },
            agent: { type: "string", description: "Default: the default agent of the server." },
          },
          required: ["directory"],
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE, pinned: true },
        execute: async (input, context) => {
          const directory = await directoryOf(text(input, "directory") ?? "")
          const name = text(input, "name")?.toLowerCase()
          if (name !== undefined && !isName(name)) {
            throw new Error(`invalid name "${name}": use 2 to 32 lowercase letters, digits and '-'`)
          }
          // Check the name before the session exists, so that a taken name does not leave an orphan session.
          if (name !== undefined) {
            const holder = registry.resolve(name)
            if (holder && (await isLive(holder))) throw new Error(`the name "${name}" belongs to ${describe(holder)}`)
          }
          const modelText = text(input, "model")
          const caller = await session(context.sessionID)
          const model = modelText ? parseModel(modelText) : caller?.model
          const agent = text(input, "agent")
          const title = text(input, "title")
          const created = await ctx.session.create({
            location: { directory },
            ...(title ? { title } : {}),
            ...(agent ? { agent } : {}),
            ...(model ? { model: { providerID: model.providerID, id: model.id } } : {}),
            metadata: { sessionMail: { startedBy: context.sessionID } },
          })
          const lines = [`Started session ${created.id} in ${directory}.`]
          if (name !== undefined) {
            const claim = await registry.claim(name, created.id, isLive).catch((error) => {
              throw new Error(`Session ${created.id} exists without its first message. Cannot claim ${name}: ${error}`)
            })
            lines.push(
              claim.status === "claimed"
                ? `Its mail name is "${name}".`
                : `The name "${name}" was taken meanwhile; use the session ID.`,
            )
          }
          const body = text(input, "text") ?? ""
          if (body.length > 0) {
            let id: string
            try {
              id = await deliver(context.sessionID, created.id, body, "start")
            } catch (error) {
              throw new Error(
                `Session ${created.id} exists. First message failed: ${error}. Retry with mail.send to this ID.`,
              )
            }
            lines.push(`It received message ${id} and starts now. It can answer you by mail.`)
          } else {
            lines.push("It has no message yet and waits.")
          }
          return { content: lines.join(" ") }
        },
      })

      editor.namespace({
        name: PROJECT_NAMESPACE,
        description:
          "The display settings of OpenCode projects: name, color and image, as the user sets them in a client.",
      })

      editor.add({
        name: "update",
        description:
          "Change the name, the color or the image of a project. The image is a PNG, SVG, JPEG or WebP file of 90 KiB or less, for example the logo of the project at 256x256. An empty icon removes the image that was set before.",
        input: {
          type: "object",
          properties: {
            directory: { type: "string", description: "The project folder. Default: the folder of this session." },
            name: { type: "string", description: "The display name. An empty string removes it." },
            icon: { type: "string", description: "Path of the image file. An empty string removes the chosen image." },
            color: { type: "string", description: "The icon color, for example '#3b82f6'." },
          },
          additionalProperties: false,
        },
        options: { namespace: PROJECT_NAMESPACE },
        execute: async (input, context) => {
          const raw = input as { directory?: string; name?: string; icon?: string; color?: string }
          if (raw.name === undefined && raw.icon === undefined && raw.color === undefined) {
            throw new Error("give at least one of name, icon or color")
          }
          const caller = await session(context.sessionID)
          const directory = raw.directory?.trim()
            ? await directoryOf(raw.directory)
            : (caller?.location?.directory ?? ctx.location.directory)
          const project = await projectOf(api, directory)
          // The server merges the fields of icon: a field that is absent stays, an empty string removes it.
          const patch: { name?: string; icon?: Record<string, string> } = {}
          if (raw.name !== undefined) patch.name = raw.name.trim()
          if (raw.icon !== undefined || raw.color !== undefined) {
            const icon: Record<string, string> = {}
            if (raw.icon !== undefined) {
              const path = raw.icon.trim()
              icon.override =
                path === ""
                  ? ""
                  : iconDataURI(new Uint8Array(await readFile(expandPath(path, homedir()))), imageType(path))
            }
            if (raw.color !== undefined) icon.color = raw.color.trim()
            patch.icon = icon
          }
          await api.call("patch", `/api/project/${project.id}`, patch)
          const changed = Object.keys(patch).join(" and ")
          return { content: `Updated the ${changed} of the project ${project.canonical}.` }
        },
      })
    })
    return () => registry.close()
  },
})

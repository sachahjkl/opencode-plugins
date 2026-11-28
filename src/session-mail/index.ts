import { randomUUID } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { Plugin } from "@opencode/plugin"
import { formatEnvelope, isName, isSessionID, RateLimiter } from "./address.ts"
import { Api, projectOf } from "./api.ts"
import { expandPath, iconDataURI, imageType, parseModel } from "./project.ts"
import { Registry } from "./registry.ts"

const NAMESPACE = "mail"
const PROJECT_NAMESPACE = "project"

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
    const api = new Api(typeof ctx.options.opencode === "string" ? ctx.options.opencode : undefined)

    const directoryOf = async (input: string): Promise<string> => {
      const directory = expandPath(input, homedir())
      const info = await stat(directory).catch(() => undefined)
      if (!info?.isDirectory()) throw new Error(`${directory} is not a directory`)
      return directory
    }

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

    // One path for every message, so that a first message from start and a message from send look the same.
    const deliver = async (from: string, target: string, body: string, mode: "wake" | "notice") => {
      if (target === from) throw new Error("a session cannot send a message to itself")
      if (!limiter.take(from)) {
        throw new Error(`this session sent ${limit} messages in the window; wait before you send more`)
      }
      const id = randomUUID().slice(0, 8)
      const fromName = await registry.nameOf(from)
      const message = formatEnvelope({ id, fromSession: from, fromName, text: body })
      const metadata = { sessionMail: { id, from, ...(fromName ? { fromName } : {}) } }
      if (mode === "notice") {
        await ctx.session.synthetic({
          sessionID: target,
          text: message,
          description: `Message from ${fromName ?? from}`,
          metadata,
          resume: false,
        })
      } else {
        await ctx.session.prompt({ sessionID: target, text: message, delivery: "queue", metadata })
      }
      return id
    }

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
          const mode = (input as { mode?: string }).mode === "notice" ? "notice" : "wake"
          const id = await deliver(context.sessionID, target, body, mode)
          return {
            content: `Sent message ${id} to ${await describe(target, isName(to.toLowerCase()) ? to.toLowerCase() : undefined)}.`,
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
            const holder = await registry.resolve(name)
            if (holder && (await isLive(holder)))
              throw new Error(`the name "${name}" belongs to ${await describe(holder)}`)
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
            const claim = await registry.claim(name, created.id, isLive)
            lines.push(
              claim.status === "claimed"
                ? `Its mail name is "${name}".`
                : `The name "${name}" was taken meanwhile; use the session ID.`,
            )
          }
          const body = text(input, "text") ?? ""
          if (body.length > 0) {
            const id = await deliver(context.sessionID, created.id, body, "wake")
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
  },
})

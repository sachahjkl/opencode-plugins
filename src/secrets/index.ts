import { Plugin } from "@opencode/plugin"
import { askString, Forms } from "./form.ts"
import { isName, Redactor, referencedNames } from "./names.ts"
import { createStore, parseStoreConfig } from "./store.ts"

const NAMESPACE = "secret"

function field(input: unknown, key: string): string {
  const value = (input as Record<string, unknown>)[key]
  return typeof value === "string" ? value.trim() : ""
}

function requireName(input: unknown): string {
  const name = field(input, "name")
  if (!isName(name)) throw new Error(`invalid name "${name}": use an environment variable name, such as GITHUB_TOKEN`)
  return name
}

export default Plugin.define({
  id: "secrets",
  async setup(ctx) {
    const config = parseStoreConfig(ctx.options)
    const store = createStore(config)
    const storeLabel =
      config.backend === "keyring"
        ? "Stored in the system keyring. The agent does not see it."
        : "Stored in OpenBao. The agent does not see it."
    const forms = new Forms(typeof ctx.options.opencode === "string" ? ctx.options.opencode : undefined)
    const redactor = new Redactor()

    // The names of the stored secrets. The shell hook looks up only these names, so `$HOME` or `$PATH` in a command
    // does not start a store lookup. Our own tools keep the set current; a secret added outside OpenCode appears
    // at the next secret_list.
    const known = new Set<string>()
    const refresh = async () => {
      const secrets = await store.list()
      known.clear()
      for (const secret of secrets) known.add(secret.name)
      return secrets
    }
    // Not awaited: a slow or absent store must not delay OpenCode.
    void refresh().catch((error) => console.error(`[secrets] cannot read the secret store: ${error}`))

    const read = async (name: string) => {
      const value = await store.lookup(name)
      if (value !== undefined) redactor.add(name, value)
      return value
    }

    await ctx.shell.hook("create.before", async (event) => {
      for (const name of referencedNames(event.command)) {
        if (!known.has(name)) continue
        const value = await read(name)
        if (value !== undefined) event.env[name] = value
      }
    })

    await ctx.tool.hook("execute.after", (event) => {
      if (event.status !== "completed" || redactor.size === 0) return
      event.result = redactor.redactDeep({ ...event.result })
    })

    // The last guard: whatever path a value took into the history, the model request gets the placeholder.
    await ctx.session.hook("context", (event) => {
      if (redactor.size === 0) return
      redactor.redactDeep(event.messages)
    })

    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: NAMESPACE,
        description:
          "Secrets in a secret store (the system keyring or OpenBao). The agent never sees a value: a shell command that names $NAME gets the secret NAME as an environment variable.",
      })

      editor.add({
        name: "list",
        description: "List the stored secrets: names and descriptions, never values.",
        input: { type: "object", properties: {}, additionalProperties: false },
        options: { namespace: NAMESPACE },
        execute: async () => {
          const secrets = await refresh()
          if (secrets.length === 0) return { content: "No secret is stored." }
          return {
            content: secrets
              .map((secret) => `- ${secret.name}${secret.description ? `: ${secret.description}` : ""}`)
              .join("\n"),
          }
        },
      })

      editor.add({
        name: "request",
        description:
          "Ask the user for a secret through a form, and store it in the secret store. The value is not returned. After this, use $NAME in shell commands: the shell gets the value as an environment variable. Call the list tool of this namespace first: do not ask again for a secret that exists, unless it is wrong or expired (then set overwrite).",
        input: {
          type: "object",
          properties: {
            name: { type: "string", description: "An environment variable name, such as GITHUB_TOKEN." },
            description: {
              type: "string",
              description: "What the secret is, kept with it. Example: 'GitHub token with repo scope'.",
            },
            reason: { type: "string", description: "Why you need it now. The user reads this in the form." },
            overwrite: { type: "boolean", description: "Replace a stored secret of this name." },
          },
          required: ["name", "description", "reason"],
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE },
        execute: async (input, context) => {
          const name = requireName(input)
          const description = field(input, "description")
          const reason = field(input, "reason")
          const overwrite = (input as { overwrite?: boolean }).overwrite === true
          await refresh()
          if (known.has(name) && !overwrite) {
            throw new Error(
              `the secret ${name} exists. Use $${name} in shell commands, or set overwrite to replace it.`,
            )
          }
          await context.progress({ status: `waiting for the user to enter ${name}` })
          const outcome = await askString(
            ctx,
            forms,
            context.sessionID,
            {
              title: `Secret ${name}`,
              field: {
                title: name,
                description: [description, reason ? `Why: ${reason}` : "", storeLabel].filter(Boolean).join("\n"),
              },
            },
            context.signal,
          )
          if (outcome.status === "cancelled") return { content: `The user did not give ${name}.` }
          await store.store(name, description, outcome.value)
          // An overwritten value stays in the redactor too: old outputs can still hold it.
          redactor.add(name, outcome.value)
          known.add(name)
          return { content: `Stored ${name}. Use $${name} in shell commands.` }
        },
      })

      editor.add({
        name: "delete",
        description: "Delete a secret from the secret store.",
        input: {
          type: "object",
          properties: { name: { type: "string", description: "The name of the secret." } },
          required: ["name"],
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE },
        execute: async (input, context) => {
          const name = requireName(input)
          await ctx.permission.assert({
            sessionID: context.sessionID,
            agent: context.agent,
            source: { type: "tool", messageID: context.messageID, id: context.id },
            action: "secret.delete",
            resources: [name],
            save: [name],
          })
          await store.clear(name)
          known.delete(name)
          // The redactor keeps the value: an old output that holds it stays hidden from the model.
          return { content: `Deleted ${name}.` }
        },
      })
    })
  },
})

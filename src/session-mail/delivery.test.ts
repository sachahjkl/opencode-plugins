import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "./index.ts"

type Tool = { name: string; execute: (input: unknown, context: { sessionID: string }) => Promise<{ content: string }> }
type Prompt = {
  sessionID: string
  text: string
  description: string
  delivery: string
  resume: boolean
  metadata: { sessionMail: { id: string } }
}

test("mail follows IDs across renames and handles partial broadcasts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mail-test-"))
  const tools = new Map<string, Tool>()
  const sent: Prompt[] = []
  const receive = async (prompt: Prompt) => {
    if (prompt.sessionID === "ses_bad") throw new Error("offline")
    sent.push(prompt)
  }
  const ctx = {
    options: { directory },
    rpc: { register: async () => {} },
    tool: {
      transform: (register: (editor: unknown) => void) =>
        register({ namespace() {}, add: (tool: Tool) => tools.set(tool.name, tool) }),
    },
    session: {
      get: ({ sessionID }: { sessionID: string }) => ({ id: sessionID }),
      synthetic: receive,
    },
  }
  const cleanup = await plugin.setup(ctx as unknown as Parameters<typeof plugin.setup>[0])
  const call = async (sessionID: string, name: string, input: unknown) => {
    const tool = tools.get(name)
    if (!tool) throw new Error(name)
    return (await tool.execute(input, { sessionID })).content
  }
  try {
    await call("ses_a", "name", { name: "alpha" })
    await call("ses_b", "name", { name: "beta" })
    await call("ses_a", "ask", { to: "beta", text: "Ready?" })
    const id = sent[0]?.metadata.sessionMail.id
    expect(sent[0]?.delivery).toBe("steer")
    expect(sent[0]?.description).toBe("Mail · alpha")
    expect(sent[0]?.resume).toBe(true)
    expect(sent[0]?.text).toContain("Ready?")
    expect(sent[0]?.text).toContain(`mail.reply with id="${id}"`)
    expect(await call("ses_b", "inbox", { pending: true })).toContain("Ready?")
    await call("ses_a", "name", { name: "delta" })
    await call("ses_c", "name", { name: "alpha" })
    await expect(call("ses_c", "reply", { id, text: "yes" })).rejects.toThrow("no such incoming")
    await call("ses_b", "reply", { id, text: "yes" })
    expect(sent[1]?.sessionID).toBe("ses_a")
    expect(await call("ses_a", "inbox", {})).toContain("answered")
    await expect(call("ses_b", "reply", { id, text: "yes" })).rejects.toThrow("already answered")
    const report = await call("ses_a", "broadcast", { to: ["delta", "ses_bad", "beta", "ses_b"], text: "News" })
    expect(report).toContain("offline")
    expect(sent).toHaveLength(3)
    expect(sent[2]?.sessionID).toBe("ses_b")
    await call("ses_a", "send", { to: "beta", text: "Later", mode: "notice" })
    expect(sent[3]?.resume).toBe(false)
    expect(sent[3]?.description).toBe("Mail · delta")
  } finally {
    await cleanup?.()
    await rm(directory, { recursive: true, force: true })
  }
})

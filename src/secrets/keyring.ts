import { type ListedSecret, parseSearchAttributes } from "./names.ts"

export const SERVICE = "opencode-secrets"

interface Run {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

// The Secret Service through `secret-tool`. The value goes on standard input or comes on standard output, never in
// the arguments, where other processes of the user can read it.
export class Keyring {
  constructor(readonly tool: string = "secret-tool") {}

  async #run(args: string[], options: { input?: string; readStdout: boolean }): Promise<Run> {
    const child = Bun.spawn([this.tool, ...args], {
      stdin: options.input === undefined ? "ignore" : new TextEncoder().encode(options.input),
      stdout: options.readStdout ? "pipe" : "ignore",
      stderr: "pipe",
    })
    const [stdout, stderr, code] = await Promise.all([
      options.readStdout ? new Response(child.stdout as ReadableStream).text() : Promise.resolve(""),
      new Response(child.stderr).text(),
      child.exited,
    ])
    return { code, stdout, stderr }
  }

  #fail(action: string, run: Run): never {
    throw new Error(`secret-tool ${action} failed (exit ${run.code}): ${run.stderr.trim() || "no message"}`)
  }

  // The description is an attribute, not only the label: `search` prints attributes and labels on two different
  // streams, so only attributes can be read in a known order.
  async store(name: string, description: string, value: string): Promise<void> {
    const args = ["store", `--label=OpenCode secret ${name}`, "service", SERVICE, "name", name]
    if (description) args.push("description", description)
    const run = await this.#run(args, { input: value, readStdout: false })
    if (run.code !== 0) this.#fail("store", run)
  }

  async lookup(name: string): Promise<string | undefined> {
    const run = await this.#run(["lookup", "service", SERVICE, "name", name], { readStdout: true })
    // secret-tool exits 1 with no message when no item matches.
    if (run.code !== 0) {
      if (run.stderr.trim() === "") return undefined
      this.#fail("lookup", run)
    }
    return run.stdout
  }

  async clear(name: string): Promise<void> {
    const run = await this.#run(["clear", "service", SERVICE, "name", name], { readStdout: false })
    if (run.code !== 0 && run.stderr.trim() !== "") this.#fail("clear", run)
  }

  // Standard output holds the values; it is not read.
  async list(): Promise<ListedSecret[]> {
    const run = await this.#run(["search", "--all", "--unlock", "service", SERVICE], { readStdout: false })
    if (run.code !== 0 && !run.stderr.includes("attribute.")) {
      if (run.stderr.trim() === "") return []
      this.#fail("search", run)
    }
    return parseSearchAttributes(run.stderr, SERVICE)
  }
}

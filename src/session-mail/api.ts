import { basename } from "node:path"

// The plugin context has no project API. The public CLI reaches the same server with its own discovery and
// authentication.
export class Api {
  readonly #bin: string

  constructor(bin?: string) {
    // Inside the server, the executable is the opencode binary itself, which avoids a PATH lookup.
    this.#bin = bin ?? (basename(process.execPath).startsWith("opencode") ? process.execPath : "opencode")
  }

  async call(method: string, path: string, data?: unknown): Promise<unknown> {
    const args = [this.#bin, "api", method, path]
    if (data !== undefined) args.push("--data", JSON.stringify(data))
    const child = Bun.spawn(args, { stdin: "ignore", stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    if (code !== 0)
      throw new Error(`opencode api ${method} ${path} failed: ${(stderr.trim() || stdout.trim()).slice(0, 500)}`)
    return stdout.trim() === "" ? undefined : JSON.parse(stdout)
  }
}

export interface Project {
  readonly id: string
  readonly canonical: string
}

export async function projectOf(api: Api, directory: string): Promise<Project> {
  const location = (await api.call("get", `/api/location?location[directory]=${encodeURIComponent(directory)}`)) as {
    project?: { id?: string; canonical?: string }
  }
  const id = location?.project?.id
  if (!id) throw new Error(`OpenCode has no project for ${directory}`)
  return { id, canonical: location.project?.canonical ?? directory }
}

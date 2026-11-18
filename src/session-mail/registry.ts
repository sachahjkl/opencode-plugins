import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { isName } from "./address.ts"

export function defaultRegistryDirectory(): string {
  const state = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state")
  return join(state, "opencode", "session-mail", "names")
}

export interface Entry {
  readonly name: string
  readonly sessionID: string
}

export type ClaimResult =
  | { readonly status: "claimed"; readonly released?: string }
  | { readonly status: "taken"; readonly by: string }

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT"
}

function isExisting(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "EEXIST"
}

// One file per name. Creation with the `wx` flag is atomic, so two claims of one name cannot both succeed, even from
// two server processes.
export class Registry {
  constructor(readonly directory: string = defaultRegistryDirectory()) {}

  #path(name: string): string {
    return join(this.directory, name)
  }

  async resolve(name: string): Promise<string | undefined> {
    if (!isName(name)) return undefined
    try {
      return (await readFile(this.#path(name), "utf8")).trim()
    } catch (error) {
      if (isMissing(error)) return undefined
      throw error
    }
  }

  async list(): Promise<Entry[]> {
    let names: string[]
    try {
      names = await readdir(this.directory)
    } catch (error) {
      if (isMissing(error)) return []
      throw error
    }
    const entries = await Promise.all(
      names.filter(isName).map(async (name) => {
        const sessionID = await this.resolve(name)
        return sessionID ? { name, sessionID } : undefined
      }),
    )
    return entries.filter((entry): entry is Entry => entry !== undefined).sort((a, b) => a.name.localeCompare(b.name))
  }

  async nameOf(sessionID: string): Promise<string | undefined> {
    return (await this.list()).find((entry) => entry.sessionID === sessionID)?.name
  }

  async remove(name: string): Promise<void> {
    await rm(this.#path(name), { force: true })
  }

  // `isLive` tells whether a session still exists: the name of a deleted session is free again.
  async claim(name: string, sessionID: string, isLive: (sessionID: string) => Promise<boolean>): Promise<ClaimResult> {
    if (!isName(name)) throw new Error(`invalid name "${name}"`)
    await mkdir(this.directory, { recursive: true })
    const previous = await this.nameOf(sessionID)
    if (previous === name) return { status: "claimed" }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await writeFile(this.#path(name), sessionID, { flag: "wx" })
        if (previous) await this.remove(previous)
        return previous ? { status: "claimed", released: previous } : { status: "claimed" }
      } catch (error) {
        if (!isExisting(error)) throw error
      }
      const holder = await this.resolve(name)
      if (holder && (await isLive(holder))) return { status: "taken", by: holder }
      // A stale holder: remove its file and retry the atomic creation once.
      await this.remove(name)
    }
    return { status: "taken", by: (await this.resolve(name)) ?? "unknown" }
  }
}

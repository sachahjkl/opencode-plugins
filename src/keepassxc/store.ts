import { execFile } from "node:child_process"
import { realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute } from "node:path"
import { promisify } from "node:util"

const exec = promisify(execFile)
const outcomes = new Set(["created", "cancelled", "exists", "busy", "changed", "locked", "unavailable"])

async function launch(directory: string, name: string, signal?: AbortSignal) {
  const display =
    process.env.KEEPASSXC_DISPLAY ??
    (
      await exec(
        "systemd-run",
        ["--user", "--pipe", "--wait", "--collect", "--quiet", "/run/current-system/sw/bin/printenv", "DISPLAY"],
        { signal, timeout: 5000, maxBuffer: 1024 },
      )
    ).stdout.trim()
  if (!/^:[0-9]+(?:\.[0-9]+)?$/.test(display)) return "unavailable"
  const { stdout } = await exec("@storeHelper@", [directory, name], {
    signal,
    timeout: 300000,
    maxBuffer: 1024,
    env: {
      HOME: homedir(),
      DISPLAY: display,
      LANG: process.env.LANG || "C.UTF-8",
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    },
  })
  return stdout.trim()
}

export async function save(input: unknown, directory: () => Promise<string>, signal?: AbortSignal, run = launch) {
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).join() !== "name" ||
    !("name" in input) ||
    typeof input.name !== "string" ||
    !/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(input.name)
  )
    return "denied"
  try {
    signal?.throwIfAborted()
    const path = await directory()
    if (!isAbsolute(path)) return "denied"
    const project = await realpath(path)
    signal?.throwIfAborted()
    const result = await run(project, input.name, signal)
    return outcomes.has(result) ? result : "unavailable"
  } catch {
    return signal?.aborted ? "cancelled" : "unavailable"
  }
}

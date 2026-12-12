import { expect, test } from "bun:test"
import { realpath } from "node:fs/promises"
import { save } from "./store.ts"

test("Only a public label and the canonical session directory reach the dialog", async () => {
  const calls: string[][] = []
  const run = async (path: string, name: string) => {
    calls.push([path, name])
    return "created"
  }
  const directory = async () => process.cwd()
  for (const input of [
    null,
    {},
    { name: "../env" },
    { name: "Test", value: "private" },
    { name: "Test", scope: "other" },
  ]) {
    expect(await save(input, directory, undefined, run)).toBe("denied")
  }
  const input = { name: "Deploy.Token" }
  expect(await save(input, async () => ".", undefined, run)).toBe("denied")
  expect(await save(input, directory, AbortSignal.abort(), run)).toBe("cancelled")
  expect(await save(input, directory, undefined, run)).toBe("created")
  expect(calls).toEqual([[await realpath(process.cwd()), input.name]])
  expect(await save(input, directory, undefined, async () => "private diagnostic")).toBe("unavailable")
  expect(
    await save(input, directory, undefined, async () => {
      throw Error("private diagnostic")
    }),
  ).toBe("unavailable")
})

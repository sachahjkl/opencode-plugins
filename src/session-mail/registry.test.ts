import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Registry } from "./registry.ts"

let directory: string
let registry: Registry
const live = new Set<string>()
const isLive = async (sessionID: string) => live.has(sessionID)

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "session-mail-"))
  registry = await Registry.open(join(directory, "names"))
  live.clear()
  live.add("ses_a")
  live.add("ses_b")
})

afterEach(async () => {
  registry.close()
  await rm(directory, { recursive: true, force: true })
})

test("a claim gives the name to the session", async () => {
  expect(await registry.claim("alpha", "ses_a", isLive)).toEqual({ status: "claimed" })
  expect(await registry.resolve("alpha")).toBe("ses_a")
  expect(await registry.nameOf("ses_a")).toBe("alpha")
})

test("a live holder keeps its name", async () => {
  await registry.claim("alpha", "ses_a", isLive)
  expect(await registry.claim("alpha", "ses_b", isLive)).toEqual({ status: "taken", by: "ses_a" })
})

test("the name of a deleted session is taken over", async () => {
  await registry.claim("alpha", "ses_a", isLive)
  live.delete("ses_a")
  expect(await registry.claim("alpha", "ses_b", isLive)).toEqual({ status: "claimed" })
  expect(await registry.resolve("alpha")).toBe("ses_b")
})

test("a new claim frees the old name of the session", async () => {
  await registry.claim("alpha", "ses_a", isLive)
  expect(await registry.claim("beta", "ses_a", isLive)).toEqual({ status: "claimed", released: "alpha" })
  expect(await registry.resolve("alpha")).toBeUndefined()
  expect(await registry.list()).toEqual([{ name: "beta", sessionID: "ses_a" }])
})

test("two concurrent claims of one name give it once", async () => {
  const results = await Promise.all([
    registry.claim("alpha", "ses_a", isLive),
    registry.claim("alpha", "ses_b", isLive),
  ])
  expect(results.filter((result) => result.status === "claimed")).toHaveLength(1)
})

test("an invalid name never reaches the file system", async () => {
  expect(await registry.resolve("../x")).toBeUndefined()
  expect(registry.claim("../x", "ses_a", isLive)).rejects.toThrow()
})

test("failed lookups preserve a name and a stale claim cannot erase a new owner", async () => {
  await registry.claim("alpha", "ses_old", isLive)
  await expect(
    registry.claim("alpha", "ses_a", async () => {
      throw new Error("offline")
    }),
  ).rejects.toThrow("offline")
  expect(registry.resolve("alpha")).toBe("ses_old")
  const second = await Registry.open(join(directory, "names"))
  try {
    const results = await Promise.all([
      registry.claim("alpha", "ses_a", isLive),
      second.claim("alpha", "ses_b", isLive),
    ])
    expect(results.filter((r) => r.status === "claimed")).toHaveLength(1)
    second.remove("alpha", "ses_old")
    expect(registry.resolve("alpha")).toBe("ses_a")
  } finally {
    second.close()
  }
})

test("deadlines and rate limits apply across locations", async () => {
  const question = {
    id: "q",
    sender: "ses_a",
    recipient: "ses_b",
    kind: "question",
    body: "Ready?",
    created: 100,
    expires: 110,
    parent: null,
  } as const
  registry.reserve(question, 1, 1000)
  registry.accept("q")
  const second = await Registry.open(join(directory, "names"))
  try {
    expect(second.pending(109).get("ses_b")).toBe(1)
    expect(second.inbox("ses_a", false, undefined, 110)[0]?.state).toBe("expired")
    expect(second.pending(110).size).toBe(0)
    expect(() =>
      second.reserve(
        { ...question, id: "r", parent: "q", sender: "ses_b", recipient: "ses_a", kind: "answer", created: 110 },
        1,
        1000,
      ),
    ).toThrow("expired")
    expect(() => second.reserve({ ...question, id: "next", created: 1099 }, 1, 1000)).toThrow("limit")
    second.reserve({ ...question, id: "next", created: 1100 }, 1, 1000)
  } finally {
    second.close()
  }
})

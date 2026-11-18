import { expect, test } from "bun:test"
import { Keyring } from "./keyring.ts"

// Writes to the real keyring of the user, so it is opt-in.
const enabled = process.env.OPENCODE_SECRETS_KEYRING_TEST === "1"

test.skipIf(!enabled)("a value goes to the keyring and back", async () => {
  const keyring = new Keyring(process.env.SECRET_TOOL ?? "secret-tool")
  const name = `TEST_${process.pid}`
  const value = "value with spaces\nand a second line"
  try {
    await keyring.store(name, "test secret", value)
    expect(await keyring.lookup(name)).toBe(value)
    expect(await keyring.list()).toContainEqual({ name, description: "test secret" })
  } finally {
    await keyring.clear(name)
  }
  expect(await keyring.lookup(name)).toBeUndefined()
})

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OpenBao } from "./openbao.ts"

// Starts a real OpenBao dev server, so it is opt-in. `nix flake check` turns it on.
const enabled = process.env.OPENCODE_SECRETS_OPENBAO_TEST === "1"
const ROOT = "root"

let directory = ""
let address = ""
let child: ReturnType<typeof Bun.spawn> | undefined

async function root(method: string, path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${address}/v1/${path}`, {
    method,
    headers: { "x-vault-token": ROOT, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${await response.text()}`)
  const text = await response.text()
  return text === "" ? undefined : JSON.parse(text)
}

function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
  const port = listener.port
  listener.stop(true)
  return port
}

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 20_000
  for (;;) {
    try {
      const response = await fetch(`${address}/v1/sys/health`)
      if (response.ok) return
    } catch {}
    if (Date.now() > deadline) throw new Error("OpenBao dev server did not start in 20 s")
    await Bun.sleep(100)
  }
}

const POLICY = `
path "secret/data/opencode/*" { capabilities = ["create", "update", "read"] }
path "secret/metadata/opencode/*" { capabilities = ["create", "update", "read", "delete", "list"] }
path "secret/metadata/opencode" { capabilities = ["list"] }
`

async function approleFiles(): Promise<{ roleIdFile: string; secretIdFile: string }> {
  const role = (await root("GET", "auth/approle/role/opencode/role-id")) as { data: { role_id: string } }
  const secret = (await root("POST", "auth/approle/role/opencode/secret-id")) as { data: { secret_id: string } }
  const roleIdFile = join(directory, "role-id")
  const secretIdFile = join(directory, "secret-id")
  await writeFile(roleIdFile, `${role.data.role_id}\n`)
  await writeFile(secretIdFile, `${secret.data.secret_id}\n`)
  return { roleIdFile, secretIdFile }
}

describe.skipIf(!enabled)("OpenBao store", () => {
  beforeAll(async () => {
    if (!enabled) return
    directory = await mkdtemp(join(tmpdir(), "openbao-test-"))
    const port = freePort()
    address = `http://127.0.0.1:${port}`
    child = Bun.spawn(
      [
        process.env.OPENBAO_BIN ?? "bao",
        "server",
        "-dev",
        `-dev-root-token-id=${ROOT}`,
        `-dev-listen-address=127.0.0.1:${port}`,
      ],
      // The dev server writes a token helper file into HOME.
      { env: { ...process.env, HOME: directory }, stdout: "ignore", stderr: "ignore" },
    )
    await waitForHealth()
    await root("POST", "sys/auth/approle", { type: "approle" })
    await root("PUT", "sys/policies/acl/opencode", { policy: POLICY })
    await root("POST", "auth/approle/role/opencode", { token_policies: ["opencode"], token_ttl: "10m" })
  }, 30_000)

  afterAll(async () => {
    child?.kill()
    await child?.exited
    if (directory) await rm(directory, { recursive: true, force: true })
  })

  test("a secret goes in, is listed without its value, and goes out", async () => {
    const store = new OpenBao({
      address,
      mount: "secret",
      path: "opencode",
      auth: { type: "approle", ...(await approleFiles()) },
    })
    expect(await store.list()).toEqual([])
    await store.store("API_TOKEN", "test token", "first value")
    await store.store("API_TOKEN", "test token", "second value")
    // A key that is not a variable name is not a secret that a shell command can name.
    await root("POST", "secret/data/opencode/lowercase", { data: { value: "x" } })
    expect(await store.lookup("API_TOKEN")).toBe("second value")
    expect(await store.list()).toEqual([{ name: "API_TOKEN", description: "test token" }])
    await store.clear("API_TOKEN")
    expect(await store.lookup("API_TOKEN")).toBeUndefined()
    expect(await store.list()).toEqual([])
    // Clear removes every version: an undelete cannot bring the value back.
    const metadata = await fetch(`${address}/v1/secret/metadata/opencode/API_TOKEN`, {
      headers: { "x-vault-token": ROOT },
    })
    expect(metadata.status).toBe(404)
  })

  test("a revoked AppRole token is replaced by a new login", async () => {
    const store = new OpenBao({
      address,
      mount: "secret",
      path: "opencode",
      auth: { type: "approle", ...(await approleFiles()) },
    })
    await store.store("REVOKED_CASE", "", "value one")
    await root("POST", "sys/leases/revoke-prefix/auth/approle/login")
    expect(await store.lookup("REVOKED_CASE")).toBe("value one")
    await store.clear("REVOKED_CASE")
  })

  test("a token file works, and the policy bounds the path", async () => {
    const created = (await root("POST", "auth/token/create", { policies: ["opencode"], ttl: "10m" })) as {
      auth: { client_token: string }
    }
    const tokenFile = join(directory, "token")
    await writeFile(tokenFile, created.auth.client_token)
    const store = new OpenBao({ address, mount: "secret", path: "opencode", auth: { type: "token", tokenFile } })
    await store.store("TOKEN_CASE", "", "value two")
    expect(await store.lookup("TOKEN_CASE")).toBe("value two")
    await store.clear("TOKEN_CASE")
    const outside = new OpenBao({ address, mount: "secret", path: "other", auth: { type: "token", tokenFile } })
    expect(outside.store("TOKEN_CASE", "", "x")).rejects.toThrow("HTTP 403")
  })
})

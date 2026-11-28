import { readFile } from "node:fs/promises"
import { isName, type ListedSecret } from "./names.ts"

export type OpenBaoAuth =
  | { readonly type: "token"; readonly tokenFile: string }
  | { readonly type: "approle"; readonly roleIdFile: string; readonly secretIdFile: string }

export interface OpenBaoConfig {
  readonly address: string
  readonly mount: string
  readonly path: string
  readonly auth: OpenBaoAuth
}

const TIMEOUT_MS = 10_000

interface Token {
  readonly value: string
  // Milliseconds since the epoch; undefined for a token without a lease.
  readonly renewAt?: number
}

async function readCredential(file: string): Promise<string> {
  const value = (await readFile(file, "utf8")).trim()
  if (value === "") throw new Error(`the file ${file} is empty`)
  return value
}

export class OpenBaoError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

// The KV v2 engine of OpenBao (or Vault), through its HTTP API. Values travel only in request and response bodies.
export class OpenBao {
  #token: Token | undefined
  #login: Promise<Token> | undefined

  constructor(readonly config: OpenBaoConfig) {}

  #url(kind: "data" | "metadata", name?: string): string {
    const base = `${this.config.address}/v1/${this.config.mount}/${kind}/${this.config.path}`
    return name === undefined ? base : `${base}/${name}`
  }

  async #authenticate(): Promise<Token> {
    const auth = this.config.auth
    if (auth.type === "token") return { value: await readCredential(auth.tokenFile) }
    // The files are read at each login, so that a rotated secret ID works without a restart.
    const [roleID, secretID] = await Promise.all([readCredential(auth.roleIdFile), readCredential(auth.secretIdFile)])
    const response = await fetch(`${this.config.address}/v1/auth/approle/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role_id: roleID, secret_id: secretID }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok)
      throw new OpenBaoError(response.status, `OpenBao AppRole login failed: ${await errorText(response)}`)
    const body = (await response.json()) as { auth?: { client_token?: string; lease_duration?: number } }
    const value = body.auth?.client_token
    if (!value) throw new Error("OpenBao AppRole login returned no token")
    const lease = body.auth?.lease_duration ?? 0
    return lease > 0 ? { value, renewAt: Date.now() + lease * 800 } : { value }
  }

  async #currentToken(): Promise<Token> {
    const token = this.#token
    if (token && (token.renewAt === undefined || Date.now() < token.renewAt)) return token
    // One login at a time: parallel lookups from one shell command share it.
    this.#login ??= this.#authenticate().finally(() => {
      this.#login = undefined
    })
    this.#token = await this.#login
    return this.#token
  }

  async #request(method: string, url: string, body?: unknown): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.#currentToken()
      const response = await fetch(url, {
        method,
        headers: {
          "x-vault-token": token.value,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      // An expired or revoked token gives 403. The plugin cannot know the revocation, so it logs in again once.
      if (response.status === 403 && attempt === 0 && this.config.auth.type === "approle") {
        await response.body?.cancel()
        if (this.#token === token) this.#token = undefined
        continue
      }
      return response
    }
  }

  async #fail(action: string, response: Response): Promise<never> {
    throw new OpenBaoError(
      response.status,
      `OpenBao ${action} failed (HTTP ${response.status}): ${await errorText(response)}`,
    )
  }

  async store(name: string, description: string, value: string): Promise<void> {
    const data = await this.#request("POST", this.#url("data", name), { data: { value } })
    if (!data.ok) await this.#fail("write", data)
    await data.body?.cancel()
    const metadata = await this.#request("POST", this.#url("metadata", name), {
      custom_metadata: description ? { description } : {},
    })
    if (!metadata.ok) await this.#fail("metadata write", metadata)
    await metadata.body?.cancel()
  }

  async lookup(name: string): Promise<string | undefined> {
    const response = await this.#request("GET", this.#url("data", name))
    if (response.status === 404) {
      await response.body?.cancel()
      return undefined
    }
    if (!response.ok) await this.#fail("read", response)
    const body = (await response.json()) as { data?: { data?: { value?: unknown } | null } }
    const value = body.data?.data?.value
    return typeof value === "string" ? value : undefined
  }

  async clear(name: string): Promise<void> {
    const response = await this.#request("DELETE", this.#url("metadata", name))
    if (!response.ok && response.status !== 404) await this.#fail("delete", response)
    await response.body?.cancel()
  }

  async list(): Promise<ListedSecret[]> {
    const response = await this.#request("GET", `${this.#url("metadata")}?list=true`)
    if (response.status === 404) {
      await response.body?.cancel()
      return []
    }
    if (!response.ok) await this.#fail("list", response)
    const body = (await response.json()) as { data?: { keys?: unknown[] } }
    // Keys that end with "/" are folders under the path, and other keys are not variable names: neither is a secret
    // that a shell command can name.
    const names = (body.data?.keys ?? []).filter((key): key is string => typeof key === "string" && isName(key))
    const secrets = await Promise.all(
      names.map(async (name) => {
        const metadata = await this.#request("GET", this.#url("metadata", name))
        if (!metadata.ok) {
          await metadata.body?.cancel()
          return { name, description: "" }
        }
        const info = (await metadata.json()) as { data?: { custom_metadata?: Record<string, string> | null } }
        return { name, description: info.data?.custom_metadata?.description ?? "" }
      }),
    )
    return secrets.sort((a, b) => a.name.localeCompare(b.name))
  }
}

async function errorText(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { errors?: unknown[] }
    if (Array.isArray(body.errors) && body.errors.length > 0) return body.errors.join("; ")
  } catch {}
  return response.statusText || "no message"
}

import { Keyring } from "./keyring.ts"
import type { ListedSecret } from "./names.ts"
import { OpenBao, type OpenBaoAuth } from "./openbao.ts"

// The one interface of a secret store. The tools, the shell injection and the redaction depend only on it.
export interface Store {
  store(name: string, description: string, value: string): Promise<void>
  lookup(name: string): Promise<string | undefined>
  clear(name: string): Promise<void>
  list(): Promise<ListedSecret[]>
}

const PATH_PATTERN = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/

function record(value: unknown, key: string): Record<string, unknown> {
  if (value === undefined) return {}
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error(`option ${key} must be an object`)
  return value as Record<string, unknown>
}

function text(options: Record<string, unknown>, key: string, label: string): string | undefined {
  const value = options[key]
  if (value === undefined) return undefined
  if (typeof value !== "string" || value.trim() === "") throw new Error(`option ${label} must be a non-empty string`)
  return value.trim()
}

function path(options: Record<string, unknown>, key: string, label: string, fallback: string): string {
  const value = text(options, key, label) ?? fallback
  // "." and ".." would move the request to another path of the API.
  const relative = value.split("/").some((segment) => segment === "." || segment === "..")
  if (!PATH_PATTERN.test(value) || relative)
    throw new Error(`option ${label} must be path segments of letters, digits, '_', '.', '-'`)
  return value
}

export type StoreConfig =
  | { readonly backend: "keyring"; readonly secretTool?: string }
  | {
      readonly backend: "openbao"
      readonly address: string
      readonly mount: string
      readonly path: string
      readonly auth: OpenBaoAuth
    }

// Reads the plugin options. A wrong option is an error at setup, not a surprise at the first secret.
export function parseStoreConfig(options: Record<string, unknown>): StoreConfig {
  const backend = options.backend ?? "keyring"
  if (backend === "keyring") {
    const keyring = record(options.keyring, "keyring")
    const secretTool = text(keyring, "secretTool", "keyring.secretTool")
    return secretTool ? { backend, secretTool } : { backend }
  }
  if (backend !== "openbao")
    throw new Error(`option backend must be "keyring" or "openbao", not ${JSON.stringify(backend)}`)
  const openbao = record(options.openbao, "openbao")
  const address = text(openbao, "address", "openbao.address")
  if (!address) throw new Error("option openbao.address is required")
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw new Error(`option openbao.address is not a URL: ${address}`)
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("option openbao.address must use https")
  const tokenFile = text(openbao, "tokenFile", "openbao.tokenFile")
  const roleIdFile = text(openbao, "roleIdFile", "openbao.roleIdFile")
  const secretIdFile = text(openbao, "secretIdFile", "openbao.secretIdFile")
  let auth: OpenBaoAuth
  if (tokenFile && !roleIdFile && !secretIdFile) auth = { type: "token", tokenFile }
  else if (!tokenFile && roleIdFile && secretIdFile) auth = { type: "approle", roleIdFile, secretIdFile }
  else throw new Error("set either openbao.tokenFile, or both openbao.roleIdFile and openbao.secretIdFile")
  return {
    backend,
    address: url.toString().replace(/\/+$/, ""),
    mount: path(openbao, "mount", "openbao.mount", "secret"),
    path: path(openbao, "path", "openbao.path", "opencode"),
    auth,
  }
}

export function createStore(config: StoreConfig): Store {
  if (config.backend === "keyring") return new Keyring(config.secretTool)
  return new OpenBao(config)
}

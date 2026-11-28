import { expect, test } from "bun:test"
import { parseStoreConfig } from "./store.ts"

test("the keyring is the default backend", () => {
  expect(parseStoreConfig({})).toEqual({ backend: "keyring" })
  expect(parseStoreConfig({ keyring: { secretTool: "/bin/secret-tool" } })).toEqual({
    backend: "keyring",
    secretTool: "/bin/secret-tool",
  })
})

test("an OpenBao backend with an AppRole gets the default mount and path", () => {
  expect(
    parseStoreConfig({
      backend: "openbao",
      openbao: { address: "https://bao.example:8200/", roleIdFile: "/run/role", secretIdFile: "/run/secret" },
    }),
  ).toEqual({
    backend: "openbao",
    address: "https://bao.example:8200",
    mount: "secret",
    path: "opencode",
    auth: { type: "approle", roleIdFile: "/run/role", secretIdFile: "/run/secret" },
  })
})

test("an OpenBao backend needs exactly one kind of credential", () => {
  const address = "https://bao.example:8200"
  expect(() => parseStoreConfig({ backend: "openbao", openbao: { address } })).toThrow("either")
  expect(() =>
    parseStoreConfig({
      backend: "openbao",
      openbao: { address, tokenFile: "/t", roleIdFile: "/r", secretIdFile: "/s" },
    }),
  ).toThrow("either")
  expect(() => parseStoreConfig({ backend: "openbao", openbao: { address, roleIdFile: "/r" } })).toThrow("either")
})

test("wrong options fail at setup", () => {
  expect(() => parseStoreConfig({ backend: "vault" })).toThrow("backend")
  expect(() => parseStoreConfig({ backend: "openbao", openbao: { tokenFile: "/t" } })).toThrow("address")
  expect(() => parseStoreConfig({ backend: "openbao", openbao: { address: "bao:8200", tokenFile: "/t" } })).toThrow()
  expect(() =>
    parseStoreConfig({ backend: "openbao", openbao: { address: "https://b", tokenFile: "/t", path: "../x" } }),
  ).toThrow("path")
})

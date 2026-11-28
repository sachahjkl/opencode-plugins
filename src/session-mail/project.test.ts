import { expect, test } from "bun:test"
import { expandPath, iconDataURI, imageType, MAX_ICON_BYTES, parseModel } from "./project.ts"

test("paths expand the home folder and must be absolute", () => {
  expect(expandPath("~/Projects/ardoise/", "/home/u")).toBe("/home/u/Projects/ardoise")
  expect(expandPath("~", "/home/u")).toBe("/home/u")
  expect(expandPath("/srv/x/../y", "/home/u")).toBe("/srv/y")
  expect(expandPath("/", "/home/u")).toBe("/")
  expect(() => expandPath("Projects/ardoise", "/home/u")).toThrow("absolute")
})

test("the image type comes from the extension", () => {
  expect(imageType("/a/logo.PNG")).toBe("image/png")
  expect(imageType("/a/logo.svg")).toBe("image/svg+xml")
  expect(imageType("/a/logo.jpeg")).toBe("image/jpeg")
  expect(() => imageType("/a/logo.gif")).toThrow("PNG, SVG")
})

// The body of `opencode api` is one argument, and Linux refuses an argument above 128 KiB: the limit must hold
// with the base64 growth and the JSON around the icon.
test("the largest accepted icon still fits in one argument", () => {
  const uri = iconDataURI(new Uint8Array(MAX_ICON_BYTES), "image/png")
  const body = JSON.stringify({ name: "x".repeat(200), icon: { override: uri, color: "#ffffff" } })
  expect(body.length).toBeLessThan(128 * 1024)
  expect(() => iconDataURI(new Uint8Array(MAX_ICON_BYTES + 1), "image/png")).toThrow("90 KiB")
  expect(() => iconDataURI(new Uint8Array(0), "image/png")).toThrow("empty")
  expect(iconDataURI(new Uint8Array([1, 2, 3]), "image/png")).toBe("data:image/png;base64,AQID")
})

test("a model is providerID/modelID, and the model ID can hold slashes", () => {
  expect(parseModel("claude-agent/opus")).toEqual({ providerID: "claude-agent", id: "opus" })
  expect(parseModel("openrouter/meta/llama")).toEqual({ providerID: "openrouter", id: "meta/llama" })
  expect(() => parseModel("opus")).toThrow()
  expect(() => parseModel("claude-agent/")).toThrow()
})

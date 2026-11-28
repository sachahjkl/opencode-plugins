// Pure rules of session start and project update: no OpenCode import, so `bun test` covers them without a server.
import { isAbsolute, join, normalize } from "node:path"

// `opencode api` takes the body only as an argument, and Linux limits one argument to 128 KiB. Base64 grows the file
// by a third, and the JSON around it needs some room.
export const MAX_ICON_BYTES = 90 * 1024

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  svg: "image/svg+xml",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
}

export function imageType(path: string): string {
  const extension = path.toLowerCase().split(".").pop() ?? ""
  const type = IMAGE_TYPES[extension]
  if (!type) throw new Error(`unsupported image "${path}": use a PNG, SVG, JPEG or WebP file`)
  return type
}

export function iconDataURI(bytes: Uint8Array, type: string): string {
  if (bytes.byteLength === 0) throw new Error("the image file is empty")
  if (bytes.byteLength > MAX_ICON_BYTES) {
    throw new Error(`the image is ${Math.ceil(bytes.byteLength / 1024)} KiB; the limit is 90 KiB. A 256x256 PNG fits.`)
  }
  return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`
}

export function expandPath(path: string, home: string): string {
  const expanded = path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path
  if (!isAbsolute(expanded)) throw new Error(`"${path}" is not an absolute path`)
  return normalize(expanded).replace(/(.)\/+$/, "$1")
}

export interface ModelRef {
  readonly providerID: string
  readonly id: string
}

// "providerID/modelID". The model ID can hold more slashes (for example "openrouter/meta/llama"), the provider cannot.
export function parseModel(value: string): ModelRef {
  const slash = value.indexOf("/")
  if (slash <= 0 || slash === value.length - 1) throw new Error(`model "${value}" must be "providerID/modelID"`)
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) }
}

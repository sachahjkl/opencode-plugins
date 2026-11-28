export const PROVIDER_ID = "google-ai-plan"
export const INTEGRATION_ID = "google-ai-plan"
export const METHOD_ID = "google-ai-plan-oauth"
export const PROVIDER_NAME = "Google AI Ultra"
export const INTERACTIONS_PACKAGE = "@opencode/ai/providers/google/interactions"
export const INTERACTIONS_SUFFIX = "/interactions"
export const PER_USER_QUOTA_SUFFIX = "/interactions:createPerUserQuota"

export interface ModelSpec {
  readonly id: string
  readonly name: string
  readonly family: string
  readonly thinkingLevels: readonly string[]
}

export const GOOGLE_AI_PLAN_MODELS: readonly ModelSpec[] = [
  {
    id: "gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    family: "gemini-4-hydrogen",
    thinkingLevels: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gemini-4-neon",
    name: "Gemini 4 Neon",
    family: "gemini-4-neon",
    thinkingLevels: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gemini-4-carbon",
    name: "Gemini 4 Carbon",
    family: "gemini-4-carbon",
    thinkingLevels: ["low", "medium", "high"],
  },
  {
    id: "gemini-3.5-flash-lite",
    name: "Gemini 3.5 Flash-Lite",
    family: "gemini-3.5-flash-lite",
    thinkingLevels: ["minimal", "low", "medium", "high"],
  },
]

/**
 * Rewrite an Interactions API request from OpenCode's google/interactions driver to the
 * Google AI Ultra per-user-quota endpoint with Bearer OAuth authentication.
 */
export async function rewriteInteractionsRequest(request: Request): Promise<Request> {
  const url = new URL(request.url)
  const needsPathRewrite = url.pathname.endsWith(INTERACTIONS_SUFFIX)
  const headers = new Headers(request.headers)
  const apiKey = headers.get("x-goog-api-key")
  const needsAuthRewrite = !headers.has("authorization") && Boolean(apiKey)

  if (!needsPathRewrite && !needsAuthRewrite) return request

  if (needsPathRewrite) {
    url.pathname = `${url.pathname.slice(0, -INTERACTIONS_SUFFIX.length)}${PER_USER_QUOTA_SUFFIX}`
  }
  if (needsAuthRewrite && apiKey) {
    headers.set("authorization", `Bearer ${apiKey}`)
    headers.delete("x-goog-api-key")
  }

  const hasBody = request.method !== "GET" && request.method !== "HEAD"
  const body = hasBody ? await request.arrayBuffer() : undefined

  return new Request(url.toString(), {
    method: request.method,
    headers,
    body,
    signal: request.signal,
  })
}

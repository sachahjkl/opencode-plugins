import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import {
  createDpopKey,
  createDpopProof,
  type EcPrivateJwk,
  generatePkce,
  randomToken,
  readDpopKey,
  sha256Base64url,
  validateIdToken,
} from "./dpop.ts"

export const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
export const TOKEN_URL = "https://oauth2.googleapis.com/token"
export const QUOTA_SCOPE = "https://www.googleapis.com/auth/generative-language.peruserquota"
export const SCOPES = `openid email profile ${QUOTA_SCOPE}`
export const CALLBACK_PATH = "/oauth2callback"
export const CALLBACK_TIMEOUT_MS = 10 * 60 * 1000
export const SIGN_IN_AGAIN = "Your Google AI Ultra plan sign-in is no longer valid. Run opencode auth login again."

export interface GoogleAiPlanClient {
  readonly clientId: string
  readonly clientSecret: string
}

export interface TokenMetadata {
  readonly dpopKey: EcPrivateJwk
  readonly dpopNonce?: string
  readonly email?: string
}

export interface OAuthTokens {
  readonly access: string
  readonly refresh: string
  readonly expires: number
  readonly metadata: TokenMetadata
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

interface TokenResponseBody {
  readonly access_token?: string
  readonly refresh_token?: string
  readonly expires_in?: number
  readonly scope?: string
  readonly id_token?: string
  readonly error?: string
  readonly error_description?: string
}

interface TokenCallResult {
  readonly status: number
  readonly body: TokenResponseBody
  readonly nonce: string | undefined
  readonly serverTime: number | undefined
}

export function resolveClient(
  options: Record<string, unknown>,
  env: Record<string, string | undefined> = process.env,
): GoogleAiPlanClient | undefined {
  const optId = typeof options.clientId === "string" ? options.clientId.trim() : ""
  const optSecret = typeof options.clientSecret === "string" ? options.clientSecret.trim() : ""
  const clientId = optId || (env.GOOGLE_AI_PLAN_CLIENT_ID ?? "").trim()
  const clientSecret = optSecret || (env.GOOGLE_AI_PLAN_CLIENT_SECRET ?? "").trim()
  if (!clientId || !clientSecret) return undefined
  return { clientId, clientSecret }
}

export function requireClient(
  options: Record<string, unknown>,
  env: Record<string, string | undefined> = process.env,
): GoogleAiPlanClient {
  const client = resolveClient(options, env)
  if (!client) {
    throw new Error(
      "Missing Google OAuth client credentials. Set options.clientId and options.clientSecret in opencode.jsonc (or GOOGLE_AI_PLAN_CLIENT_ID and GOOGLE_AI_PLAN_CLIENT_SECRET).",
    )
  }
  return client
}

export function buildAuthorizeUrl(input: {
  readonly clientId: string
  readonly redirectUri: string
  readonly challenge: string
  readonly state: string
  readonly nonce: string
}): string {
  const params = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: SCOPES,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
    state: input.state,
    nonce: input.nonce,
  })
  return `${AUTHORIZE_URL}?${params.toString()}`
}

export type CallbackParseResult =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly reason: "wrong_state" | "missing_code" | "oauth_error"; readonly message: string }

export function parseCallbackUrl(rawUrl: string, expectedState: string): CallbackParseResult {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return { ok: false, reason: "wrong_state", message: "Invalid callback URL" }
  }
  if (url.searchParams.get("state") !== expectedState) {
    return { ok: false, reason: "wrong_state", message: "Sign-in state mismatch" }
  }
  const error = url.searchParams.get("error")
  if (error === "access_denied") {
    return { ok: false, reason: "oauth_error", message: "Sign-in was canceled" }
  }
  if (error) {
    return { ok: false, reason: "oauth_error", message: `Google sign-in failed: ${error}` }
  }
  const code = url.searchParams.get("code")
  if (!code) {
    return { ok: false, reason: "missing_code", message: "Missing authorization code" }
  }
  return { ok: true, code }
}

async function postToken(
  client: GoogleAiPlanClient,
  params: Record<string, string>,
  dpop: string,
  fetchFn: FetchLike,
): Promise<TokenCallResult> {
  const response = await fetchFn(TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      DPoP: dpop,
    },
    body: new URLSearchParams({
      ...params,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    }),
    signal: AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  let body: TokenResponseBody
  try {
    body = JSON.parse(text) as TokenResponseBody
  } catch {
    body = { error: `HTTP ${response.status}`, error_description: text }
  }
  const serverTime = Date.parse(response.headers.get("date") ?? "")
  return {
    status: response.status,
    body,
    nonce: response.headers.get("dpop-nonce") ?? undefined,
    serverTime: Number.isNaN(serverTime) ? undefined : Math.floor(serverTime / 1000),
  }
}

function describeTokenError(prefix: string, status: number, body: TokenResponseBody): Error {
  return new Error(`${prefix}: ${status} ${body.error ?? ""} ${body.error_description ?? ""}`.trim())
}

function accessExpiry(body: TokenResponseBody, nowMs = Date.now()): number {
  return Math.floor(nowMs + (body.expires_in ?? 3599) * 1000)
}

export async function exchangeCode(
  client: GoogleAiPlanClient,
  input: {
    readonly code: string
    readonly verifier: string
    readonly nonce: string
    readonly dpopKey: EcPrivateJwk
    readonly redirectUri: string
  },
  fetchFn: FetchLike = fetch,
  nowMs?: number,
): Promise<OAuthTokens> {
  // Code exchange requires sha256(code) as jti; a random jti fails and burns the single-use code.
  const jti = await sha256Base64url(input.code)
  const dpop = await createDpopProof(input.dpopKey, { htm: "POST", htu: TOKEN_URL, jti })
  const { status, body } = await postToken(
    client,
    {
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.verifier,
      redirect_uri: input.redirectUri,
    },
    dpop,
    fetchFn,
  )
  if (status !== 200 || !body.access_token || !body.refresh_token) {
    throw describeTokenError("Google sign-in failed", status, body)
  }
  const grantedScopes = (body.scope ?? "").split(" ")
  if (!grantedScopes.includes(QUOTA_SCOPE)) {
    throw new Error("Google did not grant access to the Google AI Ultra plan. Try signing in again.")
  }
  const claims = validateIdToken(body.id_token, {
    nonce: input.nonce,
    clientId: client.clientId,
    nowMs,
  })
  return {
    access: body.access_token,
    refresh: body.refresh_token,
    expires: accessExpiry(body, nowMs),
    metadata: {
      dpopKey: input.dpopKey,
      ...(claims.email ? { email: claims.email } : {}),
    },
  }
}

export async function refreshAccessToken(
  client: GoogleAiPlanClient,
  input: {
    readonly refresh: string
    readonly metadata?: Record<string, unknown>
  },
  fetchFn: FetchLike = fetch,
  nowMs?: number,
): Promise<OAuthTokens> {
  const dpopKey = readDpopKey(input.metadata?.dpopKey)
  if (!dpopKey) throw new Error(SIGN_IN_AGAIN)
  const savedNonce = typeof input.metadata?.dpopNonce === "string" ? input.metadata.dpopNonce : undefined
  const email = typeof input.metadata?.email === "string" ? input.metadata.email : undefined
  const claims: { nonce?: string; iat?: number } = savedNonce ? { nonce: savedNonce } : {}

  const callRefresh = async () => {
    const proof = await createDpopProof(dpopKey, {
      htm: "POST",
      htu: TOKEN_URL,
      jti: randomToken(24),
      ...claims,
    })
    return postToken(client, { grant_type: "refresh_token", refresh_token: input.refresh }, proof, fetchFn)
  }

  let result = await callRefresh()
  // Retry once for a fresh DPoP-Nonce and once for clock skew (>10 s ahead of Google), in either order.
  for (let retry = 0; retry < 2; retry++) {
    if (result.body.error === "use_dpop_nonce" && result.nonce && claims.nonce !== result.nonce) {
      claims.nonce = result.nonce
    } else if (result.body.error === "invalid_dpop_proof" && claims.iat === undefined && result.serverTime) {
      claims.iat = result.serverTime
    } else {
      break
    }
    result = await callRefresh()
  }

  const { status, body, nonce } = result
  if (status !== 200 || !body.access_token) {
    if (body.error === "invalid_grant" || body.error === "unauthorized_client") {
      throw new Error(SIGN_IN_AGAIN)
    }
    throw describeTokenError("Google token refresh failed", status, body)
  }

  const nextNonce = nonce ?? claims.nonce
  return {
    access: body.access_token,
    refresh: body.refresh_token ?? input.refresh,
    expires: accessExpiry(body, nowMs),
    metadata: {
      dpopKey,
      ...(nextNonce ? { dpopNonce: nextNonce } : {}),
      ...(email ? { email } : {}),
    },
  }
}

export interface AuthorizationSession {
  readonly url: string
  readonly redirectUri: string
  readonly expiresAt: number
  readonly callback: Promise<OAuthTokens>
  readonly submit: (redirectUrl: string) => Promise<void>
  readonly close: () => void
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

function sendHtml(res: ServerResponse, status: number, title: string, message: string): void {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
  res.end(
    `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body></html>`,
  )
}

/**
 * Start a loopback OAuth authorization session on 127.0.0.1 with an ephemeral port.
 * Both browser redirect and manual URL paste share a single settlement guard so the code is exchanged once.
 */
export async function startAuthorization(
  client: GoogleAiPlanClient,
  options?: {
    readonly fetchFn?: FetchLike
    readonly timeoutMs?: number
    readonly nowMs?: number
  },
): Promise<AuthorizationSession> {
  const fetchFn = options?.fetchFn ?? fetch
  const timeoutMs = options?.timeoutMs ?? CALLBACK_TIMEOUT_MS
  const { verifier, challenge } = await generatePkce()
  const state = randomToken(32)
  const nonce = randomToken(32)
  const dpopKey = await createDpopKey()

  let settled = false
  let exchanging = false
  let resolveCallback!: (tokens: OAuthTokens) => void
  let rejectCallback!: (error: Error) => void
  const callback = new Promise<OAuthTokens>((resolve, reject) => {
    resolveCallback = resolve
    rejectCallback = reject
  })

  let server: Server | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const close = () => {
    if (timer) {
      clearTimeout(timer)
      timer = undefined
    }
    if (server) {
      const current = server
      server = undefined
      current.close()
    }
  }

  const settleOk = (tokens: OAuthTokens) => {
    if (settled) return
    settled = true
    close()
    resolveCallback(tokens)
  }

  const settleErr = (error: unknown) => {
    if (settled) return
    settled = true
    close()
    rejectCallback(error instanceof Error ? error : new Error(String(error)))
  }

  let redirectUri = ""

  const completeWithCode = async (code: string): Promise<OAuthTokens> => {
    if (settled || exchanging) throw new Error("Authorization already in progress or completed")
    exchanging = true
    try {
      const tokens = await exchangeCode(
        client,
        { code, verifier, nonce, dpopKey, redirectUri },
        fetchFn,
        options?.nowMs,
      )
      settleOk(tokens)
      return tokens
    } catch (error) {
      settleErr(error)
      throw error
    }
  }

  const handleRequest = (req: IncomingMessage, res: ServerResponse) => {
    const raw = req.url ?? "/"
    const url = new URL(raw, redirectUri)
    if (url.pathname !== CALLBACK_PATH) {
      res.writeHead(404, { "Content-Type": "text/plain" })
      res.end("Not found")
      return
    }
    const parsed = parseCallbackUrl(url.toString(), state)
    if (!parsed.ok) {
      if (parsed.reason === "wrong_state") {
        sendHtml(res, 400, "Sign-in ignored", parsed.message)
        return
      }
      sendHtml(res, 400, "Sign-in failed", parsed.message)
      settleErr(new Error(parsed.message))
      return
    }
    void completeWithCode(parsed.code).then(
      () => {
        sendHtml(res, 200, "Signed in", "Google AI Ultra is connected. You can close this tab and return to OpenCode.")
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        sendHtml(res, 500, "Sign-in failed", message)
      },
    )
  }

  server = createServer(handleRequest)
  await new Promise<void>((resolve, reject) => {
    server?.once("error", reject)
    server?.listen(0, "127.0.0.1", () => {
      server?.off("error", reject)
      resolve()
    })
  })

  const address = server.address() as AddressInfo
  redirectUri = `http://127.0.0.1:${address.port}${CALLBACK_PATH}`
  const url = buildAuthorizeUrl({ clientId: client.clientId, redirectUri, challenge, state, nonce })
  const expiresAt = (options?.nowMs ?? Date.now()) + timeoutMs

  timer = setTimeout(() => {
    settleErr(new Error("Google sign-in timed out before the browser callback arrived"))
  }, timeoutMs)

  const submit = async (pastedUrl: string): Promise<void> => {
    if (settled || exchanging) throw new Error("Authorization already in progress or completed")
    const parsed = parseCallbackUrl(pastedUrl.trim(), state)
    if (!parsed.ok) {
      // A bad paste rejects only this submit call; the listener stays active unless the user canceled explicitly.
      if (parsed.reason === "oauth_error") settleErr(new Error(parsed.message))
      throw new Error(parsed.message)
    }
    await completeWithCode(parsed.code)
  }

  return { url, redirectUri, expiresAt, callback, submit, close }
}

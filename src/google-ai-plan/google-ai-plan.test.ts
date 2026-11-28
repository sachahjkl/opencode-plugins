import { describe, expect, test } from "bun:test"
import {
  base64url,
  createDpopKey,
  createDpopProof,
  generatePkce,
  readDpopKey,
  sha256Base64url,
  validateIdToken,
} from "./dpop.ts"
import { rewriteInteractionsRequest } from "./models.ts"
import {
  buildAuthorizeUrl,
  exchangeCode,
  type FetchLike,
  type GoogleAiPlanClient,
  parseCallbackUrl,
  QUOTA_SCOPE,
  refreshAccessToken,
  resolveClient,
  SIGN_IN_AGAIN,
  startAuthorization,
  TOKEN_URL,
} from "./oauth.ts"

const TEST_CLIENT: GoogleAiPlanClient = {
  clientId: "test-client-id.apps.googleusercontent.com",
  clientSecret: "test-client-secret",
}

function makeFakeIdToken(claims: Record<string, unknown>): string {
  const header = base64url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })))
  const payload = base64url(new TextEncoder().encode(JSON.stringify(claims)))
  return `${header}.${payload}.fakesig`
}

function decodeJwtPart(token: string, index: 0 | 1): Record<string, unknown> {
  const part = token.split(".")[index]
  if (!part) throw new Error(`missing JWT part ${index}`)
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>
}

describe("dpop and id token", () => {
  test("createDpopProof emits only public JWK fields and a verifiable raw 64-byte ES256 signature", async () => {
    const key = await createDpopKey()
    const proof = await createDpopProof(key, {
      htm: "POST",
      htu: TOKEN_URL,
      jti: "jti-123",
      nonce: "nonce-abc",
      iat: 1_700_000_000,
    })

    const parts = proof.split(".")
    expect(parts.length).toBe(3)

    const header = decodeJwtPart(proof, 0)
    expect(header.typ).toBe("dpop+jwt")
    expect(header.alg).toBe("ES256")
    const jwk = header.jwk as Record<string, unknown>
    expect(Object.keys(jwk).sort()).toEqual(["crv", "kty", "x", "y"])
    expect(jwk.d).toBeUndefined()
    expect(jwk.ext).toBeUndefined()
    expect(jwk.key_ops).toBeUndefined()

    const payload = decodeJwtPart(proof, 1)
    expect(payload).toEqual({
      jti: "jti-123",
      htm: "POST",
      htu: TOKEN_URL,
      iat: 1_700_000_000,
      nonce: "nonce-abc",
    })

    const sigBytes = Buffer.from(parts[2] ?? "", "base64url")
    expect(sigBytes.length).toBe(64)

    const pubKey = await crypto.subtle.importKey(
      "jwk",
      { kty: key.kty, crv: key.crv, x: key.x, y: key.y },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    )
    const verified = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pubKey,
      sigBytes,
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    )
    expect(verified).toBe(true)
  })

  test("readDpopKey rejects malformed keys", () => {
    expect(readDpopKey(undefined)).toBeUndefined()
    expect(readDpopKey({ kty: "EC", crv: "P-256" })).toBeUndefined()
    expect(readDpopKey({ kty: "EC", crv: "P-256", x: "a", y: "b", d: "c" })).toEqual({
      kty: "EC",
      crv: "P-256",
      x: "a",
      y: "b",
      d: "c",
    })
  })

  test("generatePkce challenge matches sha256(verifier)", async () => {
    const { verifier, challenge } = await generatePkce()
    expect(challenge).toBe(await sha256Base64url(verifier))
  })

  test("validateIdToken checks issuer, audience, nonce and expiry", () => {
    const nowMs = 1_700_000_000_000
    const valid = makeFakeIdToken({
      iss: "https://accounts.google.com",
      aud: TEST_CLIENT.clientId,
      nonce: "n1",
      exp: 1_700_003_600,
      email: "user@example.com",
    })
    expect(validateIdToken(valid, { nonce: "n1", clientId: TEST_CLIENT.clientId, nowMs }).email).toBe(
      "user@example.com",
    )

    const wrongNonce = makeFakeIdToken({
      iss: "https://accounts.google.com",
      aud: TEST_CLIENT.clientId,
      nonce: "other",
      exp: 1_700_003_600,
    })
    expect(() => validateIdToken(wrongNonce, { nonce: "n1", clientId: TEST_CLIENT.clientId, nowMs })).toThrow()

    const expired = makeFakeIdToken({
      iss: "https://accounts.google.com",
      aud: TEST_CLIENT.clientId,
      nonce: "n1",
      exp: 1_699_999_000,
    })
    expect(() => validateIdToken(expired, { nonce: "n1", clientId: TEST_CLIENT.clientId, nowMs })).toThrow()
  })
})

describe("oauth exchange and refresh", () => {
  test("resolveClient prefers plugin options over environment variables", () => {
    expect(
      resolveClient(
        { clientId: "opt-id", clientSecret: "opt-secret" },
        { GOOGLE_AI_PLAN_CLIENT_ID: "env-id", GOOGLE_AI_PLAN_CLIENT_SECRET: "env-secret" },
      ),
    ).toEqual({ clientId: "opt-id", clientSecret: "opt-secret" })

    expect(
      resolveClient({}, { GOOGLE_AI_PLAN_CLIENT_ID: "env-id", GOOGLE_AI_PLAN_CLIENT_SECRET: "env-secret" }),
    ).toEqual({ clientId: "env-id", clientSecret: "env-secret" })

    expect(resolveClient({}, {})).toBeUndefined()
  })

  test("buildAuthorizeUrl includes PKCE, state, nonce and quota scope", () => {
    const url = new URL(
      buildAuthorizeUrl({
        clientId: TEST_CLIENT.clientId,
        redirectUri: "http://127.0.0.1:43210/oauth2callback",
        challenge: "chal",
        state: "st",
        nonce: "nn",
      }),
    )
    expect(url.searchParams.get("client_id")).toBe(TEST_CLIENT.clientId)
    expect(url.searchParams.get("code_challenge")).toBe("chal")
    expect(url.searchParams.get("code_challenge_method")).toBe("S256")
    expect(url.searchParams.get("state")).toBe("st")
    expect(url.searchParams.get("nonce")).toBe("nn")
    expect(url.searchParams.get("scope")?.split(" ")).toContain(QUOTA_SCOPE)
  })

  test("parseCallbackUrl handles success, wrong state, access_denied and missing code", () => {
    expect(parseCallbackUrl("http://127.0.0.1:9999/oauth2callback?code=abc&state=s1", "s1")).toEqual({
      ok: true,
      code: "abc",
    })
    expect(parseCallbackUrl("http://127.0.0.1:9999/oauth2callback?code=abc&state=wrong", "s1")).toMatchObject({
      ok: false,
      reason: "wrong_state",
    })
    expect(parseCallbackUrl("http://127.0.0.1:9999/oauth2callback?error=access_denied&state=s1", "s1")).toMatchObject({
      ok: false,
      reason: "oauth_error",
    })
    expect(parseCallbackUrl("http://127.0.0.1:9999/oauth2callback?state=s1", "s1")).toMatchObject({
      ok: false,
      reason: "missing_code",
    })
  })

  test("exchangeCode uses sha256(code) as DPoP jti and enforces quota scope", async () => {
    const dpopKey = await createDpopKey()
    const nowMs = 1_700_000_000_000
    const code = "auth-code-xyz"
    let seenDpop = ""

    const mockFetch: FetchLike = async (_url, init) => {
      seenDpop = new Headers(init?.headers).get("dpop") ?? ""
      return new Response(
        JSON.stringify({
          access_token: "acc-1",
          refresh_token: "ref-1",
          expires_in: 3600,
          scope: `openid email ${QUOTA_SCOPE}`,
          id_token: makeFakeIdToken({
            iss: "https://accounts.google.com",
            aud: TEST_CLIENT.clientId,
            nonce: "nonce-1",
            exp: Math.floor(nowMs / 1000) + 3600,
            email: "ultra@example.com",
          }),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }

    const tokens = await exchangeCode(
      TEST_CLIENT,
      {
        code,
        verifier: "ver-1",
        nonce: "nonce-1",
        dpopKey,
        redirectUri: "http://127.0.0.1:1234/oauth2callback",
      },
      mockFetch,
      nowMs,
    )

    expect(tokens.access).toBe("acc-1")
    expect(tokens.refresh).toBe("ref-1")
    expect(tokens.expires).toBe(nowMs + 3_600_000)
    expect(tokens.metadata.email).toBe("ultra@example.com")
    expect(decodeJwtPart(seenDpop, 1).jti).toBe(await sha256Base64url(code))

    const missingScopeFetch: FetchLike = async () =>
      new Response(
        JSON.stringify({
          access_token: "acc-1",
          refresh_token: "ref-1",
          expires_in: 3600,
          scope: "openid email",
          id_token: makeFakeIdToken({
            iss: "https://accounts.google.com",
            aud: TEST_CLIENT.clientId,
            nonce: "nonce-1",
            exp: Math.floor(nowMs / 1000) + 3600,
          }),
        }),
        { status: 200 },
      )

    await expect(
      exchangeCode(
        TEST_CLIENT,
        { code, verifier: "ver-1", nonce: "nonce-1", dpopKey, redirectUri: "http://127.0.0.1:1234/oauth2callback" },
        missingScopeFetch,
        nowMs,
      ),
    ).rejects.toThrow("Google AI Ultra plan")
  })

  test("refreshAccessToken retries once for use_dpop_nonce and once for invalid_dpop_proof clock skew", async () => {
    const dpopKey = await createDpopKey()
    const seenPayloads: Record<string, unknown>[] = []
    let call = 0

    const mockFetch: FetchLike = async (_url, init) => {
      call += 1
      const dpop = new Headers(init?.headers).get("dpop") ?? ""
      seenPayloads.push(decodeJwtPart(dpop, 1))
      if (call === 1) {
        return new Response(JSON.stringify({ error: "use_dpop_nonce" }), {
          status: 400,
          headers: { "DPoP-Nonce": "fresh-nonce-1" },
        })
      }
      if (call === 2) {
        return new Response(JSON.stringify({ error: "invalid_dpop_proof" }), {
          status: 400,
          headers: { Date: "Wed, 15 Nov 2023 00:00:00 GMT" },
        })
      }
      return new Response(JSON.stringify({ access_token: "acc-refreshed", expires_in: 1800 }), {
        status: 200,
        headers: { "DPoP-Nonce": "fresh-nonce-2" },
      })
    }

    const refreshed = await refreshAccessToken(
      TEST_CLIENT,
      { refresh: "ref-1", metadata: { dpopKey, email: "ultra@example.com" } },
      mockFetch,
      1_700_000_000_000,
    )

    expect(call).toBe(3)
    expect(seenPayloads[0]?.nonce).toBeUndefined()
    expect(seenPayloads[1]?.nonce).toBe("fresh-nonce-1")
    expect(seenPayloads[2]?.nonce).toBe("fresh-nonce-1")
    expect(seenPayloads[2]?.iat).toBe(Math.floor(Date.parse("Wed, 15 Nov 2023 00:00:00 GMT") / 1000))
    expect(refreshed.access).toBe("acc-refreshed")
    expect(refreshed.refresh).toBe("ref-1")
    expect(refreshed.metadata.dpopNonce).toBe("fresh-nonce-2")
    expect(refreshed.metadata.email).toBe("ultra@example.com")
  })

  test("refreshAccessToken maps invalid_grant to sign-in-again message", async () => {
    const dpopKey = await createDpopKey()
    const mockFetch: FetchLike = async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })

    await expect(
      refreshAccessToken(TEST_CLIENT, { refresh: "ref-1", metadata: { dpopKey } }, mockFetch),
    ).rejects.toThrow(SIGN_IN_AGAIN)
  })
})

describe("loopback authorization session", () => {
  test("ignores wrong state and favicon, then settles on valid browser callback", async () => {
    const nowMs = 1_700_000_000_000
    let nonceFromAuthUrl = ""

    const mockFetch: FetchLike = async () =>
      new Response(
        JSON.stringify({
          access_token: "acc-live",
          refresh_token: "ref-live",
          expires_in: 3600,
          scope: `openid email ${QUOTA_SCOPE}`,
          id_token: makeFakeIdToken({
            iss: "https://accounts.google.com",
            aud: TEST_CLIENT.clientId,
            nonce: nonceFromAuthUrl,
            exp: Math.floor(nowMs / 1000) + 3600,
            email: "browser@example.com",
          }),
        }),
        { status: 200 },
      )

    const session = await startAuthorization(TEST_CLIENT, { fetchFn: mockFetch, nowMs, timeoutMs: 10_000 })
    try {
      const authUrl = new URL(session.url)
      const state = authUrl.searchParams.get("state") ?? ""
      nonceFromAuthUrl = authUrl.searchParams.get("nonce") ?? ""

      const origin = new URL(session.redirectUri).origin
      expect((await fetch(`${origin}/favicon.ico`)).status).toBe(404)
      expect((await fetch(`${session.redirectUri}?code=bad&state=wrong`)).status).toBe(400)

      // A bad manual paste rejects only that paste and leaves the listener alive.
      await expect(session.submit(`${session.redirectUri}?code=bad&state=wrong`)).rejects.toThrow("state mismatch")

      const okRes = await fetch(`${session.redirectUri}?code=good-code&state=${state}`)
      expect(okRes.status).toBe(200)

      const tokens = await session.callback
      expect(tokens.access).toBe("acc-live")
      expect(tokens.metadata.email).toBe("browser@example.com")
    } finally {
      session.close()
    }
  })

  test("submit manual redirect URL settles callback and prevents double exchange", async () => {
    const nowMs = 1_700_000_000_000
    let exchangeCalls = 0
    let nonceFromAuthUrl = ""

    const mockFetch: FetchLike = async () => {
      exchangeCalls += 1
      return new Response(
        JSON.stringify({
          access_token: "acc-paste",
          refresh_token: "ref-paste",
          expires_in: 3600,
          scope: `openid ${QUOTA_SCOPE}`,
          id_token: makeFakeIdToken({
            iss: "https://accounts.google.com",
            aud: TEST_CLIENT.clientId,
            nonce: nonceFromAuthUrl,
            exp: Math.floor(nowMs / 1000) + 3600,
          }),
        }),
        { status: 200 },
      )
    }

    const session = await startAuthorization(TEST_CLIENT, { fetchFn: mockFetch, nowMs, timeoutMs: 10_000 })
    try {
      const authUrl = new URL(session.url)
      const state = authUrl.searchParams.get("state") ?? ""
      nonceFromAuthUrl = authUrl.searchParams.get("nonce") ?? ""

      await session.submit(`${session.redirectUri}?code=paste-code&state=${state}`)
      const tokens = await session.callback
      expect(tokens.access).toBe("acc-paste")
      expect(exchangeCalls).toBe(1)

      await expect(session.submit(`${session.redirectUri}?code=paste-code&state=${state}`)).rejects.toThrow()
      expect(exchangeCalls).toBe(1)
    } finally {
      session.close()
    }
  })
})

describe("interactions request rewrite", () => {
  test("rewrites /v1beta/interactions to :createPerUserQuota and moves x-goog-api-key to Bearer", async () => {
    const original = new Request("https://generativelanguage.googleapis.com/v1beta/interactions?alt=sse", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": "oauth-access-token",
        "X-Custom": "keep-me",
      },
      body: JSON.stringify({ model: "gemini-4-neon", store: false, stream: true }),
    })

    const rewritten = await rewriteInteractionsRequest(original)
    expect(rewritten.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota?alt=sse",
    )
    expect(rewritten.headers.get("authorization")).toBe("Bearer oauth-access-token")
    expect(rewritten.headers.get("x-goog-api-key")).toBeNull()
    expect(rewritten.headers.get("x-custom")).toBe("keep-me")
    expect(await rewritten.json()).toEqual({ model: "gemini-4-neon", store: false, stream: true })
  })

  test("does not double-append :createPerUserQuota or overwrite existing Authorization", async () => {
    const alreadyRewritten = new Request(
      "https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer existing-token",
        },
        body: "{}",
      },
    )

    const result = await rewriteInteractionsRequest(alreadyRewritten)
    expect(result).toBe(alreadyRewritten)
    expect(result.url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota")
    expect(result.headers.get("authorization")).toBe("Bearer existing-token")
  })
})

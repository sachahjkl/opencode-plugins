const encoder = new TextEncoder()

export interface EcPrivateJwk {
  readonly kty: string
  readonly crv: string
  readonly x: string
  readonly y: string
  readonly d: string
}

export interface PkcePair {
  readonly verifier: string
  readonly challenge: string
}

export interface IdTokenClaims {
  readonly iss?: string
  readonly aud?: string
  readonly exp?: number
  readonly nonce?: string
  readonly email?: string
}

export function base64url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  return Buffer.from(view).toString("base64url")
}

export function randomToken(byteLength: number): string {
  return base64url(crypto.getRandomValues(new Uint8Array(byteLength)))
}

export async function sha256Base64url(input: string): Promise<string> {
  return base64url(await crypto.subtle.digest("SHA-256", encoder.encode(input)))
}

export async function generatePkce(): Promise<PkcePair> {
  const verifier = randomToken(32)
  const challenge = await sha256Base64url(verifier)
  return { verifier, challenge }
}

export async function createDpopKey(): Promise<EcPrivateJwk> {
  const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])
  const jwk = await crypto.subtle.exportKey("jwk", privateKey)
  if (
    typeof jwk.kty !== "string" ||
    typeof jwk.crv !== "string" ||
    typeof jwk.x !== "string" ||
    typeof jwk.y !== "string" ||
    typeof jwk.d !== "string"
  ) {
    throw new Error("failed to export P-256 DPoP key")
  }
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }
}

export function readDpopKey(raw: unknown): EcPrivateJwk | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const key = raw as Record<string, unknown>
  if (
    typeof key.kty !== "string" ||
    typeof key.crv !== "string" ||
    typeof key.x !== "string" ||
    typeof key.y !== "string" ||
    typeof key.d !== "string"
  ) {
    return undefined
  }
  return { kty: key.kty, crv: key.crv, x: key.x, y: key.y, d: key.d }
}

/**
 * Sign a DPoP proof JWT (RFC 9449) for the given HTTP method and URL.
 * Google rejects extra JWK properties like ext or key_ops, and expects raw 64-byte R||S signatures.
 */
export async function createDpopProof(
  key: EcPrivateJwk,
  input: {
    readonly htm: string
    readonly htu: string
    readonly jti: string
    readonly nonce?: string
    readonly iat?: number
  },
): Promise<string> {
  const { kty, crv, x, y } = key
  const header = { typ: "dpop+jwt", alg: "ES256", jwk: { kty, crv, x, y } }
  const iat = input.iat ?? Math.floor(Date.now() / 1000)
  const payload: Record<string, string | number> = {
    jti: input.jti,
    htm: input.htm,
    htu: input.htu,
    iat,
  }
  if (input.nonce !== undefined) payload.nonce = input.nonce
  const encoded = `${base64url(encoder.encode(JSON.stringify(header)))}.${base64url(encoder.encode(JSON.stringify(payload)))}`
  const signingKey = await crypto.subtle.importKey("jwk", key, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey, encoder.encode(encoded))
  return `${encoded}.${base64url(signature)}`
}

export function parseIdTokenClaims(idToken: string | undefined): IdTokenClaims | undefined {
  if (!idToken) return undefined
  const payload = idToken.split(".")[1]
  if (!payload) return undefined
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown
    if (!parsed || typeof parsed !== "object") return undefined
    const record = parsed as Record<string, unknown>
    return {
      iss: typeof record.iss === "string" ? record.iss : undefined,
      aud: typeof record.aud === "string" ? record.aud : undefined,
      exp: typeof record.exp === "number" ? record.exp : undefined,
      nonce: typeof record.nonce === "string" ? record.nonce : undefined,
      email: typeof record.email === "string" ? record.email : undefined,
    }
  } catch {
    return undefined
  }
}

/** Validate ID token issuer, audience, nonce and expiry (OpenID Connect Core 3.1.3.7 over TLS). */
export function validateIdToken(
  idToken: string | undefined,
  expected: { readonly nonce: string; readonly clientId: string; readonly nowMs?: number },
): IdTokenClaims {
  const claims = parseIdTokenClaims(idToken)
  if (!claims) throw new Error("Google sign-in returned no valid ID token")
  const issuerOk = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com"
  const nowMs = expected.nowMs ?? Date.now()
  const notExpired = (claims.exp ?? 0) * 1000 > nowMs - 60_000
  if (!issuerOk || claims.aud !== expected.clientId || claims.nonce !== expected.nonce || !notExpired) {
    throw new Error("Google sign-in returned an ID token that failed validation")
  }
  return claims
}

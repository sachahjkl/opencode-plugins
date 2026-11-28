# Google AI Plan

## Purpose

Use a Google AI Ultra subscription in OpenCode through Google's Interactions per-user-quota endpoint
(`/v1beta/interactions:createPerUserQuota`), without an API key and without spoofing Antigravity.

## Provider And Models

- Provider ID: `google-ai-plan`, integration ID: `google-ai-plan`, activation: `auto`.
- Runtime driver: OpenCode's built-in `@opencode/ai/providers/google/interactions`.
  OpenCode already builds stateless Interactions requests (`store: false`, SSE streaming, typed steps and
  `thinkingLevel` variants). Reusing it avoids reimplementing a streaming protocol driver.
- Fixed model list (the per-user-quota plan has no model discovery endpoint):
  - `gemini-4-hydrogen` (`low`, `medium`, `high`, `xhigh`)
  - `gemini-4-neon` (`low`, `medium`, `high`, `xhigh`)
  - `gemini-4-carbon` (`low`, `medium`, `high`)
  - `gemini-3.5-flash-lite` (`minimal`, `low`, `medium`, `high`)

Refused: attaching the OAuth method to the built-in `google` provider. A separate provider never conflicts with a
pay-as-you-go Google API key or with `experimental.recommended_api`.

## OAuth And DPoP

Google requires a Desktop OAuth client approved for `https://www.googleapis.com/auth/generative-language.peruserquota`.
The plugin ships no OAuth client credentials. It reads `clientId` and `clientSecret` from plugin `options`, or from
`GOOGLE_AI_PLAN_CLIENT_ID` and `GOOGLE_AI_PLAN_CLIENT_SECRET`.

- **Loopback callback**: listens on `127.0.0.1` with an ephemeral port (`0`) at `/oauth2callback`, and accepts manual
  redirect URL paste through `submit`. Both paths validate `state`. A bad paste rejects only that `submit` call and
  leaves the listener running. A single settlement guard stops duplicate code exchanges.
- **DPoP (RFC 9449)**: each sign-in creates an ECDSA P-256 key pair stored in `credential.metadata.dpopKey`. The JWT
  header exposes only `kty`, `crv`, `x` and `y` (Google rejects `ext` and `key_ops`). WebCrypto produces raw 64-byte
  `R||S` signatures as Google requires.
- **Code exchange**: `jti` is `base64url(sha256(code))`. A random `jti` fails and burns the single-use code. The
  plugin verifies that the granted scope contains `generative-language.peruserquota` and checks the ID token's `iss`,
  `aud`, `nonce` and `exp`.
- **Token refresh**: uses a random `jti` and the saved `credential.metadata.dpopNonce`. On `use_dpop_nonce` it retries
  with the response's `DPoP-Nonce` header; on `invalid_dpop_proof` it retries once with the response's `Date` header as
  `iat` (clock skew). At most two retries run. `invalid_grant` and `unauthorized_client` ask the user to sign in again.

Refused: a separate account file on disk. OpenCode's `Credential.OAuth` stores `access`, `refresh`, `expires` and
`metadata` natively and triggers `refresh` automatically.

## Request Rewrite

OpenCode's `@opencode/ai/providers/google/interactions` sends `POST .../v1beta/interactions` with the credential in
`x-goog-api-key`. The `session.hook("http.request")` handler filters strictly on `providerID === "google-ai-plan"`:

1. Rewrites pathname `.../interactions` to `.../interactions:createPerUserQuota`.
2. Moves `x-goog-api-key` into `Authorization: Bearer <token>` and deletes `x-goog-api-key` when `Authorization` is
   absent. Model calls carry no DPoP header.

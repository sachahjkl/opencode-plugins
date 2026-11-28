# Secrets

## Purpose

The agent needs a token or a password. It asks the user through a form, the value goes to the system keyring, and
later shell commands receive it as an environment variable. The value never enters the model context.

## Storage

The option `backend` selects one store: `keyring` (default) for a desktop, `openbao` for a server. Each store has
four operations: store, lookup, clear, list. The tools, the injection and the redaction are the same for both.

The store is the only record of the secrets. A second index (in `ctx.storage`) can disagree with the store, so there
is none. A list never brings a value into the plugin process.

### Keyring

- The Secret Service of the desktop (GNOME Keyring here), through `secret-tool` from libsecret.
  Attributes: `service=opencode-secrets`, `name=<NAME>`, `description=<text>`.
- The value goes to `secret-tool store` on standard input, never in the arguments.
- `search` prints the attributes on standard error and the label and the value on standard output. The order between
  two streams is lost, so the description is an attribute, not the label. The plugin reads only standard error.
- Option: `keyring.secretTool`, the path of `secret-tool` (default: `secret-tool` on `PATH`).

Refused: `Bun.secrets`. It loads `libsecret-1.so` with `dlopen`, which fails on NixOS. Refused: a D-Bus client
library. It is a runtime dependency that OpenCode must install for a local plugin.

### OpenBao

A server has no desktop session, so no Secret Service. OpenBao (or Vault) is the store of a server.

- KV v2 engine. A secret is `<mount>/data/<path>/<NAME>`, with the value in the field `value`. The description is in
  the custom metadata of the secret, so that a list reads metadata only, never values.
- Clear deletes the metadata path: all versions go. A removed secret must not come back with an undelete.
- Options: `openbao.address`, `openbao.mount` (default `secret`), `openbao.path` (default `opencode`).
- Authentication, one of:
  - `openbao.tokenFile`: a file that holds a token.
  - `openbao.roleIdFile` and `openbao.secretIdFile`: an AppRole of the host, mounted at `auth/approle`.
- The credentials are in files, never in the configuration: SOPS writes them on the host. The plugin reads the files
  at each login, so a rotation needs no restart.
- An AppRole token is kept until 80 % of its lease. If OpenBao refuses a request with 403, the plugin logs in again
  once and retries: the token can expire or be revoked before the plugin knows it.
- Each request stops after 10 s. The plugin reads the store list at setup without waiting for it, so a slow or
  absent OpenBao does not delay OpenCode.
- The policy of the host needs `create`, `update`, `read` on `<mount>/data/<path>/*`, and `create`, `update`, `read`,
  `delete`, `list` on `<mount>/metadata/<path>/*` and `list` on `<mount>/metadata/<path>`.

All hosts that use the same path share the secrets. A secret that the user gives on the desktop is then usable on the
server. A host that must not share uses its own path and policy.

Refused: the `bao` command line. It is one more program on each host, and it takes the token from the environment or
a file in the home folder. The HTTP API needs only `fetch`. Refused: a Vault client library, for the same reason as
D-Bus.

## Names

A secret name is an environment variable name: `^[A-Z][A-Z0-9_]{0,63}$`. The name is the variable that the shell
receives, so there is no mapping to configure.

## Request

`secret_request` makes one form in the calling session, with one string field. Every OpenCode client shows forms:
the native client, the web client and the mobile application.

1. Subscribe to `form.replied` and `form.cancelled` before the form exists, so that a fast answer is not lost.
2. Create the form with `opencode api post /api/session/<id>/form`. The payload holds no secret.
3. Wait for the event of this form ID. If the tool call stops, delete the form.
4. Store the answer, then return only "stored".

Form answers are not durable events: a test answer did not appear in `opencode.db` or in `opencode.log`. The answer
goes once through the server event stream to the clients.

Limit: the form field is not masked. The form API has no password field.

## Injection

The `shell.hook("create.before")` reads the command. For each `$NAME` or `${NAME}` that is the name of a stored secret,
it reads the value and sets `env[NAME]`. A command that does not name a secret gets nothing. The hook has no session
ID, so the scope is the user, not the session.

## Redaction

Each value that the plugin reads goes into an in-memory set. The `tool.hook("execute.after")` replaces each of these
values in the text content of every tool result with `[secret:NAME]`. So `echo $TOKEN` does not show the token to the
model.

- A value is replaced only as a whole word: the characters before and after it are not letters, digits or `_`.
- Values shorter than 8 characters are not redacted.

Both rules come from a test with the value `Test`. The plugin replaced `Test` inside `Tested` and `Tests` everywhere
in the history. This damaged ordinary text, and the damaged words told the model the value. Real tokens are long and
random, so the two rules do not let them through.

Limit: redaction matches the exact value. An encoded value (base64, URL encoding) passes. The agent is not an
adversary here; the redaction stops accidents, not attacks.

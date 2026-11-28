# opencode-plugins

Agents in different sessions talk to each other, use secrets without seeing them, and sign in with a Google AI Ultra subscription.

## session-mail

Tools in the `mail` namespace:

- `mail_name`: claim a name for this session, for example `wren-build`.
- `mail_peers`: list the named sessions (`recent: true` adds recent sessions without a name).
- `mail_send`: send a message to a name or a session ID. With `wake` (default), the recipient starts a turn. With
  `notice`, it reads the message at its next turn.
- `mail_whoami`: the address of this session.
- `mail_start`: start a new top-level session in a project folder, with a name and a first message. The new session
  uses the model of the caller unless you give another one.

Tools in the `project` namespace:

- `project_update`: change the name, the color or the image (PNG, SVG, JPEG or WebP, 90 KiB or less) of a project.

The recipient sees who sent the message and how to answer. A sender can send 30 messages in 10 minutes
(options `maxPerWindow` and `windowMinutes`).

## secrets

Tools in the `secret` namespace:

- `secret_request`: show you a form for a secret, then store it. The agent gets no value back.
- `secret_list`: names and descriptions.
- `secret_delete`: remove a secret.

A shell command that contains `$NAME` or `${NAME}` gets the secret `NAME` as an environment variable. The plugin
replaces each value that it gave out with `[secret:NAME]` in tool results and in model requests.

The form field is not masked: OpenCode forms have no password field yet.

The secrets go to one of two stores:

- `keyring` (default): the Secret Service of a desktop, such as GNOME Keyring, through `secret-tool` (libsecret).
- `openbao`: the KV v2 engine of an OpenBao or Vault server, for a host without a desktop.

### OpenBao

```jsonc
{
  "package": "/path/to/opencode-plugins/src/secrets",
  "options": {
    "backend": "openbao",
    "openbao": {
      "address": "https://bao.example.com:8200",
      "mount": "secret", // default
      "path": "opencode", // default: secrets are at secret/data/opencode/<NAME>
      // Either an AppRole of the host:
      "roleIdFile": "/run/secrets/opencode-openbao-role-id",
      "secretIdFile": "/run/secrets/opencode-openbao-secret-id"
      // or a token: "tokenFile": "/run/secrets/opencode-openbao-token"
    }
  }
}
```

The credentials are only in files. The plugin reads them at each login, so a rotation needs no restart. The policy of
the host needs these rules (change `secret` and `opencode` if you change `mount` or `path`):

```hcl
path "secret/data/opencode/*" { capabilities = ["create", "update", "read"] }
path "secret/metadata/opencode/*" { capabilities = ["create", "update", "read", "delete", "list"] }
path "secret/metadata/opencode" { capabilities = ["list"] }
```

Hosts that use the same path share the secrets.

## google-ai-plan

Adds the `google-ai-plan` provider (`Google AI Ultra`) with OAuth + DPoP (RFC 9449) sign-in and routes OpenCode's
built-in Google Interactions driver to `/v1beta/interactions:createPerUserQuota`.

Models: `gemini-4-hydrogen`, `gemini-4-neon`, `gemini-4-carbon`, and `gemini-3.5-flash-lite`.

Provide an approved Google Desktop OAuth client through plugin `options` (`clientId` and `clientSecret`) or
environment variables (`GOOGLE_AI_PLAN_CLIENT_ID` and `GOOGLE_AI_PLAN_CLIENT_SECRET`). Run `opencode auth login google-ai-plan`.

## Install

Add the plugins you want to `~/.config/opencode/opencode.jsonc`. With Nix, `nix build github:sachahjkl/opencode-plugins`
gives one folder per plugin (`<out>/secrets`, `<out>/session-mail`, `<out>/google-ai-plan`).

```jsonc
{
  "plugins": [
    "/path/to/opencode-plugins/src/session-mail",
    {
      "package": "/path/to/opencode-plugins/src/secrets",
      // Only if secret-tool is not on the PATH of the OpenCode server.
      "options": { "keyring": { "secretTool": "/run/current-system/sw/bin/secret-tool" } }
    },
    {
      "package": "/path/to/opencode-plugins/src/google-ai-plan",
      "options": {
        "clientId": "<google-desktop-oauth-client-id>",
        "clientSecret": "<google-desktop-oauth-client-secret>"
      }
    }
  ]
}
```

## Development

See [AGENTS.md](AGENTS.md). The design is in [src/md](src/md/README.md).

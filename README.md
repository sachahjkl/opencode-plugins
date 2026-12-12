# opencode-plugins

Agents exchange messages, use secrets without seeing them, and request new project secrets.

## keepassxc

Load the Nix package's `keepassxc` directory. Create `~/Documents/ProjectSecrets` with mode 0700.
Ask OpenCode to create a secret by public label, such as `DEPLOY_TOKEN`. The `keepassxc_store` tool opens a local dialog.
Confirm the project folder. Enter a value or generate one. On first save, choose a password for `Projects.kdbx`.
Use KeePassXC to open the file. The tool cannot read, replace or delete an entry.

Each canonical session path has a separate group. Matching paths on synchronized machines share a group.
Groups share one database password. Save pending database edits before you use the dialog.
On a virtual desktop, set `KEEPASSXC_DISPLAY` in the server environment to the local X display.

## session-mail

Tools in the `mail` namespace:

- `mail_name`: claim a name for this session, for example `wren-build`.
- `mail_peers`: list named and running sessions, their project folders and pending question counts.
  Set `recent: true` to include recent idle sessions.
- `mail_ask`: send a question and continue working. Set `timeoutSeconds` to expire it without a notification.
- `mail_reply`: reply by message ID. A question accepts one answer. A reply reaches the original session even after a rename.
- `mail_inbox`: read the last 50 sent and received messages. Set `pending: true` to see open questions.
  Pass the oldest ID as `before` to read the next page.
- `mail_broadcast`: send an announcement. Set `to` to `"active"` for all other running sessions or give a list of names
  and session IDs. Each recipient counts toward the limit. Check the result for failures.
- `mail_send`: send a message to a name or a session ID. With `wake` (default), an idle session starts immediately.
  A busy session reads the message before its next model call. With `notice`, the session reads it at its next turn.
- `mail_whoami`: the address of this session.
- `mail_start`: start a new top-level session in a project folder, with a name and a first message. The new session
  uses the model of the caller unless you give another one.

Tools in the `project` namespace:

- `project_update`: change the name, the color or the image (PNG, SVG, JPEG or WebP, 90 KiB or less) of a project.

The recipient sees who sent the message and how to answer. A sender can send 30 messages in 10 minutes
(options `maxPerWindow` and `windowMinutes`).

To read mail in the terminal, add `"/path/to/opencode-plugins/src/mail-tui"` to `plugins` in
`~/.config/opencode/cli.json`. With Nix, use `<out>/mail-tui`. Open a session and type `/mail`.
The transcript shows a short notification such as `Mail · trame`. Select a message in `/mail` to read it.
The server stores names and message history in
`$XDG_STATE_HOME/opencode/session-mail/mail.sqlite`. Acceptance confirms delivery to OpenCode, not a read receipt.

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

## Install

Add the plugins you want to `~/.config/opencode/opencode.jsonc`. With Nix, `nix build github:sachahjkl/opencode-plugins`
gives one folder per plugin, including `<out>/keepassxc`, `<out>/secrets` and `<out>/session-mail`.

```jsonc
{
  "plugins": [
    "/path/to/opencode-plugins/src/session-mail",
    {
      "package": "/path/to/opencode-plugins/src/secrets",
      // Only if secret-tool is not on the PATH of the OpenCode server.
      "options": { "keyring": { "secretTool": "/run/current-system/sw/bin/secret-tool" } }
    }
  ]
}
```

## Development

See [AGENTS.md](AGENTS.md). The design is in [src/md](src/md/README.md).

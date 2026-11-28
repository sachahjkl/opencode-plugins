# Intent

Three OpenCode server plugins. Each plugin is one folder in `src/` that OpenCode loads as a local plugin directory
(`index.ts`). The plugins use the V2 Promise API (`@opencode/plugin`) and have no runtime dependency outside Bun,
Node built-ins and that API.

- `src/session-mail`: the sessions of one machine send messages to each other.
- `src/secrets`: the agent asks the user for a secret, the plugin keeps it in a store (the system keyring or OpenBao), and shell commands
  receive it as an environment variable. The model never sees the value.
- `src/google-ai-plan`: authenticates with a Google AI Ultra subscription via OAuth + DPoP and routes OpenCode's
  built-in Google Interactions driver to `interactions:createPerUserQuota`.

## Subtleties

- One OpenCode server runs one plugin instance per location (directory). State that all sessions share
  (the mail names) lives on disk under `$XDG_STATE_HOME`, not in `ctx.storage`, so that every instance and every
  server process sees the same state.
- The plugin context has no form API. The secrets plugin creates its form with the public CLI
  (`opencode api post /api/session/<id>/form`) and reads the answer from `ctx.event.subscribe`. The value never goes
  through a command line, because the CLI writes its arguments to `opencode.log`.
- Pure logic (address rules, output parsing, redaction) is in modules without OpenCode imports, so that `bun test`
  runs it without a server.

## File Index

- [features/session-mail.md](features/session-mail.md): addresses, delivery and limits of the messages between sessions
- [features/secrets.md](features/secrets.md): storage, request form, injection and redaction of secrets
- [features/google-ai-plan.md](features/google-ai-plan.md): OAuth with DPoP, fixed model catalog and Interactions endpoint rewrite

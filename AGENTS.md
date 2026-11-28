# opencode-plugins

Three OpenCode V2 server plugins in TypeScript, run by Bun inside the OpenCode server:

- `src/session-mail`: messages between sessions, new top-level sessions, and project name and image.
- `src/secrets`: secrets in the system keyring or OpenBao, asked through a form, given to shell commands.
- `src/google-ai-plan`: Google AI Ultra subscription authentication via OAuth + DPoP over the Interactions per-user-quota API.

## Build and test

- `nix develop` gives Bun, Node, `secret-tool`, `bao` and the hooks.
- `npm ci` fetches the type packages (`@opencode/plugin`) and TypeScript. npm, not Bun, owns the lock file, because
  Nix imports `package-lock.json`.
- `bun test` runs the unit tests. `bun run check` runs `tsc --noEmit`.
- `nix flake check` runs the tests, the type check and the pre-commit hooks.
- A test that writes to the real keyring is opt-in: `OPENCODE_SECRETS_KEYRING_TEST=1 bun test`.
- The OpenBao tests start a dev server on loopback: `OPENCODE_SECRETS_OPENBAO_TEST=1 bun test`. `nix flake check`
  turns them on.
- `nix build` gives one folder per plugin, without tests. nixconfig loads the plugins from there.

## Rules

- A plugin imports only Bun, Node built-ins and `@opencode/plugin`. OpenCode does not install the dependencies of a
  local plugin directory.
- Keep pure logic in modules without OpenCode imports, and test it there.
- A secret value never goes into a command line, a log, a tool result or `ctx.storage`.
- Comments and commit messages are in English. Comments say why.

## Changelog

- Each change that a user can see is one fragment in `changelog.d/`, in the same commit as the change.
  `changelog.d/README.md` gives the format. Do not edit `CHANGELOG.md` by hand.

## Roadmap

- `ROADMAP.md` holds the planned work: `# Roadmap`, then `## Now`, `## Next` and `## Later`, each a list. No dates,
  no front matter, plain Markdown.
- Each entry starts with a short bold summary, then one or two sentences on what it gives the user. Link the design
  in `src/md` when one exists.
- When a work is done, remove its entry in the same commit as its changelog fragment.

## Intent

- This project follows <https://srcmd.org>. The intent is in `src/md`. Read `src/md/README.md` first.
- Change the intent first, then the code and the tests, in the same commit.

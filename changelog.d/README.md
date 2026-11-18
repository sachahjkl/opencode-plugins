# Changelog fragments

Each change that a user can see is one file in this folder, in the same commit as the change.

- Name: `<yyyymmdd-hhmmss>-<subject>.md`, for example `20261118-190000-session-mail.md`.
- Line 1: `type: <type>`. The type is `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed` or `Security`.
- Line 2: empty.
- Then the text of one entry. Start with a short bold summary, then say what changed for the user.

A release moves the fragments into a new section of `CHANGELOG.md`, with its version and its date, then deletes them.

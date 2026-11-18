# Session mail

## Purpose

An agent in one session sends a message to an agent in another session, with one tool call. The recipient knows who
sent the message and can answer.

## Addresses

- The address of a session is its session ID. It always works.
- A session can claim a name: lowercase letters, digits and `-`, 2 to 32 characters. The name is the "key" that other
  sessions use. Names are easier to give to an agent than session IDs.
- The registry is one file per name: `$XDG_STATE_HOME/opencode/session-mail/names/<name>`, content = session ID.
  A claim creates the file with `O_EXCL` (`wx`), so two claims of one name cannot both succeed, also across
  processes. A JSON registry file needs a lock for the same guarantee.
- A session has at most one name. A new claim removes the old name of that session.
- A name whose session no longer exists is stale. A claim takes it over; a send removes it and fails.

Refused: the session metadata as the registry. `session.list` cannot filter on metadata, so a lookup reads every
session.

## Identity

The sender is `context.sessionID` of the tool call. The plugin writes it into the message; the model does not choose
it. So a session cannot claim to be another one. All sessions of one server run under the same user, so the plugin
does not sign messages: there is no other party to protect against.

## Delivery

- `wake` (default): `session.prompt` with `delivery: "queue"`. The message becomes a user turn of the recipient. If the
  recipient is idle, it starts; if it is busy, the message waits for the end of the current work.
- `notice`: `session.synthetic` with `resume: false`. The recipient sees the message at its next turn and does not
  start.
- The text is wrapped in `<session-mail from="..." session="..." id="...">`. The wrapper tells the recipient that the
  text comes from another agent, not from the user, and gives the reply address.
- The prompt metadata carries `{ sessionMail: { from, id } }` for clients and other plugins.

## Limits

Two agents that answer each other can loop without end. The plugin counts the messages of each sender in a sliding
window (default 30 per 10 minutes, option `maxPerWindow`) and refuses more. The counter is in memory: a restart resets
it, which is acceptable for a guard against loops.

A session cannot send to itself.

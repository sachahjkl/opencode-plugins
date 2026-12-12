# Session mail

## Purpose

An agent in one session sends a message to an agent in another session, with one tool call. The recipient knows who
sent the message and can answer.

## Addresses

- The address of a session is its session ID. It always works.
- A session can claim a name: lowercase letters, digits and `-`, 2 to 32 characters. The name is the "key" that other
  sessions use. Names are easier to give to an agent than session IDs.
- The server owns one SQLite database across locations. Unique keys enforce one name per session and one session
  per name. Check the owner outside the transaction. Only replace that owner if it still matches.
- A session has at most one name. A new claim removes the old name of that session.
- Only a confirmed missing session releases its name. A temporary service failure must preserve the address.

Refused: the session metadata as the registry. `session.list` cannot filter on metadata, so a lookup reads every
session.

## Identity

The sender is `context.sessionID` of the tool call. The plugin writes it into the message; the model does not choose
it. So a session cannot claim to be another one. All sessions of one server run under the same user, so the plugin
does not sign messages: there is no other party to protect against.

## Delivery

- Mail uses `session.synthetic` with a short description. The transcript shows the sender instead of the envelope.
  The model gets the full text. A client event alone cannot deliver context or start an idle agent.
- `delivery: "steer"` puts mail before the next model call. Only `wake` (default) starts an idle session.
  The opening task of `mail.start` remains a prompt so the new session has a visible task and a title.
- The text is wrapped in `<session-mail from="..." session="..." id="...">`. The wrapper tells the recipient that the
  text comes from another agent, not from the user, and gives the reply address.
- The inbox records both ends before delivery. Only the recipient can reply. Route replies to the original session ID
  because another session can claim the same name later. A question accepts one answer. A deadline expires the
  question without keeping a tool or a timer alive.
- Server acceptance is not proof that the model read a message. Show the difference between an attempted delivery,
  acceptance and an answer. Never retry an uncertain delivery automatically.
- Broadcast takes a snapshot of running sessions or an explicit address list. Deduplicate by ID and exclude the sender.
  Each delivery counts toward the limit. Report failures per recipient so retries need not duplicate other deliveries.
- The terminal reads mail through RPC. Only the server opens the database, including when the client is remote.

## Start

Agents start subagents by habit, even for work that belongs to another project or that lasts. A subagent is bound to
its parent: it shows only inside the parent, and its result goes back to the parent. A project such as `ardoise` then
has no session of its own, and the user cannot follow its work in the list of sessions.

`mail_start` makes a top-level session, as the user does in a client:

- `directory` is the project folder. It must exist. `~` is expanded. OpenCode makes the project record of a new folder
  when the first session opens there.
- `name` claims a mail name for the new session, so that other sessions can reach it at once.
- `text` is the first message. It goes through the same path as `mail_send`: the envelope names the caller, so the
  new session can answer. Without `text`, the session waits, idle.
- The model is the model of the caller unless `model` says another one (`providerID/modelID`). The default model of
  the server can be one that has no credit; the caller's model works, because the caller runs on it.
- The agent is the default agent of the server unless `agent` says another one. The caller can be a subagent with a
  narrow agent, so its agent is not copied.

The tool description and the namespace description say when a dedicated session is better than a subagent. That text
is the only nudge: an instruction injected in every request costs tokens in every session for a rare decision.

Refused: a separate plugin for sessions. Starting a session and sending it a message are one action for the caller,
and the name registry is already here.

## Projects

`project_update` changes the name, the color and the image of a project, as the user does in a client. The plugin
context has no project API, so the tool calls `opencode api`:

1. `GET /api/location?location[directory]=<dir>` gives the project ID of a folder.
2. `PATCH /api/project/<id>` sets `name` and `icon`. The server merges the fields of `icon`: a field that is
   absent stays, and an empty string removes it. So the patch holds only the changed fields, and `url` (the image
   that OpenCode found in the folder) is never touched.

The image is a file (PNG, SVG, JPEG or WebP), sent as a `data:` URI in `icon.override`, the image that the user
chose. An empty `icon` sends `override: ""` and removes it.

`mail_start` is pinned in the Code Mode catalog. Without the pin, the catalog showed 3 of the 5 mail tools, and start
was not one of them: an agent did not see it without a search, which is the habit this tool must change. `opencode api` takes the body only as an argument, and Linux limits one argument to 128 KiB, so the file
must be 90 KiB or less. A 256 × 256 PNG is far below that.

## Limits

Two agents that answer each other can loop without end. The plugin counts the messages of each sender in a sliding
window (default 30 per 10 minutes, option `maxPerWindow`) and refuses more. Count reservations in the same transaction
as each new message so that different locations share the limit. Release a reservation if OpenCode rejects it.

If a new session exists but its first message fails, report its ID. Deleting the session can destroy work
that another client started after creation.

A session cannot send to itself.

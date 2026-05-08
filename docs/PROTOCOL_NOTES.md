# Protocol notes

A working file of MCP quirks I hit while building this. None of these are
spec deviations on the client's part — just spots where being literal
about the spec would break against real servers.

## Versions

The handshake tries `2025-03-26` first; on `-32602 Invalid params` we
retry with `2024-11-05` once. Whatever the server returns is treated as
authoritative and shown in the sidebar.

After a successful initialize the spec requires the client to send
`notifications/initialized`. Some Python reference servers don't strictly
need it; Node and Go ones often do. We always send it.

## stdio

- One message per line, terminated by `\n`. The client reads greedily so
  buffered/chunky writes work.
- stderr is a separate stream. Mixing `console.log` debug output into
  stdout corrupts every following message. We capture stderr to its own
  pane so this failure mode is obvious.
- On transport exit we reject any pending RPCs with a clear error rather
  than letting the UI hang.

## HTTP/SSE

The 2025 spec introduced "streamable HTTP", but classic SSE-mode servers
are still in production. The pragmatic intersection: open SSE on connect;
if the server emits an `event: endpoint` frame, POST to that URL,
otherwise POST to the same URL. Read replies off the SSE stream.

This works against the official TS SDK, the Python `mcp` package's HTTP
mode, and a few internal servers I tested.

## Capabilities

`initialize` returns a `capabilities` object. A server that doesn't
advertise `tools` will reject `tools/list` with `-32601`. The client
short-circuits to an empty array when the capability is missing. Same for
resources and prompts. A server that forgets to advertise capabilities
appears empty — annoying, but better than a wall of error toasts.

## JSON-RPC liberality

Things real servers ship that the spec doesn't quite allow:

- Numeric IDs returned as strings.
- `id: null` on notifications.
- `content` as a single object instead of an array.

We match by id without type-checking, and the JSON tree handles either
shape. Be liberal in what you accept.

## inputSchema in practice

Spec says JSON Schema. The de-facto shape is a restricted subset:

- `type: "object"` at the top level
- `properties` and `required`
- per-property `type`, `enum`, `description`, `default`,
  `minimum/maximum/minLength/maxLength`

The schema-driven form targets that subset. Anything else falls through
to a raw JSON editor for that field.

## Server → client requests

A server can issue `sampling/createMessage` (or `elicitation/create`) as
a request expecting a reply. As a debugger we don't have an LLM wired in,
so we respond with `method-not-supported` and surface a notification so
you know it happened. A future version could forward to a configured
client.

## Misc

- Some servers send `notifications/cancelled` after the corresponding
  result. We log it in history and otherwise ignore.
- One Python server replies to `ping` with `null`. We accept either that
  or `{}`.
- A Rust server emits an SSE heartbeat as `:` comment lines. The
  transport already discards those.

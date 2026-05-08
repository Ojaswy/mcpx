# Design notes

A few choices in this repo are unusual. Here's why.

## No dependencies

There's no `node_modules`, no `package-lock.json`, no transpile step. The
whole project loads through Node's ESM loader.

The trade-off is that mcpx isn't a static binary you can `brew install`.
The win is that there's nothing to fight: no supply chain, no slow first
run, no postinstall scripts. The codebase is small enough to read in an
afternoon.

If you want a single-binary distribution later, Goreleaser + a Go rewrite
is the obvious path. Until then the npm install (`npm install -g .`) gets
close enough.

## Hand-rolled TUI

We considered Ink, blessed, neo-blessed, terminal-kit. They all impose a
focus model and add startup cost we don't need. A double-buffered ANSI
screen is a couple hundred lines: paint into a 2D buffer, diff against the
previous frame on flush, emit only the deltas. That's how lazygit and k9s
feel smooth.

`src/tui/tty.mjs` is the entire engine. Read it once and the rest of the
TUI is straightforward.

## Architecture

```
src/main.mjs                 argv parsing, subcommand dispatch
src/tui/app.mjs              main loop, store, key dispatch, render
src/tui/tty.mjs              Screen + Input
src/mcp/{client,transport-stdio,transport-http}.mjs   protocol layer
src/recorder/{format,recorder,replay,diff}.mjs        .mcpx + replay/diff
```

State lives in a single object owned by `app.mjs`. Every keypress and
async event mutates the store and schedules a render. No virtual DOM, no
signals, no observer pattern — the diff buffer is the invalidation.

## The .mcpx format

The recording format is the most opinionated part. It's optimised for
*being read in a code review*. JSON makes long string fields painful to
scan; YAML drifts on indent; a custom one-value-per-line layout reads well
in a PR diff and parses with about 60 lines of code.

A recording stores both the response body and a sha256 of it. Replay
checks the hash, so the format is tamper-evident: editing the response
field by hand without updating the hash will be caught.

## Out of scope

- **Web UI mode.** The official inspector covers that surface.
- **Server scaffolding.** Belongs in a separate tool.
- **AI-assisted argument filling.** Interesting; would obscure the thing
  mcpx is meant to teach (the actual protocol shape).
- **A SaaS layer.** Recordings stay on your disk.

## Likely next steps

- Sampling support (forward server-initiated `sampling/createMessage` to a
  configured Claude/OpenAI client).
- Auth helpers for HTTP transports — bearer, OAuth device flow.
- Watch mode — auto-replay a recording on every server-binary change.
- Sandboxed spawn (`bubblewrap` on Linux, `sandbox-exec` on macOS).

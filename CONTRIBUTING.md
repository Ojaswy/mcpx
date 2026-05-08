# Contributing

Thanks for the patch.

## Setup

```bash
git clone https://github.com/your-username/mcpx.git
cd mcpx
node test/run.mjs
```

Node 18+. No deps to install.

## House rules

- Plain ESM `.mjs`. No TypeScript, no bundler.
- No new runtime dependencies. Test-only utilities are negotiable.
- Match existing comment style: short prelude per file, terse inline
  comments where intent isn't obvious.

## Tests

`test/` is a flat folder of `test-*.mjs` files. Each spawns its own
example server and prints `ok`/`FAIL` lines. `test/run.mjs` aggregates.

Add a test when you add a module — small amount of integration coverage
beats a wall of unit mocks here.

## PR checklist

- `node test/run.mjs` passes locally.
- Touched the `.mcpx` format? Update `docs/DESIGN.md` and the examples.
- Touched protocol behaviour? Update `docs/PROTOCOL_NOTES.md`.

## Code of conduct

Be kind. Contributor Covenant 2.1.

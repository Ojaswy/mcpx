// End-to-end test of the headless CLI subcommands: record a session via the
// internal API, then exercise `mcpx replay` and `mcpx diff` and check exit
// codes and output behavior. Also a quick render of one TUI frame to a buffer
// to make sure the layout doesn't throw.

import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { McpClient } from '../src/mcp/client.mjs';
import { StdioTransport } from '../src/mcp/transport-stdio.mjs';
import { Recorder } from '../src/recorder/recorder.mjs';

let failed = 0;
const ok  = (lbl, cond) => { console.log((cond ? '\x1b[32m ok  \x1b[0m' : '\x1b[31m FAIL\x1b[0m') + ' ' + lbl); if (!cond) failed++; };

mkdirSync('/tmp/mcpx-test', { recursive: true });

// Build a recording programmatically
const t = new StdioTransport({ command: 'node', args: ['examples/math-server.mjs'] }).start();
const c = new McpClient({ name: 'math', transport: t });
const init = await c.initialize();
const rec = new Recorder({
  name: 'cli-test',
  server: { transport: 'stdio', command: 'node', args: ['examples/math-server.mjs'], serverInfo: init.serverInfo },
  mcpVersion: c.protocolVersion,
});
{
  const t0 = Date.now();
  const r = await c.callTool('add', { a: 7, b: 8 });
  rec.recordToolCall({ tool: 'add', args: { a: 7, b: 8 }, response: r, latencyMs: Date.now() - t0 });
}
{
  const t0 = Date.now();
  const r = await c.callTool('multiply', { a: 6, b: 7 });
  rec.recordToolCall({ tool: 'multiply', args: { a: 6, b: 7 }, response: r, latencyMs: Date.now() - t0 });
}
rec.save('/tmp/mcpx-test/a.mcpx');
await c.close();

// Build a "drifted" recording where multiply expects a different answer
const t2 = new StdioTransport({ command: 'node', args: ['examples/math-server.mjs'] }).start();
const c2 = new McpClient({ name: 'math', transport: t2 });
const init2 = await c2.initialize();
const rec2 = new Recorder({
  name: 'cli-test',
  server: { transport: 'stdio', command: 'node', args: ['examples/math-server.mjs'], serverInfo: init2.serverInfo },
});
const fakeResp = { content: [{ type: 'text', text: '999' }] };
const realResp = await c2.callTool('add', { a: 7, b: 8 });
rec2.recordToolCall({ tool: 'add', args: { a: 7, b: 8 }, response: realResp, latencyMs: 1 });
rec2.recordToolCall({ tool: 'multiply', args: { a: 6, b: 7 }, response: fakeResp, latencyMs: 1 });
rec2.save('/tmp/mcpx-test/b.mcpx');
await c2.close();

// `mcpx replay` against the matching recording → exits 0
{
  const r = spawnSync('node', ['src/main.mjs', 'replay', '/tmp/mcpx-test/a.mcpx'], { encoding: 'utf8' });
  ok('replay matching exits 0', r.status === 0);
  ok('replay reports passed',   /2\/2 passed/.test(r.stdout));
}

// `mcpx replay` against drifted recording → exits 1
{
  const r = spawnSync('node', ['src/main.mjs', 'replay', '/tmp/mcpx-test/b.mcpx'], { encoding: 'utf8' });
  ok('replay drift exits non-zero', r.status === 1);
  ok('replay shows ✗ on multiply', /multiply/.test(r.stdout) && /✗|FAIL|×/.test(r.stdout));
}

// `mcpx diff` shows differences
{
  const r = spawnSync('node', ['src/main.mjs', 'diff', '/tmp/mcpx-test/a.mcpx', '/tmp/mcpx-test/b.mcpx'], { encoding: 'utf8' });
  ok('diff exits 0', r.status === 0);
  ok('diff highlights multiply',     /multiply/.test(r.stdout));
  ok('diff shows added/removed line', /\+|-/.test(r.stdout));
}

// Quick render-pass smoke: ensure a simulated TUI frame doesn't throw.
const { Screen } = await import('../src/tui/tty.mjs');
process.stdout.columns = 120; process.stdout.rows = 30;
const screen = new Screen();
ok('screen alloc works', screen.cols > 0 && screen.rows > 0);
screen.clear();
screen.drawBox(0, 0, 30, 10);
screen.putText(1, 2, 'hello mcpx');
ok('putText doesn\'t throw', true);

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\nall good');

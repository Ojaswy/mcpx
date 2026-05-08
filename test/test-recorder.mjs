// Round-trip test for the .mcpx format and replay engine.
import { McpClient } from '../src/mcp/client.mjs';
import { StdioTransport } from '../src/mcp/transport-stdio.mjs';
import { Recorder } from '../src/recorder/recorder.mjs';
import { parse, serialize } from '../src/recorder/format.mjs';
import { replay } from '../src/recorder/replay.mjs';
import { structuralDiff, lineDiff } from '../src/recorder/diff.mjs';

let failed = 0;
const eq = (label, a, b) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  console.log((ok ? '\x1b[32m ok  \x1b[0m' : '\x1b[31m FAIL\x1b[0m') + ' ' + label);
  if (!ok) { console.log('   exp:', JSON.stringify(b)); console.log('   got:', JSON.stringify(a)); failed++; }
};

const t = new StdioTransport({ command: 'node', args: ['examples/math-server.mjs'] }).start();
const c = new McpClient({ name: 'math', transport: t });
const init = await c.initialize();

const rec = new Recorder({
  name: 'demo',
  server: { transport: 'stdio', command: 'node', args: ['examples/math-server.mjs'], serverInfo: init.serverInfo },
  mcpVersion: c.protocolVersion,
});

const ts1 = Date.now();
const r1 = await c.callTool('add', { a: 2, b: 3 });
rec.recordToolCall({ tool: 'add', args: { a: 2, b: 3 }, response: r1, latencyMs: Date.now() - ts1 });

const ts2 = Date.now();
const r2 = await c.callTool('multiply', { a: 4, b: 5 });
rec.recordToolCall({ tool: 'multiply', args: { a: 4, b: 5 }, response: r2, latencyMs: Date.now() - ts2 });

const ts3 = Date.now();
const r3 = await c.callTool('add', { a: 1, b: 2 });
rec.recordToolCall({ tool: 'add', args: { a: 1, b: 2, api_key: 'secret-shh' }, response: r3, latencyMs: Date.now() - ts3 });
eq('recorder redacted api_key', rec.interactions[2].args.api_key, '<REDACTED>');

const text = serialize(rec.toRecording());
const back = parse(text);
eq('roundtrip server.command', back.server.command, 'node');
eq('roundtrip interaction count', back.interactions.length, 3);
eq('roundtrip add args', back.interactions[0].args, { a: 2, b: 3 });
eq('roundtrip add response', back.interactions[0].response, r1);

const report = await replay(back, c);
eq('replay total', report.total, 3);
eq('replay passed', report.passed, 3);
eq('replay failed', report.failed, 0);

const sd = structuralDiff({ a: 1, b: 2 }, { a: 1, b: 3, c: 4 });
eq('structural diff finds change', sd.some(d => d.path === '$.b' && d.kind === 'changed'), true);
eq('structural diff finds add', sd.some(d => d.path === '$.c' && d.kind === 'added'), true);

const ops = lineDiff('a\nb\nc\n', 'a\nx\nc\n').map(o => o[0]);
eq('line diff has add+del', ops.includes('del') && ops.includes('add'), true);

await c.close();
if (failed) { console.error(`\n${failed} test(s) failed`); process.exit(1); }
console.log('\nall good');

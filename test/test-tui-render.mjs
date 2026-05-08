// Drives the TUI render pipeline against a simulated terminal and a real
// connected MCP server. We don't actually attach to a TTY — we monkey-patch
// stdout.write so we can assert on what would have been emitted.

import { McpClient } from '../src/mcp/client.mjs';
import { StdioTransport } from '../src/mcp/transport-stdio.mjs';

let written = '';
const origWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  written += typeof chunk === 'string' ? chunk : chunk.toString();
  return true;
};
process.stdout.columns = 140;
process.stdout.rows = 36;

let failed = 0;
const ok  = (lbl, cond) => {
  // restore for logging
  origWrite((cond ? '\x1b[32m ok  \x1b[0m' : '\x1b[31m FAIL\x1b[0m') + ' ' + lbl + '\n');
  if (!cond) failed++;
};

// Import after the patch so any Screen instances see the patched stdout.
const { Screen } = await import('../src/tui/tty.mjs');
const { flattenJson } = await import('../src/tui/jsontree.mjs');
const { Form } = await import('../src/tui/form.mjs');

// 1) Screen frame round-trip
{
  const sc = new Screen();
  sc.clear();
  sc.drawBox(0, 0, sc.cols, sc.rows);
  sc.putText(1, 2, '\x1b[32mhello\x1b[0m mcpx');
  written = '';
  sc.flush();
  ok('first flush emits content', written.length > 0);
  written = '';
  sc.flush();
  ok('second flush is a no-op', written.length === 0);
  // mutate
  sc.putText(2, 2, 'updated');
  written = '';
  sc.flush();
  ok('third flush emits only the new line', written.length > 0 && written.length < 200);
}

// 2) Json tree flattens responses with nested objects + arrays
{
  const v = {
    server: { name: 'math', version: '0.1.0' },
    tools: [{ name: 'add', desc: 'sum' }, { name: 'mul' }],
    flags: { verbose: true, retries: 3 },
    notes: 'a long string that should still render fine without issue, with several words',
  };
  const rows = flattenJson(v);
  ok('flatten produces multiple rows', rows.length > 5);
  ok('rows include server keys',     rows.some(r => r.text.includes('"name"')));
}

// 3) Form derived from a complex schema
{
  const f = new Form({
    type: 'object',
    required: ['msg'],
    properties: {
      msg:    { type: 'string' },
      count:  { type: 'integer', default: 1, minimum: 1, maximum: 10 },
      mood:   { type: 'string', enum: ['happy', 'sad'], default: 'happy' },
      upper:  { type: 'boolean', default: false },
      tags:   { type: 'array', items: { type: 'string' } },
      nested: { type: 'object' },
    },
  });
  ok('form has 6 fields', f.fields.length === 6);
  ok('msg is required', f.fields.find(x => x.name === 'msg').required === true);
  // Without msg, validation must fail
  ok('form invalid without msg', f.validate() === false && !!f.errors.msg);
  // Fill it in
  f.values.msg = 'hi';
  f.values.count = 5;
  ok('form valid after filling msg', f.validate() === true);
  const args = f.toArguments();
  ok('args coerces integer', args.count === 5);
  ok('args includes string',  args.msg === 'hi');
  // Bad integer
  f.values.count = 'abc';
  ok('integer validation fails', f.validate() === false && !!f.errors.count);
}

// 4) Connect to a real server, ensure the app store can render with it
{
  const transport = new StdioTransport({ command: 'node', args: ['examples/math-server.mjs'] }).start();
  const client = new McpClient({ name: 'math', transport });
  await client.initialize();
  const tools = await client.listTools();
  ok('listed tools',     tools.tools.length >= 4);
  const r = await client.callTool('add', { a: 10, b: 32 });
  ok('add(10,32) = 42',  r.content[0].text === '42');
  // history captures
  ok('client has history', client.history.length > 0);
  const lat = client.history.find(h => h.method === 'tools/call');
  ok('history latency typed', typeof lat.latencyMs === 'number');
  await client.close();
}

if (failed) { origWrite(`\n${failed} failed\n`); process.exit(1); }
origWrite('\nall good\n');

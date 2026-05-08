// Headless integration test of the MCP client against examples/math-server.mjs.
// Run: node test/test-client.mjs

import { McpClient } from '../src/mcp/client.mjs';
import { StdioTransport } from '../src/mcp/transport-stdio.mjs';

const transport = new StdioTransport({
  command: 'node',
  args: ['examples/math-server.mjs'],
}).start();

const client = new McpClient({ name: 'math', transport });

let failed = 0;
function eq(label, a, b) {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  console.log((ok ? '\x1b[32m ok  \x1b[0m' : '\x1b[31m FAIL\x1b[0m') + ' ' + label);
  if (!ok) {
    console.log('   expected:', JSON.stringify(b));
    console.log('   got:     ', JSON.stringify(a));
    failed++;
  }
}

try {
  const init = await client.initialize();
  eq('initialize.serverInfo.name', init.serverInfo.name, 'math-server');
  eq('client.serverCapabilities.tools is set', !!client.serverCapabilities.tools, true);

  const tools = await client.listTools();
  eq('tools/list count >= 4', tools.tools.length >= 4, true);
  eq('tools include "add"', tools.tools.some(t => t.name === 'add'), true);

  const sum = await client.callTool('add', { a: 2, b: 3 });
  eq('add(2,3) -> 5', sum.content[0].text, '5');

  const fb = await client.callTool('fizzbuzz', { n: 15 });
  eq('fizzbuzz(15) ends with FizzBuzz', fb.content[0].text.split('\n').pop(), 'FizzBuzz');

  // Errors
  let caught = null;
  try { await client.callTool('fail', {}); } catch (e) { caught = e; }
  eq('fail tool throws', !!caught, true);
  eq('fail error code', caught && caught.code, -32000);

  const res = await client.listResources();
  eq('resources/list count', res.resources.length, 1);

  const constants = await client.readResource('math://constants');
  const constText = constants.contents[0].text;
  eq('math constants contains PI', constText.includes('"PI"'), true);

  const prompts = await client.listPrompts();
  eq('prompts/list count', prompts.prompts.length, 1);

  const p = await client.getPrompt('review-arithmetic', { expression: '1+1' });
  eq('prompt has 1 message', p.messages.length, 1);

  // History captured
  eq('history non-empty', client.history.length > 0, true);
  const lat = client.history.find(r => r.method === 'tools/call');
  eq('round records latency', typeof lat.latencyMs === 'number', true);

} finally {
  await client.close();
}

if (failed) {
  console.error(`\n${failed} test(s) failed`);
  process.exit(1);
}
console.log('\nall good');

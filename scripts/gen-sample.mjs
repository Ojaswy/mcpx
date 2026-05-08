import { McpClient } from '../src/mcp/client.mjs';
import { StdioTransport } from '../src/mcp/transport-stdio.mjs';
import { Recorder } from '../src/recorder/recorder.mjs';

const t = new StdioTransport({ command: 'node', args: ['examples/math-server.mjs'] }).start();
const c = new McpClient({ name: 'math', transport: t });
const init = await c.initialize();
const rec = new Recorder({
  name: 'math-quickstart',
  server: { transport: 'stdio', command: 'node', args: ['examples/math-server.mjs'], serverInfo: init.serverInfo },
  mcpVersion: c.protocolVersion,
});
let s = Date.now(); const r1 = await c.callTool('add', { a: 2, b: 3 });
rec.recordToolCall({ tool: 'add', args: { a: 2, b: 3 }, response: r1, latencyMs: Date.now() - s });
s = Date.now(); const r2 = await c.callTool('multiply', { a: 6, b: 7 });
rec.recordToolCall({ tool: 'multiply', args: { a: 6, b: 7 }, response: r2, latencyMs: Date.now() - s });
s = Date.now(); const r3 = await c.callTool('fizzbuzz', { n: 15 });
rec.recordToolCall({ tool: 'fizzbuzz', args: { n: 15 }, response: r3, latencyMs: Date.now() - s });
rec.save('recordings/math-quickstart.mcpx');
await c.close();
console.log('wrote recordings/math-quickstart.mcpx');

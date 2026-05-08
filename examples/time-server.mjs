#!/usr/bin/env node
// Time MCP server. Returns the current time, optionally in a specific tz.

import readline from 'node:readline';
const PROTOCOL = '2025-03-26';

const tools = [
  {
    name: 'now',
    description: 'Return the current time in ISO-8601, optionally in a timezone.',
    inputSchema: {
      type: 'object',
      properties: {
        tz: { type: 'string', description: 'IANA timezone name (e.g. America/Los_Angeles). Defaults to UTC.' },
      },
    },
  },
  {
    name: 'sleep_then_time',
    description: 'Sleep N ms, then return the time. Useful for testing the latency badge.',
    inputSchema: {
      type: 'object',
      required: ['ms'],
      properties: { ms: { type: 'integer', minimum: 0, maximum: 4000 } },
    },
  },
];

const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const ok  = (id, r) => ({ jsonrpc: '2.0', id, result: r });
const errReply = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

function isoIn(tz) {
  if (!tz) return new Date().toISOString();
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
    const parts = Object.fromEntries(fmt.formatToParts(new Date()).map(p => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second} (${tz})`;
  } catch (e) {
    throw { code: -32602, message: `invalid timezone '${tz}'` };
  }
}

async function dispatch(method, params) {
  if (method === 'initialize')   return { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'time-server', version: '0.1.0' } };
  if (method === 'tools/list')   return { tools };
  if (method === 'tools/call') {
    const { name, arguments: a = {} } = params;
    if (name === 'now') return { content: [{ type: 'text', text: isoIn(a.tz) }] };
    if (name === 'sleep_then_time') {
      await new Promise(r => setTimeout(r, Math.max(0, Math.min(4000, Number(a.ms) || 0))));
      return { content: [{ type: 'text', text: isoIn() }] };
    }
    throw { code: -32601, message: `unknown tool: ${name}` };
  }
  if (method === 'ping') return {};
  throw { code: -32601, message: `method not found: ${method}` };
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method && m.id === undefined) return;
  try { send(ok(m.id, await dispatch(m.method, m.params || {}))); }
  catch (e) {
    if (e && typeof e.code === 'number') send(errReply(m.id, e.code, e.message));
    else send(errReply(m.id, -32603, String(e && e.message || e)));
  }
});

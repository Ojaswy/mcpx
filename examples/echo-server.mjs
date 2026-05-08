#!/usr/bin/env node
// Echo MCP server. Useful for exercising form rendering — schemas cover
// strings, numbers, booleans, enums, arrays, and a nested object.

import readline from 'node:readline';
const PROTOCOL = '2025-03-26';

const tools = [
  {
    name: 'echo',
    description: 'Echo back whatever you send. The schema covers many JSON Schema features so you can test form rendering.',
    inputSchema: {
      type: 'object',
      required: ['message'],
      properties: {
        message: { type: 'string', description: 'text to echo back', minLength: 1 },
        repeat:  { type: 'integer', description: 'how many times to repeat', minimum: 1, maximum: 10, default: 1 },
        upper:   { type: 'boolean', description: 'uppercase the result', default: false },
        mood:    { type: 'string', enum: ['neutral', 'cheerful', 'grumpy'], default: 'neutral' },
        tags:    { type: 'array', items: { type: 'string' }, description: 'optional list of tags to attach' },
        author:  {
          type: 'object',
          description: 'optional metadata about who is talking',
          properties: {
            name:  { type: 'string' },
            score: { type: 'number' },
          },
        },
      },
    },
  },
  {
    name: 'sleep',
    description: 'Block for N milliseconds. Use to test latency display.',
    inputSchema: {
      type: 'object',
      required: ['ms'],
      properties: { ms: { type: 'integer', minimum: 0, maximum: 5000 } },
    },
  },
];

function send(m) { process.stdout.write(JSON.stringify(m) + '\n'); }
const ok  = (id, r) => ({ jsonrpc: '2.0', id, result: r });
const err = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function dispatch(method, params) {
  if (method === 'initialize') {
    return {
      protocolVersion: PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: { name: 'echo-server', version: '0.1.0' },
    };
  }
  if (method === 'tools/list') return { tools };
  if (method === 'tools/call') {
    const { name, arguments: a = {} } = params;
    if (name === 'echo') {
      let m = String(a.message ?? '');
      if (a.upper) m = m.toUpperCase();
      const moodSuffix = { cheerful: ' :)', grumpy: ' :(', neutral: '' }[a.mood || 'neutral'];
      m = (m + moodSuffix).repeat(Math.max(1, Number(a.repeat) || 1));
      return { content: [{ type: 'text', text: m }] };
    }
    if (name === 'sleep') {
      await new Promise(r => setTimeout(r, Math.max(0, Math.min(5000, Number(a.ms) || 0))));
      return { content: [{ type: 'text', text: `slept ${a.ms}ms` }] };
    }
    throw { code: -32601, message: `unknown tool: ${name}` };
  }
  if (method === 'ping') return {};
  throw { code: -32601, message: `method not found: ${method}` };
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method && msg.id === undefined) return;
  try { send(ok(msg.id, await dispatch(msg.method, msg.params || {}))); }
  catch (e) {
    if (e && typeof e.code === 'number') send(err(msg.id, e.code, e.message));
    else send(err(msg.id, -32603, String(e && e.message || e)));
  }
});

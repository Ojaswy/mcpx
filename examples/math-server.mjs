#!/usr/bin/env node
// Tiny demo MCP server. Exposes a few math tools, one resource, one prompt.
// Useful for trying mcpx without having a server of your own.

import readline from 'node:readline';

const PROTOCOL = '2025-03-26';

const tools = [
  {
    name: 'add',
    description: 'Add two numbers and return the sum.',
    inputSchema: {
      type: 'object',
      required: ['a', 'b'],
      properties: {
        a: { type: 'number', description: 'first addend' },
        b: { type: 'number', description: 'second addend' },
      },
    },
  },
  {
    name: 'multiply',
    description: 'Multiply two numbers.',
    inputSchema: {
      type: 'object',
      required: ['a', 'b'],
      properties: {
        a: { type: 'number' },
        b: { type: 'number' },
      },
    },
  },
  {
    name: 'fizzbuzz',
    description: 'Run FizzBuzz from 1..n. Demonstrates a list-of-strings response.',
    inputSchema: {
      type: 'object',
      required: ['n'],
      properties: {
        n: { type: 'integer', minimum: 1, maximum: 200, default: 15 },
      },
    },
  },
  {
    name: 'roll',
    description: 'Roll dice. Notation like "2d6+3".',
    inputSchema: {
      type: 'object',
      required: ['notation'],
      properties: {
        notation: { type: 'string', description: 'standard dice notation', examples: ['1d20', '3d6+2'] },
      },
    },
  },
  {
    name: 'fail',
    description: 'Always returns an error. Useful for testing error rendering in mcpx.',
    inputSchema: { type: 'object', properties: {} },
  },
];

const resources = [
  {
    uri: 'math://constants',
    name: 'Common math constants',
    description: 'PI, E, PHI, etc.',
    mimeType: 'application/json',
  },
];

const prompts = [
  {
    name: 'review-arithmetic',
    description: 'Ask the LLM to double-check a calculation.',
    arguments: [
      { name: 'expression', description: 'a math expression to review', required: true },
    ],
  },
];

function ok(id, result) { return { jsonrpc: '2.0', id, result }; }
function err(id, code, message) { return { jsonrpc: '2.0', id, error: { code, message } }; }
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

const handlers = {
  initialize: (params) => ({
    protocolVersion: PROTOCOL,
    capabilities: { tools: {}, resources: {}, prompts: {} },
    serverInfo: { name: 'math-server', version: '0.1.0' },
  }),
  'tools/list': () => ({ tools }),
  'tools/call': ({ name, arguments: args }) => {
    if (name === 'add')      return { content: [{ type: 'text', text: String(Number(args.a) + Number(args.b)) }] };
    if (name === 'multiply') return { content: [{ type: 'text', text: String(Number(args.a) * Number(args.b)) }] };
    if (name === 'fizzbuzz') {
      const n = Math.max(1, Math.min(200, Number(args.n) || 15));
      const out = [];
      for (let i = 1; i <= n; i++) {
        if (i % 15 === 0) out.push('FizzBuzz');
        else if (i % 3 === 0) out.push('Fizz');
        else if (i % 5 === 0) out.push('Buzz');
        else out.push(String(i));
      }
      return { content: [{ type: 'text', text: out.join('\n') }] };
    }
    if (name === 'roll') {
      const m = String(args.notation || '').match(/^(\d+)d(\d+)([+-]\d+)?$/);
      if (!m) throw { code: -32602, message: 'invalid dice notation' };
      const count = Number(m[1]), sides = Number(m[2]), mod = Number(m[3] || 0);
      const rolls = [];
      for (let i = 0; i < count; i++) rolls.push(1 + Math.floor(Math.random() * sides));
      const total = rolls.reduce((a, b) => a + b, 0) + mod;
      return {
        content: [{ type: 'text', text: `rolls: [${rolls.join(', ')}] mod: ${mod} → total: ${total}` }],
      };
    }
    if (name === 'fail') {
      throw { code: -32000, message: 'as requested, this tool always fails' };
    }
    throw { code: -32601, message: `unknown tool '${name}'` };
  },
  'resources/list': () => ({ resources }),
  'resources/read': ({ uri }) => {
    if (uri === 'math://constants') {
      return {
        contents: [{
          uri,
          mimeType: 'application/json',
          text: JSON.stringify({ PI: Math.PI, E: Math.E, PHI: 1.618033988749895 }, null, 2),
        }],
      };
    }
    throw { code: -32602, message: `unknown resource '${uri}'` };
  },
  'prompts/list': () => ({ prompts }),
  'prompts/get': ({ name, arguments: args }) => {
    if (name === 'review-arithmetic') {
      return {
        messages: [
          { role: 'user', content: { type: 'text', text: `Please double-check this calculation:\n\n${args?.expression || '???'}` } },
        ],
      };
    }
    throw { code: -32601, message: `unknown prompt '${name}'` };
  },
  ping: () => ({}),
};

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method && msg.id === undefined) return; // notification
  const fn = handlers[msg.method];
  if (!fn) return send(err(msg.id, -32601, `method not found: ${msg.method}`));
  try {
    const r = fn(msg.params || {});
    send(ok(msg.id, r));
  } catch (e) {
    if (e && typeof e.code === 'number') send(err(msg.id, e.code, e.message));
    else send(err(msg.id, -32603, String(e && e.message || e)));
  }
});

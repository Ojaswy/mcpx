// mcpx CLI entry. See `mcpx --help` for the full subcommand list.

import { startTui } from './tui/app.mjs';
import { McpClient } from './mcp/client.mjs';
import { StdioTransport } from './mcp/transport-stdio.mjs';
import { HttpSseTransport } from './mcp/transport-http.mjs';
import { Recorder } from './recorder/recorder.mjs';
import { parse, serialize } from './recorder/format.mjs';
import { replay } from './recorder/replay.mjs';
import { lineDiff } from './recorder/diff.mjs';
import { readFileSync } from 'node:fs';
import { ansi } from './tui/tty.mjs';

// Auto-run when invoked directly via `node src/main.mjs`.
import { fileURLToPath } from 'node:url';
import { argv as _argv } from 'node:process';
const __isMain = (() => {
  try { return fileURLToPath(import.meta.url) === _argv[1]; } catch { return false; }
})();

export default async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help)    { printHelp(); return 0; }
  if (args.version) { console.log('mcpx 0.1.0'); return 0; }

  if (args.cmd === 'replay')  return runReplay(args);
  if (args.cmd === 'diff')    return runDiffCli(args);
  if (args.cmd === 'record')  return runHeadlessRecord(args);

  // Default: launch TUI (with optional connect)
  return startTui({ connect: args.connect });
}

// ---------- arg parsing ----------
function parseArgs(argv) {
  const out = {
    help: false, version: false,
    cmd: null, connect: null,
    output: null, positional: [],
  };
  let i = 0;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { out.help = true; i++; continue; }
    if (a === '--version' || a === '-V') { out.version = true; i++; continue; }
    if (!out.cmd && (a === 'connect' || a === 'replay' || a === 'diff' || a === 'record')) {
      out.cmd = a; i++; continue;
    }
    if (a === '--http' || a === '--url') { out.connect = { transport: 'http', url: argv[++i] }; i++; continue; }
    if (a === '-o' || a === '--output')  { out.output = argv[++i]; i++; continue; }
    if (a === '--name')                  { out.name = argv[++i]; i++; continue; }
    if (a.startsWith('--')) { i++; continue; }
    out.positional.push(a); i++;
  }
  if ((out.cmd === 'connect' || out.cmd === 'record') && !out.connect && out.positional.length) {
    // First positional is a stdio command line.
    const cmdline = out.positional[0];
    const parts = splitCmd(cmdline);
    out.connect = { transport: 'stdio', command: parts[0], args: parts.slice(1) };
  }
  if (!out.cmd && out.positional.length > 0) {
    // bare `mcpx "node server.js"` — treat as connect
    const parts = splitCmd(out.positional[0]);
    out.connect = { transport: 'stdio', command: parts[0], args: parts.slice(1) };
  }
  return out;
}

function splitCmd(s) {
  const out = [];
  let cur = '', q = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === q) { q = null; continue; }
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
    } else if (ch === ' ') {
      if (cur) { out.push(cur); cur = ''; }
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function makeTransport(connect) {
  if (connect.transport === 'http') return new HttpSseTransport({ url: connect.url });
  return new StdioTransport({ command: connect.command, args: connect.args || [] });
}

async function connectClient(connect, name = 'server') {
  const t = makeTransport(connect);
  if (t instanceof HttpSseTransport) await t.start(); else t.start();
  const c = new McpClient({ name, transport: t });
  await c.initialize({ clientName: 'mcpx', clientVersion: '0.1.0' });
  return c;
}

// ---------- subcommands ----------
async function runReplay(args) {
  const path = args.positional[0];
  if (!path) { console.error('usage: mcpx replay <file.mcpx>'); return 2; }
  const text = readFileSync(path, 'utf8');
  const rec = parse(text);
  console.log(`${ansi.fgRgb(120,200,220)}${ansi.bold}▸ replay${ansi.reset} ${path}`);
  console.log(`  server: ${rec.server.transport} ${rec.server.command || rec.server.url || ''} ${(rec.server.args || []).join(' ')}`);
  console.log(`  interactions: ${rec.interactions.length}`);
  console.log('');
  const c = await connectClient(rec.server, 'replay-target');
  const report = await replay(rec, c, {
    onProgress: (item) => {
      const tag = item.pass ? `${ansi.fgRgb(160,220,160)} ✓ ${ansi.reset}` : `${ansi.fgRgb(240,130,140)} ✗ ${ansi.reset}`;
      console.log(`${tag} #${item.id} ${item.label} ${ansi.fgRgb(140,148,168)}(${item.latencyMs}ms)${ansi.reset}`);
      if (!item.pass) {
        const e = JSON.stringify(item.expected);
        const a = JSON.stringify(item.actual);
        console.log(`     expected: ${e.slice(0, 120)}${e.length > 120 ? '…' : ''}`);
        console.log(`     actual:   ${a.slice(0, 120)}${a.length > 120 ? '…' : ''}`);
      }
    },
  });
  await c.close();
  console.log('');
  console.log(`${ansi.bold}${report.passed === report.total ? ansi.fgRgb(160,220,160) : ansi.fgRgb(240,130,140)}${report.passed}/${report.total} passed${ansi.reset}`);
  return report.failed === 0 ? 0 : 1;
}

async function runDiffCli(args) {
  const [pa, pb] = args.positional;
  if (!pa || !pb) { console.error('usage: mcpx diff <a.mcpx> <b.mcpx>'); return 2; }
  const a = parse(readFileSync(pa, 'utf8'));
  const b = parse(readFileSync(pb, 'utf8'));
  console.log(`${ansi.bold}▸ diff${ansi.reset} ${pa} ↔ ${pb}\n`);
  const len = Math.max(a.interactions.length, b.interactions.length);
  for (let i = 0; i < len; i++) {
    const ai = a.interactions[i], bi = b.interactions[i];
    const label = (ai && (ai.tool || ai.uri || ai.prompt)) || (bi && (bi.tool || bi.uri || bi.prompt)) || `#${i+1}`;
    const at = ai ? JSON.stringify(ai.response, null, 2) : '<missing>';
    const bt = bi ? JSON.stringify(bi.response, null, 2) : '<missing>';
    if (at === bt) {
      console.log(`${ansi.fgRgb(140,148,168)}  = #${i+1} ${label}${ansi.reset}`);
      continue;
    }
    console.log(`${ansi.bold}  ≠ #${i+1} ${label}${ansi.reset}`);
    for (const [op, line] of lineDiff(at, bt)) {
      if (op === 'eq')  console.log(`    ${ansi.fgRgb(140,148,168)} ${line}${ansi.reset}`);
      else if (op === 'del') console.log(`    ${ansi.fgRgb(240,130,140)}-${line}${ansi.reset}`);
      else console.log(`    ${ansi.fgRgb(160,220,160)}+${line}${ansi.reset}`);
    }
  }
  return 0;
}

async function runHeadlessRecord(args) {
  if (!args.connect) { console.error('usage: mcpx record "<command>" -o file.mcpx'); return 2; }
  const out = args.output || 'session.mcpx';
  const c = await connectClient(args.connect);
  const rec = new Recorder({
    name: 'headless',
    server: args.connect.transport === 'stdio'
      ? { transport: 'stdio', command: args.connect.command, args: args.connect.args, serverInfo: c.serverInfo }
      : { transport: 'http', url: args.connect.url, serverInfo: c.serverInfo },
    mcpVersion: c.protocolVersion,
  });
  const tools = await c.listTools();
  console.log(`server has ${tools.tools.length} tools`);
  rec.save(out);
  console.log(`saved ${out}`);
  await c.close();
  return 0;
}

if (__isMain) {
  main().then(code => { if (typeof code === 'number' && code !== 0) process.exit(code); });
}

function printHelp() {
  const t = (s, c) => `${c}${s}${ansi.reset}`;
  const dim = (s) => t(s, ansi.fgRgb(140,148,168));
  const acc = (s) => t(s, ansi.fgRgb(120,200,220));
  console.log(`${acc('mcpx')} ${dim('— a fast, terminal-native debugger for MCP servers')}\n`);
  console.log(`${t('USAGE', ansi.bold)}`);
  console.log(`  mcpx                            open the TUI`);
  console.log(`  mcpx connect ${dim('"<command>"')}        spawn an MCP server over stdio and open the TUI`);
  console.log(`  mcpx connect --http ${dim('<url>')}       connect to an MCP server over HTTP/SSE`);
  console.log(`  mcpx replay  ${dim('<file.mcpx>')}        replay a saved session, exits non-zero on diff`);
  console.log(`  mcpx diff    ${dim('<a.mcpx> <b.mcpx>')}  show line-level diff of two recordings`);
  console.log(`  mcpx record  ${dim('"<command>" -o f.mcpx')}  headless: write a recording stub`);
  console.log('');
  console.log(`${t('EXAMPLES', ansi.bold)}`);
  console.log(`  mcpx connect ${dim('"node examples/math-server.mjs"')}`);
  console.log(`  mcpx replay  ${dim('recordings/regression-v2.mcpx')}`);
  console.log(`  mcpx diff    ${dim('rec/before.mcpx rec/after.mcpx')}`);
  console.log('');
  console.log(`${t('TUI KEYS', ansi.bold)} (press ${acc('?')} in the TUI for the full list)`);
  console.log(`  ${acc('Tab')} switch tab    ${acc('↑/↓')} navigate    ${acc('Enter')} activate`);
  console.log(`  ${acc('i')}   invoke tool   ${acc('r')}  read resource ${acc('g')} get prompt`);
  console.log(`  ${acc('R')}   record on/off ${acc('S')}  save record  ${acc('P')} replay   ${acc('D')} diff`);
  console.log(`  ${acc('/')}   search        ${acc(':')}  command bar  ${acc('q')} quit`);
  console.log('');
  console.log(`${dim('mcpx is built for the Model Context Protocol — https://modelcontextprotocol.io')}`);
}

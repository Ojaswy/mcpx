// TUI main loop. Keypresses + async events mutate `store`, which then triggers
// a render pass into the shared Screen. Views are functions over store state.

import { Screen, Input, setupTerminal, teardownTerminal, installCleanup, ansi, truncate, pad, visibleWidth, box } from './tty.mjs';
import { theme } from './theme.mjs';
import { McpClient, RpcError } from '../mcp/client.mjs';
import { StdioTransport } from '../mcp/transport-stdio.mjs';
import { HttpSseTransport } from '../mcp/transport-http.mjs';
import { Recorder } from '../recorder/recorder.mjs';
import { parse as parseRecording, serialize as serializeRecording, sha256 } from '../recorder/format.mjs';
import { replay } from '../recorder/replay.mjs';
import { lineDiff, structuralDiff } from '../recorder/diff.mjs';
import { flattenJson, searchRows } from './jsontree.mjs';
import { Form } from './form.mjs';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';

// store shape:
//   servers[]: per-connection state (client, recorder, listings, selections)
//   tab:       'tools' | 'resources' | 'prompts' | 'history'
//   mode:      'normal' | 'form' | 'search' | 'command' | 'help' | 'connect' | 'replay' | 'diff'
function newStore() {
  return {
    servers: [],
    activeServer: -1,
    tab: 'tools',
    cursor: { tools: 0, resources: 0, prompts: 0, history: 0 },
    detailScroll: 0,
    detailCollapsed: new Set(),
    mode: 'normal',
    form: null,
    formTool: null,
    search: { query: '', matches: [], cursor: 0, target: 'detail' },
    command: { buffer: '', cursor: 0 },
    notif: null,
    overlay: null,
    connectInput: { buffer: '', cursor: 0 },
    serverIdSeq: 1,
    nowMs: Date.now(),
    forceRender: 0,
  };
}

const RECORDINGS_DIR = join(process.env.MCPX_DIR || join(homedir(), '.local', 'share', 'mcpx'), 'recordings');

// ---------- main entry ----------
export async function startTui({ connect } = {}) {
  const screen = new Screen();
  const input = new Input();
  const store = newStore();

  setupTerminal();
  screen.setTitle('mcpx');
  let dirty = true;
  const requestRender = () => { dirty = true; };

  installCleanup(async () => {
    for (const s of store.servers) {
      try { await s.client.close(); } catch {}
    }
    teardownTerminal();
  });

  process.stdout.on('resize', () => { screen.resize(); requestRender(); });

  input.on('key', (ev) => {
    handleKey(ev, store, requestRender, screen);
  });
  input.start();

  if (connect) {
    addServer(store, connect, requestRender).catch(err => {
      flash(store, 'err', err.message || String(err));
      requestRender();
    });
  } else {
    flash(store, 'info', 'press : to type a command, ? for help');
  }

  let lastClock = '';
  const renderLoop = setInterval(() => {
    const clock = new Date().toTimeString().slice(0, 8);
    if (clock !== lastClock) { lastClock = clock; dirty = true; }
    if (store.notif && store.notif.until && Date.now() > store.notif.until) {
      store.notif = null; dirty = true;
    }
    if (!dirty) return;
    dirty = false;
    render(screen, store);
  }, 50);

  await new Promise(() => {});
  clearInterval(renderLoop);
}

// ---------- server lifecycle ----------
async function addServer(store, connect, requestRender) {
  const id = store.serverIdSeq++;
  const name = connect.transport === 'http' ? hostOf(connect.url) : (connect.command || 'server') + ' ' + (connect.args || []).slice(0, 1).join(' ');
  const s = {
    id,
    name: name.trim() || `server-${id}`,
    status: 'connecting',
    error: null,
    transport: null,
    client: null,
    recorder: null,
    info: null,
    tools: [], resources: [], prompts: [], history: [], stderr: '',
    selectedTool: null, selectedResource: null, selectedPrompt: null,
    lastResponse: null, lastDuration: 0, lastError: null,
    connect,
  };
  store.servers.push(s);
  store.activeServer = store.servers.length - 1;
  requestRender();

  try {
    const t = connect.transport === 'http'
      ? new HttpSseTransport({ url: connect.url })
      : new StdioTransport({ command: connect.command, args: connect.args || [] });
    s.transport = t;
    if (t instanceof HttpSseTransport) await t.start(); else t.start();
    const c = new McpClient({ name: s.name, transport: t });
    s.client = c;
    c.on('stderr', (chunk) => {
      s.stderr += chunk;
      if (s.stderr.length > 8000) s.stderr = s.stderr.slice(-8000);
      requestRender();
    });
    c.on('exit', () => {
      s.status = 'closed';
      requestRender();
    });
    c.on('error', (e) => {
      s.lastError = String(e.message || e);
      requestRender();
    });
    c.on('round', (round) => {
      if (s.recorder && round.kind === 'rpc') {
        if (round.method === 'tools/call') {
          s.recorder.recordToolCall({
            tool: round.params?.name,
            args: round.params?.arguments,
            response: round.response?.result,
            error: round.error || null,
            latencyMs: round.latencyMs,
          });
        } else if (round.method === 'resources/read') {
          s.recorder.recordResource({ uri: round.params?.uri, response: round.response?.result, error: round.error || null, latencyMs: round.latencyMs });
        } else if (round.method === 'prompts/get') {
          s.recorder.recordPrompt({ prompt: round.params?.name, args: round.params?.arguments, response: round.response?.result, error: round.error || null, latencyMs: round.latencyMs });
        }
      }
      requestRender();
    });
    const init = await c.initialize();
    s.info = init;
    s.status = 'ready';
    const [tl, rl, pl] = await Promise.all([c.listTools(), c.listResources(), c.listPrompts()]);
    s.tools = tl.tools || [];
    s.resources = rl.resources || [];
    s.prompts = pl.prompts || [];
    s.selectedTool = s.tools[0]?.name || null;
    s.selectedResource = s.resources[0]?.uri || null;
    s.selectedPrompt = s.prompts[0]?.name || null;
    requestRender();
  } catch (err) {
    s.status = 'error';
    s.error = err.message || String(err);
    requestRender();
  }
}

function hostOf(url) { try { return new URL(url).host; } catch { return url; } }

function activeServer(store) { return store.servers[store.activeServer]; }

// ---------- key dispatch ----------
function handleKey(ev, store, requestRender, screen) {
  if (ev.name === 'esc') {
    store.mode = 'normal';
    store.overlay = null;
    requestRender();
    return;
  }

  if (store.mode === 'help')    return handleHelpKey(ev, store, requestRender);
  if (store.mode === 'command') return handleCommandKey(ev, store, requestRender);
  if (store.mode === 'connect') return handleConnectKey(ev, store, requestRender);
  if (store.mode === 'search')  return handleSearchKey(ev, store, requestRender);
  if (store.mode === 'form')    return handleFormKey(ev, store, requestRender);
  if (store.mode === 'replay')  return handleReplayPickKey(ev, store, requestRender);
  if (store.mode === 'diff')    return handleDiffPickKey(ev, store, requestRender);
  return handleNormalKey(ev, store, requestRender);
}

function handleNormalKey(ev, store, requestRender) {
  if (ev.ctrl && ev.name === 'c') process.kill(process.pid, 'SIGINT');
  if (ev.name === 'q')             process.kill(process.pid, 'SIGINT');
  if (ev.name === '?')             { store.mode = 'help'; requestRender(); return; }
  if (ev.name === ':')             { store.mode = 'command'; store.command = { buffer: '', cursor: 0 }; requestRender(); return; }
  if (ev.name === '/')             { store.mode = 'search'; store.search.query = ''; store.search.matches = []; store.search.cursor = 0; requestRender(); return; }
  if (ev.name === 'tab')           { cycleTab(store, +1); requestRender(); return; }
  if (ev.shift && ev.name === 'tab') { cycleTab(store, -1); requestRender(); return; }
  if (ev.name === '1')             { store.tab = 'tools'; requestRender(); return; }
  if (ev.name === '2')             { store.tab = 'resources'; requestRender(); return; }
  if (ev.name === '3')             { store.tab = 'prompts'; requestRender(); return; }
  if (ev.name === '4')             { store.tab = 'history'; requestRender(); return; }
  if (ev.name === 'up' || ev.name === 'k')   { moveCursor(store, -1); requestRender(); return; }
  if (ev.name === 'down' || ev.name === 'j') { moveCursor(store, +1); requestRender(); return; }
  if (ev.ctrl && ev.name === 'n')   { switchServer(store, +1); requestRender(); return; }
  if (ev.ctrl && ev.name === 'p')   { switchServer(store, -1); requestRender(); return; }
  if (ev.name === 'pgup')           { store.detailScroll = Math.max(0, store.detailScroll - 10); requestRender(); return; }
  if (ev.name === 'pgdn')           { store.detailScroll += 10; requestRender(); return; }
  if (ev.name === 'enter')          { activateSelection(store, requestRender); return; }
  if (ev.name === 'i' || ev.name === 'I') { openInvokeForm(store, requestRender); return; }
  if (ev.name === 'r')              { activateSelection(store, requestRender); return; }
  if (ev.name === 'g')              { activateSelection(store, requestRender); return; }
  if (ev.name === 'x' || ev.name === 'space' || ev.raw === ' ') { toggleCollapse(store, requestRender); return; }
  if (ev.name === 'R')              { toggleRecording(store, requestRender); return; }
  if (ev.name === 'S')              { saveRecording(store, requestRender); return; }
  if (ev.name === 'P')              { store.mode = 'replay'; loadRecordingChoices(store); requestRender(); return; }
  if (ev.name === 'D')              { store.mode = 'diff'; loadRecordingChoices(store); requestRender(); return; }
  if (ev.name === 'c')              { store.mode = 'connect'; store.connectInput = { buffer: '', cursor: 0 }; requestRender(); return; }
}

function cycleTab(store, dir) {
  const order = ['tools', 'resources', 'prompts', 'history'];
  const i = order.indexOf(store.tab);
  const ni = (i + dir + order.length) % order.length;
  store.tab = order[ni];
}

function switchServer(store, dir) {
  if (!store.servers.length) return;
  store.activeServer = (store.activeServer + dir + store.servers.length) % store.servers.length;
}

function moveCursor(store, dir) {
  const s = activeServer(store);
  const c = store.cursor;
  if (!s) return;
  const list = listForTab(store, s);
  c[store.tab] = clamp((c[store.tab] || 0) + dir, 0, Math.max(0, list.length - 1));
  syncSelection(store);
}

function listForTab(store, s) {
  if (store.tab === 'tools')     return s.tools;
  if (store.tab === 'resources') return s.resources;
  if (store.tab === 'prompts')   return s.prompts;
  if (store.tab === 'history')   return s.history;
  return [];
}

function syncSelection(store) {
  const s = activeServer(store); if (!s) return;
  const i = store.cursor[store.tab] || 0;
  if (store.tab === 'tools') s.selectedTool = s.tools[i]?.name || null;
  if (store.tab === 'resources') s.selectedResource = s.resources[i]?.uri || null;
  if (store.tab === 'prompts') s.selectedPrompt = s.prompts[i]?.name || null;
}

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

async function activateSelection(store, requestRender) {
  const s = activeServer(store); if (!s || !s.client) return;
  syncSelection(store);
  if (store.tab === 'tools') return openInvokeForm(store, requestRender);
  if (store.tab === 'resources' && s.selectedResource) {
    flash(store, 'info', `reading ${s.selectedResource}…`);
    requestRender();
    try {
      const t0 = Date.now();
      const res = await s.client.readResource(s.selectedResource);
      s.lastResponse = res; s.lastError = null; s.lastDuration = Date.now() - t0;
      flash(store, 'info', `read in ${s.lastDuration}ms`);
    } catch (e) {
      s.lastError = e instanceof RpcError ? e.rpc : { code: -32603, message: String(e.message || e) };
      s.lastResponse = null;
      flash(store, 'err', `read failed: ${s.lastError.message}`);
    }
    store.detailScroll = 0;
    requestRender();
  }
  if (store.tab === 'prompts' && s.selectedPrompt) {
    flash(store, 'info', `getting prompt ${s.selectedPrompt}…`);
    requestRender();
    try {
      const t0 = Date.now();
      const res = await s.client.getPrompt(s.selectedPrompt, {});
      s.lastResponse = res; s.lastError = null; s.lastDuration = Date.now() - t0;
    } catch (e) {
      s.lastError = e instanceof RpcError ? e.rpc : { code: -32603, message: String(e.message || e) };
      s.lastResponse = null;
    }
    store.detailScroll = 0;
    requestRender();
  }
  if (store.tab === 'history') {
    const round = s.history[store.cursor.history];
    if (round) {
      s.lastResponse = round.response?.result ?? round.params ?? null;
      s.lastError = round.error || null;
      s.lastDuration = round.latencyMs || 0;
      store.detailScroll = 0;
      requestRender();
    }
  }
}

function openInvokeForm(store, requestRender) {
  const s = activeServer(store); if (!s) return;
  if (store.tab !== 'tools') return;
  const tool = s.tools[store.cursor.tools || 0];
  if (!tool) return;
  store.form = new Form(tool.inputSchema || { type: 'object', properties: {} });
  store.formTool = tool;
  store.mode = 'form';
  requestRender();
}

function toggleCollapse(store, requestRender) {
  const s = activeServer(store);
  if (!s || !s.lastResponse) return;
  const rows = flattenJson(s.lastResponse, { collapsed: store.detailCollapsed });
  const i = clamp(store.detailScroll, 0, rows.length - 1);
  const row = rows[i];
  if (!row || !row.canCollapse) return;
  if (store.detailCollapsed.has(row.path)) store.detailCollapsed.delete(row.path);
  else store.detailCollapsed.add(row.path);
  requestRender();
}

// ---------- mode: form ----------
function handleFormKey(ev, store, requestRender) {
  const f = store.form;
  if (!f) { store.mode = 'normal'; return; }
  if (ev.name === 'esc')   { store.mode = 'normal'; store.form = null; store.formTool = null; requestRender(); return; }
  if (ev.name === 'enter' && (ev.ctrl || f.current()?.type === 'boolean' || f.active === f.fields.length - 1)) {
    submitForm(store, requestRender);
    return;
  }
  if (ev.name === 'enter') { f.next(); requestRender(); return; }
  f.handleKey(ev);
  requestRender();
}

async function submitForm(store, requestRender) {
  const s = activeServer(store);
  const f = store.form;
  if (!s || !f) return;
  const ok = f.validate();
  if (!ok) { flash(store, 'warn', 'form has validation errors'); requestRender(); return; }
  const args = f.toArguments();
  const tool = store.formTool;
  store.mode = 'normal';
  flash(store, 'info', `calling ${tool.name}…`);
  requestRender();
  try {
    const t0 = Date.now();
    const res = await s.client.callTool(tool.name, args);
    s.lastResponse = res; s.lastError = null; s.lastDuration = Date.now() - t0;
    flash(store, 'info', `${tool.name} → ok in ${s.lastDuration}ms`);
  } catch (e) {
    s.lastResponse = null;
    s.lastError = e instanceof RpcError ? e.rpc : { code: -32603, message: String(e.message || e) };
    flash(store, 'err', `${tool.name}: ${s.lastError.message}`);
  }
  store.detailScroll = 0;
  store.detailCollapsed = new Set();
  store.form = null; store.formTool = null;
  requestRender();
}

// ---------- mode: search ----------
function handleSearchKey(ev, store, requestRender) {
  const q = store.search;
  if (ev.name === 'enter') { store.mode = 'normal'; requestRender(); return; }
  if (ev.name === 'esc')   { store.mode = 'normal'; q.query = ''; q.matches = []; requestRender(); return; }
  if (ev.name === 'backspace') { q.query = q.query.slice(0, -1); recomputeSearch(store); requestRender(); return; }
  if (ev.ctrl && ev.name === 'u') { q.query = ''; recomputeSearch(store); requestRender(); return; }
  if (ev.raw && ev.raw.length === 1 && ev.raw >= ' ' && ev.raw < '\x7f') {
    q.query += ev.raw;
    recomputeSearch(store);
    requestRender();
  }
}
function recomputeSearch(store) {
  const s = activeServer(store);
  if (!s || !s.lastResponse) { store.search.matches = []; return; }
  const rows = flattenJson(s.lastResponse, { collapsed: store.detailCollapsed });
  store.search.matches = searchRows(rows, store.search.query);
  if (store.search.matches.length) {
    store.search.cursor = 0;
    store.detailScroll = store.search.matches[0];
  }
}

// ---------- mode: command palette ----------
function handleCommandKey(ev, store, requestRender) {
  const c = store.command;
  if (ev.name === 'enter') { runCommand(c.buffer.trim(), store, requestRender); store.mode = 'normal'; requestRender(); return; }
  if (ev.name === 'esc')   { store.mode = 'normal'; requestRender(); return; }
  if (ev.name === 'backspace') { c.buffer = c.buffer.slice(0, -1); requestRender(); return; }
  if (ev.ctrl && ev.name === 'u') { c.buffer = ''; requestRender(); return; }
  if (ev.raw && ev.raw.length === 1 && ev.raw >= ' ' && ev.raw < '\x7f') {
    c.buffer += ev.raw;
    requestRender();
  }
}
const COMMANDS = {
  'connect':       { args: '<command>', help: 'spawn an MCP server over stdio (e.g. :connect node my-server.js)' },
  'connect-http':  { args: '<url>',      help: 'connect to an HTTP/SSE MCP endpoint' },
  'disconnect':    { args: '',           help: 'close the active server' },
  'tab':           { args: '<name>',     help: 'switch to tools/resources/prompts/history' },
  'record':        { args: '',           help: 'start recording on the active server' },
  'record-stop':   { args: '',           help: 'stop recording' },
  'save':          { args: '[name]',     help: 'write the current recording to a .mcpx file' },
  'replay':        { args: '<file>',     help: 'replay a .mcpx file against the active server' },
  'diff':          { args: '<a> <b>',    help: 'show line-level diff of two .mcpx files' },
  'help':          { args: '',           help: 'open help overlay' },
  'q':             { args: '',           help: 'quit' },
  'quit':          { args: '',           help: 'quit' },
};
function runCommand(buf, store, requestRender) {
  const tokens = buf.split(/\s+/).filter(Boolean);
  if (!tokens.length) return;
  const [cmd, ...rest] = tokens;
  if (cmd === 'q' || cmd === 'quit') process.kill(process.pid, 'SIGINT');
  if (cmd === 'help') { store.mode = 'help'; return; }
  if (cmd === 'tab')  { if (rest[0]) store.tab = rest[0]; return; }
  if (cmd === 'connect') {
    const cl = rest.join(' ').replace(/^["']|["']$/g, '');
    if (!cl) { flash(store, 'warn', 'usage: :connect <command>'); return; }
    const parts = cl.split(/\s+/);
    addServer(store, { transport: 'stdio', command: parts[0], args: parts.slice(1) }, requestRender);
    return;
  }
  if (cmd === 'connect-http') {
    if (!rest[0]) { flash(store, 'warn', 'usage: :connect-http <url>'); return; }
    addServer(store, { transport: 'http', url: rest[0] }, requestRender);
    return;
  }
  if (cmd === 'disconnect') {
    const s = activeServer(store); if (!s) return;
    s.client?.close();
    store.servers = store.servers.filter(x => x !== s);
    store.activeServer = Math.min(store.activeServer, store.servers.length - 1);
    return;
  }
  if (cmd === 'record')      { toggleRecording(store, requestRender, true); return; }
  if (cmd === 'record-stop') { toggleRecording(store, requestRender, false); return; }
  if (cmd === 'save')        { saveRecording(store, requestRender, rest.join(' ')); return; }
  if (cmd === 'replay')      { runReplayFile(store, rest[0], requestRender); return; }
  if (cmd === 'diff')        { runDiffFiles(store, rest[0], rest[1], requestRender); return; }
  flash(store, 'warn', `unknown command: ${cmd}`);
}

// ---------- mode: connect (interactive prompt) ----------
function handleConnectKey(ev, store, requestRender) {
  const c = store.connectInput;
  if (ev.name === 'enter') {
    const cl = c.buffer.trim();
    store.mode = 'normal';
    if (!cl) { requestRender(); return; }
    if (cl.startsWith('http://') || cl.startsWith('https://')) {
      addServer(store, { transport: 'http', url: cl }, requestRender);
    } else {
      const parts = cl.split(/\s+/);
      addServer(store, { transport: 'stdio', command: parts[0], args: parts.slice(1) }, requestRender);
    }
    requestRender(); return;
  }
  if (ev.name === 'backspace') { c.buffer = c.buffer.slice(0, -1); requestRender(); return; }
  if (ev.raw && ev.raw.length === 1 && ev.raw >= ' ' && ev.raw < '\x7f') { c.buffer += ev.raw; requestRender(); }
}

// ---------- mode: replay/diff pickers ----------
function loadRecordingChoices(store) {
  try {
    mkdirSync(RECORDINGS_DIR, { recursive: true });
    const files = readdirSync(RECORDINGS_DIR).filter(f => f.endsWith('.mcpx')).sort().reverse();
    store.overlay = { kind: 'picker', files, cursor: 0, picked: [] };
  } catch (e) {
    store.overlay = { kind: 'picker', files: [], cursor: 0, picked: [] };
  }
}
function handleReplayPickKey(ev, store, requestRender) {
  const o = store.overlay; if (!o) return;
  if (ev.name === 'esc') { store.mode = 'normal'; store.overlay = null; requestRender(); return; }
  if (ev.name === 'up' || ev.name === 'k')   { o.cursor = clamp(o.cursor - 1, 0, o.files.length - 1); requestRender(); return; }
  if (ev.name === 'down' || ev.name === 'j') { o.cursor = clamp(o.cursor + 1, 0, o.files.length - 1); requestRender(); return; }
  if (ev.name === 'enter') {
    const f = o.files[o.cursor]; if (!f) return;
    store.mode = 'normal'; store.overlay = null;
    runReplayFile(store, join(RECORDINGS_DIR, f), requestRender);
    requestRender();
  }
}
function handleDiffPickKey(ev, store, requestRender) {
  const o = store.overlay; if (!o) return;
  if (ev.name === 'esc') { store.mode = 'normal'; store.overlay = null; requestRender(); return; }
  if (ev.name === 'up' || ev.name === 'k')   { o.cursor = clamp(o.cursor - 1, 0, o.files.length - 1); requestRender(); return; }
  if (ev.name === 'down' || ev.name === 'j') { o.cursor = clamp(o.cursor + 1, 0, o.files.length - 1); requestRender(); return; }
  if (ev.name === 'enter') {
    const f = o.files[o.cursor]; if (!f) return;
    o.picked.push(f);
    if (o.picked.length === 2) {
      store.mode = 'normal'; store.overlay = null;
      runDiffFiles(store, join(RECORDINGS_DIR, o.picked[0]), join(RECORDINGS_DIR, o.picked[1]), requestRender);
    } else {
      flash(store, 'info', `picked '${f}' — pick the second file`);
    }
    requestRender();
  }
}

// ---------- mode: help ----------
function handleHelpKey(ev, store, requestRender) {
  if (ev.name === 'esc' || ev.name === 'q' || ev.name === '?') {
    store.mode = 'normal'; requestRender(); return;
  }
}

// ---------- recording / replay / diff actions ----------
function toggleRecording(store, requestRender, force = null) {
  const s = activeServer(store); if (!s) return;
  const want = force === null ? !s.recorder : force;
  if (want && !s.recorder) {
    s.recorder = new Recorder({
      name: s.name,
      server: s.connect.transport === 'stdio'
        ? { transport: 'stdio', command: s.connect.command, args: s.connect.args, serverInfo: s.info?.serverInfo }
        : { transport: 'http', url: s.connect.url, serverInfo: s.info?.serverInfo },
      mcpVersion: s.client?.protocolVersion || '',
    });
    flash(store, 'info', '● recording started');
  } else if (!want && s.recorder) {
    flash(store, 'info', '■ recording stopped');
    s.recorder = null;
  }
  requestRender();
}
function saveRecording(store, requestRender, suggested) {
  const s = activeServer(store); if (!s || !s.recorder) {
    flash(store, 'warn', 'nothing to save — start recording first (R)');
    requestRender();
    return;
  }
  mkdirSync(RECORDINGS_DIR, { recursive: true });
  const safeName = (suggested || s.name).replace(/[^A-Za-z0-9._-]+/g, '-').toLowerCase();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const path = join(RECORDINGS_DIR, `${safeName}-${stamp}.mcpx`);
  s.recorder.save(path);
  flash(store, 'info', `saved ${basename(path)} (${s.recorder.interactions.length} interactions)`);
  requestRender();
}
async function runReplayFile(store, path, requestRender) {
  if (!path) { flash(store, 'warn', 'no recording chosen'); requestRender(); return; }
  const s = activeServer(store); if (!s || !s.client) { flash(store, 'warn', 'connect a server first'); requestRender(); return; }
  let rec; try { rec = parseRecording(readFileSync(path, 'utf8')); } catch (e) { flash(store, 'err', `cannot read ${path}: ${e.message}`); requestRender(); return; }
  flash(store, 'info', `replaying ${basename(path)}…`);
  requestRender();
  const report = await replay(rec, s.client);
  s.lastResponse = { replay: { file: basename(path), passed: report.passed, total: report.total, items: report.items } };
  s.lastError = null;
  s.lastDuration = report.items.reduce((a, b) => a + (b.latencyMs || 0), 0);
  store.detailScroll = 0;
  store.detailCollapsed = new Set();
  flash(store, report.failed === 0 ? 'info' : 'err', `replay: ${report.passed}/${report.total} passed`);
  requestRender();
}
function runDiffFiles(store, pa, pb, requestRender) {
  if (!pa || !pb) { flash(store, 'warn', 'usage: :diff <a> <b>'); requestRender(); return; }
  try {
    const a = parseRecording(readFileSync(pa, 'utf8'));
    const b = parseRecording(readFileSync(pb, 'utf8'));
    const items = [];
    const len = Math.max(a.interactions.length, b.interactions.length);
    for (let i = 0; i < len; i++) {
      const ai = a.interactions[i] || null, bi = b.interactions[i] || null;
      const at = ai ? JSON.stringify(ai.response, null, 2) : '<missing>';
      const bt = bi ? JSON.stringify(bi.response, null, 2) : '<missing>';
      const same = at === bt;
      items.push({
        id: i + 1,
        label: (ai?.tool || ai?.uri || ai?.prompt) || (bi?.tool || bi?.uri || bi?.prompt) || `#${i+1}`,
        same,
        ops: same ? null : lineDiff(at, bt),
        structural: ai && bi ? structuralDiff(ai.response, bi.response).slice(0, 16) : null,
      });
    }
    const s = activeServer(store);
    if (s) {
      s.lastResponse = { diff: { a: basename(pa), b: basename(pb), items } };
      s.lastError = null;
      store.detailScroll = 0;
      store.detailCollapsed = new Set();
    }
    flash(store, 'info', `diff: ${items.filter(x => !x.same).length} of ${items.length} differ`);
  } catch (e) {
    flash(store, 'err', `diff failed: ${e.message}`);
  }
  requestRender();
}

function flash(store, kind, text, ttl = 4000) {
  store.notif = { kind, text, until: Date.now() + ttl };
}

// ---------- render ----------
function render(screen, store) {
  screen.clear();
  const cols = screen.cols, rows = screen.rows;
  drawHeader(screen, store);
  const sidebarW = Math.min(28, Math.max(20, Math.floor(cols * 0.22)));
  const middleW = Math.max(20, Math.floor((cols - sidebarW) * 0.45));
  const detailW = cols - sidebarW - middleW;
  const top = 1, bottom = rows - 2; // header at 0, status at rows-1, message at rows-2
  drawSidebar(screen, store, 0, top, sidebarW, bottom - top);
  drawMain   (screen, store, sidebarW, top, middleW, bottom - top);
  drawDetail (screen, store, sidebarW + middleW, top, detailW, bottom - top);
  drawNotif  (screen, store, 0, rows - 2, cols, 1);
  drawStatus (screen, store, 0, rows - 1, cols, 1);
  if (store.mode === 'help')    drawHelpOverlay(screen, store);
  if (store.mode === 'command') drawCommandBar(screen, store);
  if (store.mode === 'connect') drawConnectBar(screen, store);
  if (store.mode === 'search')  drawSearchBar(screen, store);
  if (store.mode === 'form')    drawFormOverlay(screen, store);
  if (store.mode === 'replay' || store.mode === 'diff') drawPickerOverlay(screen, store);
  screen.flush();
}

function drawHeader(screen, store) {
  const cols = screen.cols;
  const title = ' mcpx ';
  screen.putText(0, 0, theme.accent + title + theme.reset);
  const tabs = ['tools', 'resources', 'prompts', 'history'];
  let c = title.length + 2;
  tabs.forEach((t, i) => {
    const label = `${i+1}·${t}`;
    const sgr = t === store.tab ? theme.selected : theme.dim;
    screen.putText(0, c, sgr + ' ' + label + ' ' + theme.reset);
    c += label.length + 3;
  });
  const right = ` ${store.servers.length} server${store.servers.length === 1 ? '' : 's'}  ${new Date().toTimeString().slice(0, 5)} `;
  screen.putText(0, Math.max(c, cols - right.length), theme.dim + right + theme.reset);
}

function drawSidebar(screen, store, x, y, w, h) {
  screen.drawBox(y, x, w, h, theme.borderLo);
  const title = ' Servers ';
  screen.putText(y, x + 2, theme.accent + title + theme.reset);
  let row = y + 1;
  if (!store.servers.length) {
    screen.putText(row, x + 2, theme.dim + '(none)' + theme.reset);
    screen.putText(row + 1, x + 2, theme.dim + 'press ' + theme.reset + theme.accentSoft + 'c' + theme.reset + theme.dim + ' to connect' + theme.reset);
    return;
  }
  for (let i = 0; i < store.servers.length && row < y + h - 1; i++, row++) {
    const s = store.servers[i];
    const dot = statusDot(s);
    const active = i === store.activeServer;
    const label = ' ' + dot + ' ' + truncate(s.name, w - 6);
    if (active) screen.putText(row, x + 1, theme.selected + pad(label, w - 2) + theme.reset);
    else        screen.putText(row, x + 1, theme.text + pad(label, w - 2) + theme.reset);
  }
  const s = activeServer(store);
  if (s) {
    const footY = y + h - 6;
    let line = footY;
    screen.putText(line++, x + 2, theme.dim + 'protocol: ' + theme.reset + (s.client?.protocolVersion || '?'));
    if (s.info?.serverInfo) screen.putText(line++, x + 2, theme.dim + 'server:   ' + theme.reset + truncate(`${s.info.serverInfo.name}@${s.info.serverInfo.version}`, w - 12));
    if (s.recorder) {
      screen.putText(line++, x + 2, theme.err + '● rec ' + theme.reset + theme.dim + `${s.recorder.interactions.length} ints` + theme.reset);
    }
    if (s.lastDuration) screen.putText(line++, x + 2, theme.dim + 'last call: ' + theme.reset + `${s.lastDuration}ms`);
    if (s.error) screen.putText(line++, x + 2, theme.err + truncate(s.error, w - 4) + theme.reset);
  }
}

function statusDot(s) {
  if (s.status === 'ready')   return theme.ok + '●' + theme.reset;
  if (s.status === 'connecting') return theme.warn + '◐' + theme.reset;
  if (s.status === 'closed')  return theme.dim + '○' + theme.reset;
  return theme.err + '✗' + theme.reset;
}

function drawMain(screen, store, x, y, w, h) {
  screen.drawBox(y, x, w, h, theme.borderLo);
  const titles = { tools: 'Tools', resources: 'Resources', prompts: 'Prompts', history: 'History' };
  screen.putText(y, x + 2, theme.accent + ` ${titles[store.tab]} ` + theme.reset);

  const s = activeServer(store);
  if (!s) {
    screen.putText(y + 2, x + 2, theme.dim + 'no server connected' + theme.reset);
    return;
  }
  if (s.status === 'connecting') {
    const dots = '.'.repeat((Math.floor(Date.now() / 250) % 4));
    screen.putText(y + 2, x + 2, theme.warn + 'connecting' + dots + theme.reset);
    return;
  }
  if (s.status === 'error') {
    screen.putText(y + 2, x + 2, theme.err + (s.error || 'connection failed') + theme.reset);
    if (s.stderr) {
      let row = y + 4;
      screen.putText(row++, x + 2, theme.dim + 'stderr:' + theme.reset);
      for (const line of s.stderr.split('\n').slice(-Math.max(1, h - 6))) {
        if (row >= y + h - 1) break;
        screen.putText(row++, x + 2, theme.dim + truncate(line, w - 4) + theme.reset);
      }
    }
    return;
  }

  let list = listForTab(store, s);
  let cursor = store.cursor[store.tab] || 0;
  let nameOf, descOf;
  if (store.tab === 'tools')     { nameOf = t => t.name; descOf = t => t.description || ''; }
  else if (store.tab === 'resources') { nameOf = r => r.name || r.uri; descOf = r => r.description || r.uri; }
  else if (store.tab === 'prompts')   { nameOf = p => p.name; descOf = p => p.description || ''; }
  else if (store.tab === 'history')   {
    nameOf = h => `#${list.length - list.indexOf(h)} ${h.method || h.kind}`;
    descOf = h => `${h.latencyMs ?? '–'}ms ${h.error ? '✗ ' + (h.error.message || '') : ''}`;
    list = [...list].reverse();
    cursor = clamp(cursor, 0, Math.max(0, list.length - 1));
  }
  if (!list.length) {
    screen.putText(y + 2, x + 2, theme.dim + `no ${store.tab}` + theme.reset);
    return;
  }

  const innerH = h - 2;
  const view0 = clamp(cursor - Math.floor(innerH / 2), 0, Math.max(0, list.length - innerH));
  for (let i = 0; i < innerH && view0 + i < list.length; i++) {
    const item = list[view0 + i];
    const isCursor = (view0 + i) === cursor;
    const name = truncate(nameOf(item), Math.floor(w * 0.5) - 2);
    const desc = truncate(descOf(item), w - name.length - 6);
    const text = ' ' + pad(name, Math.floor(w * 0.5) - 2) + theme.dim + ' ' + desc + theme.reset;
    if (isCursor) screen.putText(y + 1 + i, x + 1, theme.selected + pad(' ' + nameOf(item), w - 2) + theme.reset);
    else          screen.putText(y + 1 + i, x + 1, theme.text + text + theme.reset);
  }
}

function drawDetail(screen, store, x, y, w, h) {
  screen.drawBox(y, x, w, h, theme.borderLo);
  const s = activeServer(store);
  let title = ' Detail ';
  if (s) {
    if (store.tab === 'tools' && s.tools[store.cursor.tools]) title = ` Tool · ${s.tools[store.cursor.tools].name} `;
    if (store.tab === 'resources' && s.resources[store.cursor.resources]) title = ` Resource · ${s.resources[store.cursor.resources].name || s.resources[store.cursor.resources].uri} `;
    if (store.tab === 'prompts' && s.prompts[store.cursor.prompts]) title = ` Prompt · ${s.prompts[store.cursor.prompts].name} `;
    if (store.tab === 'history') title = ' History · selected ';
  }
  screen.putText(y, x + 2, theme.accent + title + theme.reset);

  if (!s) return;

  const half = Math.max(6, Math.floor(h / 3));
  drawSchemaPane(screen, store, s, x + 1, y + 1, w - 2, half - 1);
  for (let i = 1; i < w - 1; i++) screen.putCell(y + half, x + i, '─', theme.borderLo);
  drawResponsePane(screen, store, s, x + 1, y + half + 1, w - 2, h - half - 2);
}

function drawSchemaPane(screen, store, s, x, y, w, h) {
  if (store.tab === 'tools') {
    const tool = s.tools[store.cursor.tools]; if (!tool) return;
    let row = y;
    screen.putText(row++, x, theme.text + tool.name + theme.reset);
    if (tool.description) {
      for (const line of wrap(tool.description, w)) {
        if (row >= y + h) break;
        screen.putText(row++, x, theme.dim + line + theme.reset);
      }
    }
    if (row < y + h - 1) screen.putText(row++, x, theme.dim + '─ input schema ─' + theme.reset);
    const sch = tool.inputSchema || {};
    const props = sch.properties || {};
    const required = new Set(sch.required || []);
    for (const k of Object.keys(props)) {
      if (row >= y + h) break;
      const sub = props[k];
      const t = sub.enum ? `enum(${(sub.enum || []).join('|')})` : (sub.type || 'any');
      const tag = required.has(k) ? theme.warn + '*' + theme.reset : ' ';
      const line = ` ${tag} ${theme.accentSoft}${k}${theme.reset}${theme.dim}: ${t}${theme.reset}` + (sub.description ? theme.dim + ' — ' + truncate(sub.description, Math.max(0, w - k.length - t.length - 8)) + theme.reset : '');
      screen.putText(row++, x, line);
    }
    return;
  }
  if (store.tab === 'resources') {
    const r = s.resources[store.cursor.resources]; if (!r) return;
    let row = y;
    screen.putText(row++, x, theme.text + (r.name || r.uri) + theme.reset);
    screen.putText(row++, x, theme.dim + r.uri + theme.reset);
    if (r.mimeType) screen.putText(row++, x, theme.dim + 'mime: ' + theme.reset + r.mimeType);
    if (r.description) for (const line of wrap(r.description, w)) { if (row >= y + h) break; screen.putText(row++, x, theme.dim + line + theme.reset); }
    return;
  }
  if (store.tab === 'prompts') {
    const p = s.prompts[store.cursor.prompts]; if (!p) return;
    let row = y;
    screen.putText(row++, x, theme.text + p.name + theme.reset);
    if (p.description) for (const line of wrap(p.description, w)) { if (row >= y + h) break; screen.putText(row++, x, theme.dim + line + theme.reset); }
    if (row < y + h - 1 && p.arguments?.length) screen.putText(row++, x, theme.dim + '─ arguments ─' + theme.reset);
    for (const a of (p.arguments || [])) {
      if (row >= y + h) break;
      const tag = a.required ? theme.warn + '*' + theme.reset : ' ';
      screen.putText(row++, x, ` ${tag} ${theme.accentSoft}${a.name}${theme.reset}${theme.dim}${a.description ? ' — ' + truncate(a.description, w - a.name.length - 6) : ''}${theme.reset}`);
    }
    return;
  }
  if (store.tab === 'history') {
    const list = [...s.history].reverse();
    const round = list[store.cursor.history];
    if (!round) return;
    let row = y;
    screen.putText(row++, x, theme.text + (round.method || round.kind) + theme.reset);
    if (round.latencyMs !== undefined) screen.putText(row++, x, theme.dim + 'latency: ' + theme.reset + `${round.latencyMs}ms`);
    if (round.startedAt) screen.putText(row++, x, theme.dim + 'at: ' + theme.reset + round.startedAt);
    if (round.error) screen.putText(row++, x, theme.err + truncate(`error ${round.error.code}: ${round.error.message}`, w) + theme.reset);
  }
}

function drawResponsePane(screen, store, s, x, y, w, h) {
  if (s.lastError) {
    screen.putText(y, x, theme.err + 'error ' + theme.reset + theme.dim + `[${s.lastError.code}]` + theme.reset);
    let row = y + 1;
    for (const line of wrap(s.lastError.message || '', w)) { if (row >= y + h) break; screen.putText(row++, x, theme.err + line + theme.reset); }
    return;
  }
  if (!s.lastResponse) {
    screen.putText(y, x, theme.dim + 'press ' + theme.reset + theme.accentSoft + 'Enter' + theme.reset + theme.dim + ' to invoke / read / get' + theme.reset);
    return;
  }
  if (s.lastResponse.replay) return drawReplayReport(screen, s.lastResponse.replay, x, y, w, h);
  if (s.lastResponse.diff)   return drawDiffReport  (screen, s.lastResponse.diff,   x, y, w, h);
  drawJson(screen, store, s.lastResponse, x, y, w, h);
}

function drawJson(screen, store, value, x, y, w, h) {
  const rows = flattenJson(value, { collapsed: store.detailCollapsed });
  const total = rows.length;
  const view0 = clamp(store.detailScroll, 0, Math.max(0, total - h));
  const matches = new Set(store.search.matches || []);
  for (let i = 0; i < h && view0 + i < total; i++) {
    const r = rows[view0 + i];
    let line = truncate(r.text, w);
    if (matches.has(view0 + i)) line = theme.highlight + line + theme.reset;
    screen.putText(y + i, x, line);
  }
  if (total > h) {
    const sbY = y + Math.floor((view0 / Math.max(1, total - h)) * (h - 1));
    screen.putCell(sbY, x + w - 1, '┃', theme.accentSoft);
  }
  const counter = ` ${view0 + 1}-${Math.min(total, view0 + h)} / ${total} `;
  screen.putText(y + h - 1, x + Math.max(0, w - counter.length - 2), theme.dim + counter + theme.reset);
}

function drawReplayReport(screen, rep, x, y, w, h) {
  let row = y;
  const head = `replay · ${rep.file} · ${rep.passed}/${rep.total} passed`;
  screen.putText(row++, x, (rep.passed === rep.total ? theme.ok : theme.err) + head + theme.reset);
  for (const it of rep.items) {
    if (row >= y + h) break;
    const tag = it.pass ? theme.ok + ' ✓ ' + theme.reset : theme.err + ' ✗ ' + theme.reset;
    screen.putText(row++, x, tag + truncate(`#${it.id} ${it.label}`, w - 4) + theme.dim + ` (${it.latencyMs}ms)` + theme.reset);
  }
}

function drawDiffReport(screen, d, x, y, w, h) {
  let row = y;
  screen.putText(row++, x, theme.bold + theme.text + `diff · ${d.a} ↔ ${d.b}` + theme.reset);
  const left = Math.floor((w - 1) / 2), right = w - 1 - left;
  for (const item of d.items) {
    if (row >= y + h) break;
    const tag = item.same ? theme.dim + '  =' + theme.reset : theme.warn + '  ≠' + theme.reset;
    screen.putText(row++, x, `${tag} #${item.id} ${truncate(item.label, w - 8)}`);
    if (!item.same && item.ops) {
      for (const [op, line] of item.ops.slice(0, 6)) {
        if (row >= y + h) break;
        if (op === 'eq') screen.putText(row++, x + 4, theme.dim + truncate(' ' + line, w - 6) + theme.reset);
        else if (op === 'del') screen.putText(row++, x + 4, theme.diff.removed + truncate('-' + line, w - 6) + theme.reset);
        else screen.putText(row++, x + 4, theme.diff.added + truncate('+' + line, w - 6) + theme.reset);
      }
    }
  }
}

function drawNotif(screen, store, x, y, w, h) {
  if (!store.notif) return;
  const n = store.notif;
  const tag = n.kind === 'err' ? theme.err : n.kind === 'warn' ? theme.warn : theme.ok;
  screen.putText(y, x + 1, tag + ' ● ' + theme.reset + theme.text + truncate(n.text, w - 6) + theme.reset);
}

function drawStatus(screen, store, x, y, w, _h) {
  const m = store.mode;
  let bind;
  if (m === 'normal') bind = '?·help  i·invoke  Enter·activate  R·rec  S·save  P·replay  D·diff  /·search  :·cmd  c·connect  q·quit';
  else if (m === 'form') bind = 'Tab·next  Shift-Tab·prev  Enter·next/submit  Ctrl-Enter·submit  Esc·cancel';
  else if (m === 'search') bind = `search: /${store.search.query}_   ${store.search.matches.length} hits   Esc·cancel`;
  else if (m === 'command') bind = `:${store.command.buffer}_   Tab·complete  Esc·cancel`;
  else if (m === 'connect') bind = `connect: ${store.connectInput.buffer}_   Esc·cancel`;
  else if (m === 'help') bind = 'Esc·close help';
  else bind = 'Esc·back';
  screen.putText(y, x, theme.dim + ' ' + truncate(bind, w - 1) + theme.reset);
}

function drawCommandBar(screen, store) {
  const cols = screen.cols, rows = screen.rows;
  const w = cols, y = rows - 1;
  const text = ':' + store.command.buffer;
  screen.putText(y, 0, theme.bold + theme.text + truncate(text + '_', w) + theme.reset);
}
function drawConnectBar(screen, store) {
  const cols = screen.cols, rows = screen.rows;
  const y = rows - 1;
  screen.putText(y, 0, theme.bold + theme.text + truncate('connect: ' + store.connectInput.buffer + '_', cols) + theme.reset);
}
function drawSearchBar(screen, store) {
  const cols = screen.cols, rows = screen.rows;
  const y = rows - 1;
  screen.putText(y, 0, theme.bold + theme.text + truncate('/' + store.search.query + '_', cols) + theme.reset);
}

function drawHelpOverlay(screen, store) {
  const lines = [
    [theme.accent + 'mcpx — keyboard reference' + theme.reset, ''],
    ['', ''],
    ['Navigation', ''],
    ['  Tab / Shift-Tab', 'cycle tabs (Tools / Resources / Prompts / History)'],
    ['  1 / 2 / 3 / 4',     'jump to a specific tab'],
    ['  ↑/↓  or  k/j',      'move cursor in the list'],
    ['  PgUp / PgDn',       'scroll the response pane'],
    ['  Ctrl-N / Ctrl-P',   'switch to next / previous server'],
    ['  Space / x',         'collapse / expand JSON node under the cursor'],
    ['', ''],
    ['Actions', ''],
    ['  Enter',             'invoke selected tool / read resource / get prompt / open history'],
    ['  i',                 'open the schema-driven argument form for the selected tool'],
    ['  c',                 'connect a new server (prompt)'],
    ['  R',                 'toggle recording on the active server'],
    ['  S',                 'save the current recording to ~/.local/share/mcpx/recordings/'],
    ['  P',                 'pick a saved recording and replay it against the active server'],
    ['  D',                 'pick two recordings to diff'],
    ['  /',                 'search across the response pane'],
    ['  :',                 'open the command palette (e.g. :connect node my-server.js)'],
    ['  q  /  Ctrl-C',      'quit'],
    ['', ''],
    ['Form mode (after pressing i)', ''],
    ['  Tab / ↓ / ↑',       'move between fields'],
    ['  Space / t / f',     'toggle a boolean field'],
    ['  ←/→',               'cycle through enum options'],
    ['  Enter',             'accept and move to next field; on last field, submit'],
    ['  Ctrl-Enter',        'submit form immediately'],
    ['  Esc',               'cancel and return to normal mode'],
    ['', ''],
    ['CLI', ''],
    ['  mcpx connect "node server.js"',   'open TUI and connect over stdio'],
    ['  mcpx connect --http <url>',       'open TUI and connect over HTTP/SSE'],
    ['  mcpx replay  recording.mcpx',     'headless replay with exit-code 1 on diff'],
    ['  mcpx diff    a.mcpx b.mcpx',      'headless line-diff of two recordings'],
  ];
  const w = Math.min(82, screen.cols - 6);
  const h = Math.min(lines.length + 2, screen.rows - 4);
  const x = Math.floor((screen.cols - w) / 2);
  const y = Math.floor((screen.rows - h) / 2);
  screen.fill(y, x, w, h, ' ', theme.panelBg + theme.text);
  screen.drawBox(y, x, w, h, theme.border);
  for (let i = 0; i < h - 2 && i < lines.length; i++) {
    const [a, b] = lines[i];
    screen.putText(y + 1 + i, x + 2, theme.text + pad(a, 30) + theme.dim + b + theme.reset);
  }
}

function drawFormOverlay(screen, store) {
  const f = store.form, tool = store.formTool;
  if (!f || !tool) return;
  const w = Math.min(80, screen.cols - 6);
  const fieldsH = Math.max(4, f.fields.length * 2 + 2);
  const h = Math.min(fieldsH + 6, screen.rows - 4);
  const x = Math.floor((screen.cols - w) / 2);
  const y = Math.floor((screen.rows - h) / 2);
  screen.fill(y, x, w, h, ' ', theme.panelBg + theme.text);
  screen.drawBox(y, x, w, h, theme.border);
  screen.putText(y, x + 2, theme.accent + ` invoke · ${tool.name} ` + theme.reset);
  let row = y + 1;
  if (tool.description) for (const line of wrap(tool.description, w - 4)) { if (row >= y + h - 2) break; screen.putText(row++, x + 2, theme.dim + line + theme.reset); }
  row++;
  for (let i = 0; i < f.fields.length && row < y + h - 2; i++) {
    const fl = f.fields[i];
    const focused = i === f.active;
    const required = fl.required ? theme.warn + '*' + theme.reset : ' ';
    const label = ` ${required} ${theme.accentSoft}${fl.name}${theme.reset} ${theme.dim}(${fl.type})${theme.reset}`;
    screen.putText(row++, x + 2, label);
    let display;
    if (fl.type === 'boolean') display = (f.values[fl.name] ? '[x] true' : '[ ] false');
    else if (fl.type === 'enum') {
      const opts = fl.schema.enum || [];
      const cur = f.values[fl.name] || opts[0];
      display = opts.map(o => o === cur ? theme.selected + ` ${o} ` + theme.reset : theme.dim + ` ${o} ` + theme.reset).join('');
    } else display = String(f.values[fl.name] ?? '');
    const ind = focused ? theme.accent + '▸ ' + theme.reset : '  ';
    const err = f.errors[fl.name] ? theme.err + `  ${f.errors[fl.name]}` + theme.reset : '';
    let val = display;
    if (focused && fl.type !== 'boolean' && fl.type !== 'enum') {
      const cur = String(f.values[fl.name] ?? '');
      const c = fl.cursor;
      val = cur.slice(0, c) + theme.inverse + (cur[c] || ' ') + theme.reset + cur.slice(c + 1);
    }
    screen.putText(row++, x + 4, ind + val + err);
  }
  const hint = ' Tab next · Enter submit · Esc cancel ';
  screen.putText(y + h - 1, x + 2, theme.dim + hint + theme.reset);
}

function drawPickerOverlay(screen, store) {
  const o = store.overlay; if (!o) return;
  const title = store.mode === 'replay' ? 'Pick a recording to replay' : (o.picked.length ? 'Pick the SECOND recording to diff' : 'Pick the FIRST recording to diff');
  const w = Math.min(72, screen.cols - 6);
  const h = Math.min(Math.max(8, o.files.length + 4), screen.rows - 4);
  const x = Math.floor((screen.cols - w) / 2);
  const y = Math.floor((screen.rows - h) / 2);
  screen.fill(y, x, w, h, ' ', theme.panelBg + theme.text);
  screen.drawBox(y, x, w, h, theme.border);
  screen.putText(y, x + 2, theme.accent + ` ${title} ` + theme.reset);
  if (!o.files.length) {
    screen.putText(y + 2, x + 2, theme.dim + 'no recordings yet — press R then S to record one' + theme.reset);
  }
  for (let i = 0; i < o.files.length && i < h - 2; i++) {
    const f = o.files[i];
    const sel = i === o.cursor;
    const text = ' ' + truncate(f, w - 4);
    if (sel) screen.putText(y + 1 + i, x + 1, theme.selected + pad(text, w - 2) + theme.reset);
    else     screen.putText(y + 1 + i, x + 1, theme.text + pad(text, w - 2) + theme.reset);
  }
  screen.putText(y + h - 1, x + 2, theme.dim + ' Enter pick · Esc cancel ' + theme.reset);
}

function wrap(s, w) {
  if (!s) return [];
  const words = String(s).split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w_ of words) {
    if ((cur + ' ' + w_).trim().length > w) { if (cur) lines.push(cur); cur = w_; }
    else cur = (cur ? cur + ' ' : '') + w_;
  }
  if (cur) lines.push(cur);
  return lines;
}

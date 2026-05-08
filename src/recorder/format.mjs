// .mcpx serializer/parser. TOML-inspired, one value per line; block strings
// when a response is multi-line. Designed to render nicely in PR diffs.

import crypto from 'node:crypto';

export function sha256(obj) {
  const s = typeof obj === 'string' ? obj : JSON.stringify(obj);
  return 'sha256:' + crypto.createHash('sha256').update(s).digest('hex');
}

export function serialize(rec) {
  const L = [];
  L.push('# mcpx recording');
  L.push('# https://github.com/your-username/mcpx');
  L.push('');
  L.push(`mcpx_version = ${q(rec.meta.mcpxVersion)}`);
  L.push(`mcp_version  = ${q(rec.meta.mcpVersion || '')}`);
  L.push(`recorded_at  = ${q(rec.meta.recordedAt)}`);
  if (rec.meta.note) L.push(`note         = ${q(rec.meta.note)}`);
  L.push('');
  L.push('[server]');
  L.push(`transport = ${q(rec.server.transport)}`);
  if (rec.server.transport === 'stdio') {
    L.push(`command   = ${q(rec.server.command)}`);
    L.push(`args      = ${JSON.stringify(rec.server.args || [])}`);
    if (rec.server.cwd) L.push(`cwd       = ${q(rec.server.cwd)}`);
  } else {
    L.push(`url       = ${q(rec.server.url)}`);
  }
  if (rec.server.serverInfo) {
    L.push(`server_info = ${JSON.stringify(rec.server.serverInfo)}`);
  }
  L.push('');
  for (const it of rec.interactions) {
    L.push('[[interaction]]');
    L.push(`id         = ${it.id}`);
    L.push(`kind       = ${q(it.kind)}`);
    if (it.kind === 'tool_call') {
      L.push(`tool       = ${q(it.tool)}`);
      L.push(`args       = ${JSON.stringify(it.args)}`);
    } else if (it.kind === 'resource_read') {
      L.push(`uri        = ${q(it.uri)}`);
    } else if (it.kind === 'prompt_get') {
      L.push(`prompt     = ${q(it.prompt)}`);
      L.push(`args       = ${JSON.stringify(it.args || {})}`);
    } else if (it.kind === 'list') {
      L.push(`what       = ${q(it.what)}`);
    }
    if (it.latencyMs !== undefined) L.push(`latency_ms = ${it.latencyMs}`);
    if (it.error) {
      L.push(`error      = ${JSON.stringify(it.error)}`);
    } else {
      const single = JSON.stringify(it.response);
      if (single && single.length < 200 && !single.includes('\\n')) {
        L.push(`response   = ${single}`);
      } else {
        L.push('response   = """');
        L.push(JSON.stringify(it.response, null, 2));
        L.push('"""');
      }
      if (it.responseHash) L.push(`response_hash = ${q(it.responseHash)}`);
    }
    L.push('');
  }
  return L.join('\n');
}

export function parse(text) {
  const lines = text.split(/\r?\n/);
  const rec = { meta: {}, server: {}, interactions: [] };
  let i = 0;
  let section = null; // null | 'server' | 'interaction'
  let cur = null;
  while (i < lines.length) {
    let line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) { i++; continue; }
    if (trimmed === '[server]') { section = 'server'; i++; continue; }
    if (trimmed === '[[interaction]]') {
      if (cur) rec.interactions.push(cur);
      cur = {};
      section = 'interaction';
      i++; continue;
    }
    const eq = line.indexOf('=');
    if (eq === -1) { i++; continue; }
    const key = line.slice(0, eq).trim();
    let valRaw = line.slice(eq + 1).trim();
    let value;
    if (valRaw === '"""') {
      // block
      const buf = [];
      i++;
      while (i < lines.length && lines[i].trim() !== '"""') { buf.push(lines[i]); i++; }
      i++;
      const txt = buf.join('\n');
      // Try JSON first; if not JSON, keep raw text.
      try { value = JSON.parse(txt); } catch { value = txt; }
    } else if (valRaw.startsWith('"') && valRaw.endsWith('"')) {
      value = JSON.parse(valRaw);
      i++;
    } else if (valRaw.startsWith('[') || valRaw.startsWith('{')) {
      // could span multiple lines? we keep them single-line in serialize, but be tolerant.
      let acc = valRaw;
      while (!isBalanced(acc)) {
        i++;
        if (i >= lines.length) break;
        acc += '\n' + lines[i];
      }
      try { value = JSON.parse(acc); } catch { value = acc; }
      i++;
    } else if (/^-?\d+$/.test(valRaw)) {
      value = parseInt(valRaw, 10);
      i++;
    } else if (/^-?\d+\.\d+$/.test(valRaw)) {
      value = parseFloat(valRaw);
      i++;
    } else if (valRaw === 'true' || valRaw === 'false') {
      value = valRaw === 'true';
      i++;
    } else {
      value = valRaw;
      i++;
    }
    if (section === null) {
      const map = { mcpx_version: 'mcpxVersion', mcp_version: 'mcpVersion', recorded_at: 'recordedAt', note: 'note' };
      rec.meta[map[key] || key] = value;
    } else if (section === 'server') {
      const map = { server_info: 'serverInfo' };
      rec.server[map[key] || key] = value;
    } else if (section === 'interaction' && cur) {
      const map = { latency_ms: 'latencyMs', response_hash: 'responseHash' };
      cur[map[key] || key] = value;
    }
  }
  if (cur) rec.interactions.push(cur);
  return rec;
}

function q(s) { return JSON.stringify(String(s ?? '')); }
function isBalanced(s) {
  let depth = 0, inStr = false, esc = false;
  for (const ch of s) {
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
  }
  return !inStr && depth === 0;
}

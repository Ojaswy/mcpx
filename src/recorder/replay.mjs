// Re-run a recording against a connected client and compare per-call.

import { sha256 } from './format.mjs';

export async function replay(recording, client, { onProgress } = {}) {
  const report = {
    server: recording.server,
    total: recording.interactions.length,
    passed: 0,
    failed: 0,
    items: [],
  };
  for (const it of recording.interactions) {
    const t0 = Date.now();
    let liveResponse = null, liveError = null;
    try {
      if (it.kind === 'tool_call')        liveResponse = await client.callTool(it.tool, it.args || {});
      else if (it.kind === 'resource_read') liveResponse = await client.readResource(it.uri);
      else if (it.kind === 'prompt_get')  liveResponse = await client.getPrompt(it.prompt, it.args || {});
      else continue;
    } catch (e) {
      liveError = e && e.rpc ? e.rpc : { code: -32603, message: e?.message || String(e) };
    }
    const latencyMs = Date.now() - t0;
    const expectedHash = it.responseHash;
    const actualHash = liveResponse ? sha256(liveResponse) : null;
    let pass;
    if (it.error) {
      pass = !!liveError && liveError.code === it.error.code;
    } else if (liveError) {
      pass = false;
    } else if (expectedHash) {
      pass = expectedHash === actualHash;
    } else {
      pass = JSON.stringify(it.response) === JSON.stringify(liveResponse);
    }
    if (pass) report.passed++; else report.failed++;
    const item = {
      id: it.id, kind: it.kind,
      label: labelOf(it),
      pass, latencyMs,
      expected: it.error ? { error: it.error } : it.response,
      actual:   liveError ? { error: liveError } : liveResponse,
    };
    report.items.push(item);
    if (onProgress) onProgress(item, report);
  }
  return report;
}

function labelOf(it) {
  if (it.kind === 'tool_call')      return `tool/${it.tool}`;
  if (it.kind === 'resource_read')  return `res/${it.uri}`;
  if (it.kind === 'prompt_get')     return `prompt/${it.prompt}`;
  return it.kind;
}

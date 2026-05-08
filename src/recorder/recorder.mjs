// Recorder. Buffers interactions and writes a .mcpx file. Strips
// credential-shaped fields by default.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { serialize, sha256 } from './format.mjs';

const SENSITIVE_KEYS = /^(authorization|api[_-]?key|secret|token|password|cookie|x[_-]?api[_-]?key)$/i;

export function isSensitive(name) { return SENSITIVE_KEYS.test(name); }

export class Recorder {
  constructor({ name, server, mcpVersion = '', mcpxVersion = '0.1.0', redact = true }) {
    this.name = name;
    this.server = server; // { transport, command/args/url, serverInfo }
    this.mcpVersion = mcpVersion;
    this.mcpxVersion = mcpxVersion;
    this.redact = redact;
    this.interactions = [];
    this.startedAt = new Date().toISOString();
    this.warnings = [];
    this._idCounter = 0;
  }

  _redact(obj) {
    if (!this.redact || !obj) return obj;
    if (Array.isArray(obj)) return obj.map(o => this._redact(o));
    if (typeof obj !== 'object') return obj;
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (isSensitive(k) && typeof v === 'string') {
        this.warnings.push(`redacted field: ${k}`);
        out[k] = '<REDACTED>';
      } else out[k] = this._redact(v);
    }
    return out;
  }

  recordToolCall({ tool, args, response, error, latencyMs }) {
    const id = ++this._idCounter;
    const safeArgs = this._redact(args);
    const it = { id, kind: 'tool_call', tool, args: safeArgs, latencyMs };
    if (error) it.error = error;
    else { it.response = response; it.responseHash = sha256(response); }
    this.interactions.push(it);
    return it;
  }

  recordResource({ uri, response, error, latencyMs }) {
    const id = ++this._idCounter;
    const it = { id, kind: 'resource_read', uri, latencyMs };
    if (error) it.error = error;
    else { it.response = response; it.responseHash = sha256(response); }
    this.interactions.push(it);
    return it;
  }

  recordPrompt({ prompt, args, response, error, latencyMs }) {
    const id = ++this._idCounter;
    const it = { id, kind: 'prompt_get', prompt, args: this._redact(args), latencyMs };
    if (error) it.error = error;
    else { it.response = response; it.responseHash = sha256(response); }
    this.interactions.push(it);
    return it;
  }

  toRecording() {
    return {
      meta: {
        mcpxVersion: this.mcpxVersion,
        mcpVersion: this.mcpVersion,
        recordedAt: this.startedAt,
        note: this.name || '',
      },
      server: this.server,
      interactions: this.interactions,
    };
  }

  save(path) {
    mkdirSync(dirname(path), { recursive: true });
    const text = serialize(this.toRecording());
    writeFileSync(path, text, 'utf8');
    return path;
  }
}

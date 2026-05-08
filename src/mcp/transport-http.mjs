// HTTP/SSE transport. Opens an SSE stream on connect; if the server emits an
// `endpoint` event we use that as the POST target, otherwise we POST to the
// same URL. Covers both classic SSE-split servers and the 2025 streamable
// HTTP variant.

import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

export class HttpSseTransport extends EventEmitter {
  constructor({ url, headers = {} }) {
    super();
    this.url = url;
    this.headers = headers;
    this._postUrl = url;
    this._req = null;
    this._closed = false;
    this._sseBuf = '';
    this._eventName = '';
  }

  async start() {
    return new Promise((resolve, reject) => {
      const u = new URL(this.url);
      const lib = u.protocol === 'https:' ? https : http;
      const opts = {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
          ...this.headers,
        },
      };
      this._req = lib.get(u, opts, (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`SSE connect failed: HTTP ${res.statusCode}`));
          return;
        }
        res.setEncoding('utf8');
        res.on('data', (chunk) => this._onSse(chunk));
        res.on('end', () => {
          this._closed = true;
          this.emit('exit', { code: 0 });
        });
        res.on('error', (e) => this.emit('error', e));
        resolve();
      });
      this._req.on('error', (e) => reject(e));
    });
  }

  _onSse(chunk) {
    this._sseBuf += chunk;
    let lineEnd;
    while ((lineEnd = this._sseBuf.indexOf('\n')) !== -1) {
      const line = this._sseBuf.slice(0, lineEnd).replace(/\r$/, '');
      this._sseBuf = this._sseBuf.slice(lineEnd + 1);
      if (line === '') { this._eventName = ''; continue; }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') this._eventName = value;
      else if (field === 'data') {
        if (this._eventName === 'endpoint') {
          try { this._postUrl = new URL(value, this.url).toString(); } catch {}
          continue;
        }
        try {
          const msg = JSON.parse(value);
          this.emit('message', msg);
        } catch (err) {
          this.emit('protocolError', { line: value, err });
        }
      }
    }
  }

  async send(msg) {
    if (this._closed) throw new Error('transport closed');
    const u = new URL(this._postUrl);
    const lib = u.protocol === 'https:' ? https : http;
    const body = JSON.stringify(msg);
    return new Promise((resolve, reject) => {
      const req = lib.request(u, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          ...this.headers,
        },
      }, (res) => {
        // Streamable HTTP may include frames in the POST response too; we
        // already pick those up on the SSE channel, so just drain.
        res.resume();
        res.on('end', () => resolve());
      });
      req.on('error', reject);
      req.write(body);
      req.end();
    });
  }

  stderrBuffer() { return ''; }
  async close() {
    this._closed = true;
    try { this._req && this._req.destroy(); } catch {}
  }
}

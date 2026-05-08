// stdio transport: spawn a process, exchange one JSON-RPC message per line,
// capture stderr to a separate buffer.

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

export class StdioTransport extends EventEmitter {
  constructor({ command, args = [], env = {}, cwd = process.cwd() }) {
    super();
    this.command = command;
    this.args = args;
    this.env = env;
    this.cwd = cwd;
    this.proc = null;
    this._buf = '';
    this._stderrBuf = '';
    this._closed = false;
  }

  start() {
    this.proc = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: { ...process.env, ...this.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.proc.on('error', (err) => {
      this.emit('error', new Error(`failed to spawn '${this.command}': ${err.message}`));
    });

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this._buf += chunk;
      let nl;
      while ((nl = this._buf.indexOf('\n')) !== -1) {
        const line = this._buf.slice(0, nl).trim();
        this._buf = this._buf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          this.emit('message', msg);
        } catch (err) {
          this.emit('protocolError', { line, err });
        }
      }
    });

    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => {
      this._stderrBuf += chunk;
      if (this._stderrBuf.length > 65536) this._stderrBuf = this._stderrBuf.slice(-65536);
      this.emit('stderr', chunk);
    });

    this.proc.on('exit', (code, signal) => {
      this._closed = true;
      this.emit('exit', { code, signal });
    });

    return this;
  }

  send(msg) {
    if (this._closed || !this.proc || !this.proc.stdin.writable) {
      throw new Error('transport is not open');
    }
    this.proc.stdin.write(JSON.stringify(msg) + '\n');
  }

  stderrBuffer() { return this._stderrBuf; }

  async close() {
    if (!this.proc || this._closed) return;
    try { this.proc.stdin.end(); } catch {}
    const exited = await Promise.race([
      new Promise(res => this.proc.once('exit', res)),
      wait(500).then(() => false),
    ]);
    if (exited === false) {
      try { this.proc.kill('SIGTERM'); } catch {}
      await wait(200);
      try { this.proc.kill('SIGKILL'); } catch {}
    }
    this._closed = true;
  }
}

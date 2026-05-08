// MCP client. Wraps a transport and exposes initialize / list / call methods.
// Every call is captured as a Round (request, response, latency) which the
// recorder and UI history pick up via the 'round' event.

import { EventEmitter } from 'node:events';
import { makeRequest, makeNotification, isResponse, isNotification } from './jsonrpc.mjs';

const PROTOCOL_VERSION = '2025-03-26';
const FALLBACK_PROTOCOL = '2024-11-05';

export class McpClient extends EventEmitter {
  constructor({ name, transport }) {
    super();
    this.name = name;
    this.transport = transport;
    this.pending = new Map();
    this.serverInfo = null;
    this.serverCapabilities = null;
    this.protocolVersion = null;
    this.history = [];
    this._idCounter = 0;
    this._connected = false;
    this._wireTransport();
  }

  _wireTransport() {
    this.transport.on('message', (msg) => this._onMessage(msg));
    this.transport.on('error', (e) => this.emit('error', e));
    this.transport.on('exit', (info) => {
      this._connected = false;
      this.emit('exit', info);
      for (const [, p] of this.pending) p.reject(new Error('transport closed before reply'));
      this.pending.clear();
    });
    this.transport.on('stderr', (chunk) => this.emit('stderr', chunk));
    this.transport.on('protocolError', (info) => this.emit('protocolError', info));
  }

  _newId() { return ++this._idCounter; }

  _onMessage(msg) {
    if (isResponse(msg)) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      const latencyMs = Date.now() - p.sentAt;
      const round = {
        kind: 'rpc',
        method: p.method,
        params: p.params,
        request: p.request,
        response: msg,
        latencyMs,
        startedAt: new Date(p.sentAt).toISOString(),
        error: msg.error || null,
      };
      this.history.push(round);
      this.emit('round', round);
      if (msg.error) p.reject(new RpcError(msg.error));
      else p.resolve(msg.result);
      return;
    }
    if (isNotification(msg)) {
      this.emit('notification', msg);
      this.history.push({
        kind: 'notification',
        method: msg.method,
        params: msg.params,
        startedAt: new Date().toISOString(),
      });
      return;
    }
    // Server-initiated request (e.g. sampling). mcpx is a debugger so we
    // politely decline rather than dropping it.
    if (msg.method && msg.id !== undefined) {
      this.transport.send({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `mcpx is a debugger and does not implement '${msg.method}'` },
      });
      this.emit('serverRequest', msg);
    }
  }

  request(method, params) {
    const id = this._newId();
    const req = makeRequest(method, params, id);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, sentAt: Date.now(), method, params, request: req });
      try { this.transport.send(req); }
      catch (e) { this.pending.delete(id); reject(e); }
    });
  }

  notify(method, params) {
    const n = makeNotification(method, params);
    this.transport.send(n);
  }

  async initialize({ clientName = 'mcpx', clientVersion = '0.1.0', protocolVersion = PROTOCOL_VERSION } = {}) {
    let info;
    try {
      info = await this.request('initialize', {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: clientName, version: clientVersion },
      });
    } catch (err) {
      if (err && err.code === -32602 && protocolVersion !== FALLBACK_PROTOCOL) {
        return this.initialize({ clientName, clientVersion, protocolVersion: FALLBACK_PROTOCOL });
      }
      throw err;
    }
    this.serverInfo = info.serverInfo || null;
    this.serverCapabilities = info.capabilities || {};
    this.protocolVersion = info.protocolVersion || protocolVersion;
    try { this.notify('notifications/initialized'); } catch {}
    this._connected = true;
    return info;
  }

  isConnected() { return this._connected; }

  async listTools() {
    if (!this.serverCapabilities?.tools) return { tools: [] };
    return this.request('tools/list', {});
  }
  async callTool(name, args) {
    return this.request('tools/call', { name, arguments: args || {} });
  }
  async listResources() {
    if (!this.serverCapabilities?.resources) return { resources: [] };
    return this.request('resources/list', {});
  }
  async readResource(uri) {
    return this.request('resources/read', { uri });
  }
  async listPrompts() {
    if (!this.serverCapabilities?.prompts) return { prompts: [] };
    return this.request('prompts/list', {});
  }
  async getPrompt(name, args) {
    return this.request('prompts/get', { name, arguments: args || {} });
  }
  async ping() {
    return this.request('ping', {});
  }

  async close() {
    if (this.transport.close) await this.transport.close();
  }
}

export class RpcError extends Error {
  constructor(rpcError) {
    super(rpcError.message || 'RPC error');
    this.code = rpcError.code;
    this.data = rpcError.data;
    this.rpc = rpcError;
  }
}

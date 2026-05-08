let _id = 0;
export function nextId() { return ++_id; }

export function makeRequest(method, params, id = nextId()) {
  const msg = { jsonrpc: '2.0', id, method };
  if (params !== undefined) msg.params = params;
  return msg;
}

export function makeNotification(method, params) {
  const msg = { jsonrpc: '2.0', method };
  if (params !== undefined) msg.params = params;
  return msg;
}

export function isRequest(msg) {
  return msg && msg.jsonrpc === '2.0' && typeof msg.method === 'string' && msg.id !== undefined;
}
export function isResponse(msg) {
  return msg && msg.jsonrpc === '2.0' && msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined);
}
export function isNotification(msg) {
  return msg && msg.jsonrpc === '2.0' && typeof msg.method === 'string' && msg.id === undefined;
}

// Flatten a JSON value into syntax-coloured rows the TUI can scroll. Long
// strings are truncated at 200 chars with a `+N chars` suffix.

import { theme } from './theme.mjs';

export function flattenJson(value, opts = {}) {
  const out = [];
  const collapsed = opts.collapsed || new Set();
  const path = opts.path || '$';
  walk(value, path, 0, collapsed, out, '', '');
  return out;
}

function walk(v, path, depth, collapsed, out, prefix, suffix) {
  const baseIndent = '  '.repeat(depth);
  if (v === null) {
    out.push(row(depth, path, false, baseIndent + prefix + theme.syn.null + 'null' + theme.reset + suffix));
    return;
  }
  const ty = typeof v;
  if (ty === 'string') {
    let s = v;
    let extra = '';
    if (s.length > 200) {
      extra = theme.dim + ` (+${s.length - 200} chars)` + theme.reset;
      s = s.slice(0, 200) + '…';
    }
    if (s.includes('\n')) {
      const lines = s.split('\n');
      out.push(row(depth, path, false, baseIndent + prefix + theme.syn.str + JSON.stringify(lines[0]) + theme.reset + (lines.length > 1 ? '' : suffix) + extra));
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        const isLast = i === lines.length - 1;
        out.push(row(depth + 1, path, false, '  '.repeat(depth + 1) + theme.syn.str + JSON.stringify(line) + theme.reset + (isLast ? suffix : '')));
      }
    } else {
      out.push(row(depth, path, false, baseIndent + prefix + theme.syn.str + JSON.stringify(s) + theme.reset + suffix + extra));
    }
    return;
  }
  if (ty === 'number') {
    out.push(row(depth, path, false, baseIndent + prefix + theme.syn.num + String(v) + theme.reset + suffix));
    return;
  }
  if (ty === 'boolean') {
    out.push(row(depth, path, false, baseIndent + prefix + theme.syn.bool + String(v) + theme.reset + suffix));
    return;
  }
  if (Array.isArray(v)) {
    if (collapsed.has(path)) {
      out.push(row(depth, path, true, baseIndent + prefix + theme.syn.punct + `[ ${v.length} items ]` + theme.reset + suffix, true));
      return;
    }
    if (v.length === 0) {
      out.push(row(depth, path, true, baseIndent + prefix + theme.syn.punct + '[]' + theme.reset + suffix, false));
      return;
    }
    out.push(row(depth, path, true, baseIndent + prefix + theme.syn.punct + '[' + theme.reset, false));
    v.forEach((child, i) => {
      walk(child, `${path}[${i}]`, depth + 1, collapsed, out, '', i === v.length - 1 ? '' : theme.syn.punct + ',' + theme.reset);
    });
    out.push(row(depth, path + '#close', false, baseIndent + theme.syn.punct + ']' + theme.reset + suffix));
    return;
  }
  if (ty === 'object') {
    const keys = Object.keys(v);
    if (collapsed.has(path)) {
      out.push(row(depth, path, true, baseIndent + prefix + theme.syn.punct + `{ ${keys.length} keys }` + theme.reset + suffix, true));
      return;
    }
    if (keys.length === 0) {
      out.push(row(depth, path, true, baseIndent + prefix + theme.syn.punct + '{}' + theme.reset + suffix, false));
      return;
    }
    out.push(row(depth, path, true, baseIndent + prefix + theme.syn.punct + '{' + theme.reset, false));
    keys.forEach((k, i) => {
      const childPath = `${path}.${k}`;
      const keyStr = theme.syn.key + JSON.stringify(k) + theme.reset + theme.syn.punct + ': ' + theme.reset;
      walk(v[k], childPath, depth + 1, collapsed, out, keyStr, i === keys.length - 1 ? '' : theme.syn.punct + ',' + theme.reset);
    });
    out.push(row(depth, path + '#close', false, baseIndent + theme.syn.punct + '}' + theme.reset + suffix));
    return;
  }
  out.push(row(depth, path, false, baseIndent + prefix + String(v) + suffix));
}

function row(depth, path, canCollapse, text, isCollapsed = false) {
  return { depth, path, canCollapse, text, isCollapsed };
}

export function searchRows(rows, q) {
  if (!q) return [];
  const lc = q.toLowerCase();
  const matches = [];
  for (let i = 0; i < rows.length; i++) {
    const stripped = rows[i].text.replace(/\x1b\[[0-9;]*m/g, '').toLowerCase();
    if (stripped.includes(lc)) matches.push(i);
  }
  return matches;
}

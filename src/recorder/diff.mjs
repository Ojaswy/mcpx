// structuralDiff: path-based added/removed/changed list.
// lineDiff: LCS-based line-level diff for pretty-printed JSON.

export function structuralDiff(a, b, path = '$') {
  const out = [];
  if (Object.is(a, b)) return out;
  const ta = type(a), tb = type(b);
  if (ta !== tb) {
    out.push({ path, kind: 'changed', from: a, to: b });
    return out;
  }
  if (ta === 'array') {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
      if (i >= a.length) out.push({ path: `${path}[${i}]`, kind: 'added', to: b[i] });
      else if (i >= b.length) out.push({ path: `${path}[${i}]`, kind: 'removed', from: a[i] });
      else out.push(...structuralDiff(a[i], b[i], `${path}[${i}]`));
    }
    return out;
  }
  if (ta === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of [...keys].sort()) {
      if (!(k in a)) out.push({ path: `${path}.${k}`, kind: 'added', to: b[k] });
      else if (!(k in b)) out.push({ path: `${path}.${k}`, kind: 'removed', from: a[k] });
      else out.push(...structuralDiff(a[k], b[k], `${path}.${k}`));
    }
    return out;
  }
  if (a !== b) out.push({ path, kind: 'changed', from: a, to: b });
  return out;
}

function type(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

// Returns an array of ops: ['eq', s] | ['add', s] | ['del', s].
export function lineDiff(aText, bText) {
  const a = String(aText).split(/\n/);
  const b = String(bText).split(/\n/);
  const m = a.length, n = b.length;
  // DP table
  const dp = new Array(m + 1);
  for (let i = 0; i <= m; i++) {
    dp[i] = new Int32Array(n + 1);
  }
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { ops.push(['eq', a[i]]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push(['del', a[i]]); i++; }
    else { ops.push(['add', b[j]]); j++; }
  }
  while (i < m) { ops.push(['del', a[i++]]); }
  while (j < n) { ops.push(['add', b[j++]]); }
  return ops;
}

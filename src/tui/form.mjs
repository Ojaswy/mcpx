// Form derived from an MCP tool's inputSchema. Native types: string, integer,
// number, boolean, enum, array<string>. Anything else falls through to a raw
// JSON editor for that field.

export class Form {
  constructor(schema) {
    this.schema = schema || { type: 'object', properties: {} };
    this.fields = [];
    this.values = {};
    this.errors = {};
    this.active = 0;
    this._build();
  }

  _build() {
    const props = this.schema.properties || {};
    const required = new Set(this.schema.required || []);
    const order = Object.keys(props);
    for (const name of order) {
      const sub = props[name] || {};
      const f = {
        name,
        required: required.has(name),
        schema: sub,
        type: detectType(sub),
        cursor: 0,
      };
      if (sub.default !== undefined) this.values[name] = sub.default;
      else if (f.type === 'boolean') this.values[name] = false;
      else if (f.type === 'array<string>') this.values[name] = [];
      else if (f.type === 'object' || f.type === 'json') this.values[name] = '';
      else this.values[name] = '';
      this.fields.push(f);
    }
  }

  current() { return this.fields[this.active]; }
  setActive(i) { if (i >= 0 && i < this.fields.length) this.active = i; }
  next() { this.active = Math.min(this.fields.length - 1, this.active + 1); }
  prev() { this.active = Math.max(0, this.active - 1); }

  toArguments() {
    const out = {};
    for (const f of this.fields) {
      const v = this.values[f.name];
      if (v === '' && !f.required) continue;
      if (f.type === 'integer') {
        const n = parseInt(v, 10);
        if (Number.isFinite(n)) out[f.name] = n;
      } else if (f.type === 'number') {
        const n = parseFloat(v);
        if (Number.isFinite(n)) out[f.name] = n;
      } else if (f.type === 'boolean') {
        out[f.name] = !!v;
      } else if (f.type === 'enum') {
        out[f.name] = v || f.schema.enum[0];
      } else if (f.type === 'array<string>') {
        out[f.name] = Array.isArray(v) ? v : String(v).split(',').map(s => s.trim()).filter(Boolean);
      } else if (f.type === 'object' || f.type === 'json') {
        if (v && String(v).trim()) {
          try { out[f.name] = JSON.parse(v); } catch {}
        }
      } else {
        out[f.name] = v;
      }
    }
    return out;
  }

  validate() {
    const errs = {};
    for (const f of this.fields) {
      const v = this.values[f.name];
      const empty = v === '' || v === undefined || (Array.isArray(v) && v.length === 0);
      if (f.required && empty) { errs[f.name] = 'required'; continue; }
      if (empty) continue;
      if (f.type === 'integer' && !/^-?\d+$/.test(String(v))) { errs[f.name] = 'must be an integer'; continue; }
      if (f.type === 'number' && !/^-?\d+(\.\d+)?$/.test(String(v))) { errs[f.name] = 'must be a number'; continue; }
      if (f.schema.minimum !== undefined && Number(v) < f.schema.minimum) { errs[f.name] = `must be ≥ ${f.schema.minimum}`; continue; }
      if (f.schema.maximum !== undefined && Number(v) > f.schema.maximum) { errs[f.name] = `must be ≤ ${f.schema.maximum}`; continue; }
      if (f.schema.minLength !== undefined && String(v).length < f.schema.minLength) { errs[f.name] = `must be ≥ ${f.schema.minLength} chars`; continue; }
      if (f.type === 'enum' && f.schema.enum && !f.schema.enum.includes(v)) { errs[f.name] = `must be one of ${f.schema.enum.join(', ')}`; continue; }
      if ((f.type === 'object' || f.type === 'json') && v) {
        try { JSON.parse(v); } catch (e) { errs[f.name] = 'invalid JSON'; }
      }
    }
    this.errors = errs;
    return Object.keys(errs).length === 0;
  }

  handleKey(ev) {
    const f = this.current();
    if (!f) return false;
    if (ev.name === 'tab' || ev.name === 'down') { this.next(); return true; }
    if (ev.name === 'up') { this.prev(); return true; }
    if (f.type === 'boolean') {
      if (ev.name === ' ' || ev.name === 'space') { this.values[f.name] = !this.values[f.name]; return true; }
      if (ev.raw === ' ') { this.values[f.name] = !this.values[f.name]; return true; }
      if (ev.name === 't' || ev.name === 'y') { this.values[f.name] = true; return true; }
      if (ev.name === 'f' || ev.name === 'n') { this.values[f.name] = false; return true; }
      return false;
    }
    if (f.type === 'enum') {
      if (ev.name === 'left' || ev.name === 'right') {
        const opts = f.schema.enum || [];
        const cur = this.values[f.name] || opts[0];
        const idx = Math.max(0, opts.indexOf(cur));
        const next = ev.name === 'right' ? (idx + 1) % opts.length : (idx - 1 + opts.length) % opts.length;
        this.values[f.name] = opts[next];
        return true;
      }
      return false;
    }
    const cur = String(this.values[f.name] ?? '');
    if (ev.name === 'backspace') {
      if (f.cursor > 0) {
        this.values[f.name] = cur.slice(0, f.cursor - 1) + cur.slice(f.cursor);
        f.cursor--;
      }
      return true;
    }
    if (ev.name === 'left')  { f.cursor = Math.max(0, f.cursor - 1); return true; }
    if (ev.name === 'right') { f.cursor = Math.min(cur.length, f.cursor + 1); return true; }
    if (ev.name === 'home')  { f.cursor = 0; return true; }
    if (ev.name === 'end')   { f.cursor = cur.length; return true; }
    if (ev.name === 'delete') {
      this.values[f.name] = cur.slice(0, f.cursor) + cur.slice(f.cursor + 1);
      return true;
    }
    if (ev.ctrl && ev.name === 'u') {
      this.values[f.name] = cur.slice(f.cursor);
      f.cursor = 0;
      return true;
    }
    if (ev.raw && ev.raw.length === 1 && ev.raw >= ' ' && ev.raw < '\x7f') {
      this.values[f.name] = cur.slice(0, f.cursor) + ev.raw + cur.slice(f.cursor);
      f.cursor++;
      return true;
    }
    return false;
  }
}

function detectType(sub) {
  if (sub.enum) return 'enum';
  const t = sub.type;
  if (t === 'integer') return 'integer';
  if (t === 'number')  return 'number';
  if (t === 'boolean') return 'boolean';
  if (t === 'array' && sub.items && sub.items.type === 'string') return 'array<string>';
  if (t === 'object') return 'object';
  if (t === 'string') return 'string';
  return 'json';
}

// Double-buffered ANSI screen + raw-mode input. The diff-on-flush trick is
// what keeps redraws flicker-free.

import { stdout, stdin, exit } from 'node:process';
import { EventEmitter } from 'node:events';

// ---------- ANSI ----------
const ESC = '\x1b';
const CSI = ESC + '[';

export const ansi = {
  reset:        CSI + '0m',
  bold:         CSI + '1m',
  dim:          CSI + '2m',
  italic:       CSI + '3m',
  underline:    CSI + '4m',
  inverse:      CSI + '7m',
  hideCursor:   CSI + '?25l',
  showCursor:   CSI + '?25h',
  clearScreen:  CSI + '2J' + CSI + 'H',
  altBuffer:    CSI + '?1049h',
  mainBuffer:   CSI + '?1049l',
  saveCursor:   CSI + 's',
  restoreCursor:CSI + 'u',
  moveTo:       (r, c) => `${CSI}${r};${c}H`,
  fg256:        n => `${CSI}38;5;${n}m`,
  bg256:        n => `${CSI}48;5;${n}m`,
  fgRgb:        (r, g, b) => `${CSI}38;2;${r};${g};${b}m`,
  bgRgb:        (r, g, b) => `${CSI}48;2;${r};${g};${b}m`,
  default:      CSI + '39m' + CSI + '49m',
};

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;
export function stripAnsi(s) { return String(s).replace(ANSI_RE, ''); }

// Approximate; we keep the UI mostly ASCII so the CJK path rarely runs.
export function visibleWidth(s) {
  const stripped = stripAnsi(s);
  let w = 0;
  for (const ch of stripped) {
    const code = ch.codePointAt(0);
    if (code < 0x20) continue;
    // crude wide check
    if (code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0x303e) ||
        (code >= 0x3041 && code <= 0x33ff) || (code >= 0x3400 && code <= 0x4dbf) ||
        (code >= 0x4e00 && code <= 0x9fff) || (code >= 0xa000 && code <= 0xa4cf) ||
        (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6))) w += 2;
    else w += 1;
  }
  return w;
}

export function truncate(s, n, ellipsis = '…') {
  if (visibleWidth(s) <= n) return s;
  // Fast path: ASCII
  const stripped = stripAnsi(s);
  if (stripped.length === s.length) {
    if (n <= 0) return '';
    return stripped.slice(0, Math.max(0, n - ellipsis.length)) + ellipsis;
  }
  // Slow path: walk
  let out = '', w = 0;
  for (const ch of s) {
    const ww = visibleWidth(ch);
    if (w + ww > n - ellipsis.length) break;
    out += ch; w += ww;
  }
  return out + ellipsis;
}

export function pad(s, n, align = 'left', filler = ' ') {
  const w = visibleWidth(s);
  if (w >= n) return truncate(s, n);
  const fill = filler.repeat(n - w);
  if (align === 'right') return fill + s;
  if (align === 'center') {
    const lp = Math.floor((n - w) / 2);
    return ' '.repeat(lp) + s + ' '.repeat(n - w - lp);
  }
  return s + fill;
}

// Box-drawing
export const box = {
  h: '─', v: '│',
  tl: '╭', tr: '╮', bl: '╰', br: '╯',
  hMid: '┴', vMid: '├',
  cross: '┼',
};

// ---------- Screen ----------
export class Screen {
  constructor() {
    this.cols = stdout.columns || 80;
    this.rows = stdout.rows || 24;
    this._allocate();
    this._lastSig = null;
    this._dirtyAll = true;
    this._titleBuf = '';
  }

  _allocate() {
    const n = this.cols * this.rows;
    this.cur = new Array(n);
    this.prev = new Array(n);
    for (let i = 0; i < n; i++) {
      this.cur[i] = { ch: ' ', sgr: '' };
      this.prev[i] = { ch: '\0', sgr: '\0' };
    }
  }

  resize() {
    const nc = stdout.columns || 80;
    const nr = stdout.rows || 24;
    if (nc === this.cols && nr === this.rows) return false;
    this.cols = nc; this.rows = nr;
    this._allocate();
    this._dirtyAll = true;
    return true;
  }

  clear(sgr = '') {
    const n = this.cols * this.rows;
    for (let i = 0; i < n; i++) {
      this.cur[i].ch = ' ';
      this.cur[i].sgr = sgr;
    }
  }

  putCell(row, col, ch, sgr = '') {
    if (row < 0 || row >= this.rows || col < 0 || col >= this.cols) return;
    if (ch.length === 0) ch = ' ';
    const cell = this.cur[row * this.cols + col];
    cell.ch = ch.length > 1 ? ch[0] : ch;
    cell.sgr = sgr;
  }

  // ANSI escapes embedded in `text` are folded into the per-cell SGR so they
  // survive truncation at the right edge.
  putText(row, col, text, sgr = '') {
    if (row < 0 || row >= this.rows) return col;
    let c = col;
    let curSgr = sgr;
    let i = 0;
    while (i < text.length && c < this.cols) {
      const ch = text[i];
      if (ch === '\x1b' && text[i + 1] === '[') {
        const start = i;
        i += 2;
        while (i < text.length && !/[A-Za-z]/.test(text[i])) i++;
        i++;
        const seq = text.slice(start, i);
        curSgr = seq === ansi.reset ? '' : curSgr + seq;
        continue;
      }
      if (ch === '\n') { i++; continue; }
      if (c >= 0) this.putCell(row, c, ch, curSgr);
      c += 1;
      i += 1;
    }
    return c;
  }

  fill(row, col, w, h, ch = ' ', sgr = '') {
    for (let r = row; r < row + h; r++) {
      for (let cc = col; cc < col + w; cc++) {
        this.putCell(r, cc, ch, sgr);
      }
    }
  }

  drawBox(row, col, w, h, sgr = '') {
    if (w < 2 || h < 2) return;
    for (let cc = col + 1; cc < col + w - 1; cc++) {
      this.putCell(row, cc, box.h, sgr);
      this.putCell(row + h - 1, cc, box.h, sgr);
    }
    for (let r = row + 1; r < row + h - 1; r++) {
      this.putCell(r, col, box.v, sgr);
      this.putCell(r, col + w - 1, box.v, sgr);
    }
    this.putCell(row, col, box.tl, sgr);
    this.putCell(row, col + w - 1, box.tr, sgr);
    this.putCell(row + h - 1, col, box.bl, sgr);
    this.putCell(row + h - 1, col + w - 1, box.br, sgr);
  }

  flush() {
    let out = '';
    let lastRow = -1, lastCol = -1, lastSgr = null;
    if (this._dirtyAll) {
      out += ansi.clearScreen;
      this._dirtyAll = false;
      for (let i = 0; i < this.prev.length; i++) {
        this.prev[i].ch = '\0';
        this.prev[i].sgr = '\0';
      }
    }
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const idx = r * this.cols + c;
        const cur = this.cur[idx];
        const prv = this.prev[idx];
        if (cur.ch === prv.ch && cur.sgr === prv.sgr) continue;
        if (lastRow !== r || lastCol !== c) {
          out += ansi.moveTo(r + 1, c + 1);
        }
        if (cur.sgr !== lastSgr) {
          out += ansi.reset;
          if (cur.sgr) out += cur.sgr;
          lastSgr = cur.sgr;
        }
        out += cur.ch;
        prv.ch = cur.ch; prv.sgr = cur.sgr;
        lastRow = r; lastCol = c + 1;
      }
    }
    if (out) {
      out += ansi.reset;
      stdout.write(out);
    }
  }

  setTitle(t) {
    if (t === this._titleBuf) return;
    this._titleBuf = t;
    stdout.write(`${ESC}]0;${t}\x07`);
  }
}

// ---------- Input ----------
// Emits { name, ctrl, alt, shift, raw }. `name` is one of a-z, digits, or
// 'enter' | 'tab' | 'backspace' | 'esc' | 'up' | 'down' | 'left' | 'right' |
// 'home' | 'end' | 'pgup' | 'pgdn' | 'delete' | 'insert' | 'f1'..'f12'.
export class Input extends EventEmitter {
  constructor() {
    super();
    this._buf = '';
    this._onData = this._onData.bind(this);
  }

  start() {
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    stdin.on('data', this._onData);
  }

  stop() {
    stdin.off('data', this._onData);
    if (stdin.isTTY) stdin.setRawMode(false);
    stdin.pause();
  }

  _onData(chunk) {
    this._buf += chunk;
    while (this._buf.length) {
      const consumed = this._parseOne(this._buf);
      if (consumed === 0) break;
      this._buf = this._buf.slice(consumed);
    }
  }

  _emit(ev) { this.emit('key', ev); }

  _parseOne(s) {
    if (s[0] === '\x1b') {
      if (s.length === 1) {
        this._emit({ name: 'esc', ctrl: false, alt: false, shift: false, raw: '\x1b' });
        return 1;
      }
      if (s[1] === '[') {
        let i = 2, params = '';
        while (i < s.length && /[\d;?]/.test(s[i])) { params += s[i]; i++; }
        if (i >= s.length) return 0;
        const ev = parseCSI(params, s[i], s.slice(0, i + 1));
        if (ev) this._emit(ev);
        return i + 1;
      }
      if (s[1] === 'O') {
        if (s.length < 3) return 0;
        const map = { P: 'f1', Q: 'f2', R: 'f3', S: 'f4' };
        const n = map[s[2]];
        if (n) this._emit({ name: n, ctrl: false, alt: false, shift: false, raw: s.slice(0, 3) });
        return 3;
      }
      // Alt-<key>: consume the ESC and let the next char fall through.
      return 1;
    }
    const ch = s[0];
    const code = ch.charCodeAt(0);
    if (code === 0x0d || code === 0x0a) {
      this._emit({ name: 'enter', ctrl: false, alt: false, shift: false, raw: ch });
      return 1;
    }
    if (code === 0x09) { this._emit({ name: 'tab', ctrl: false, alt: false, shift: false, raw: ch }); return 1; }
    if (code === 0x7f || code === 0x08) { this._emit({ name: 'backspace', ctrl: false, alt: false, shift: false, raw: ch }); return 1; }
    if (code < 0x20) {
      const letter = String.fromCharCode(code + 96);
      this._emit({ name: letter, ctrl: true, alt: false, shift: false, raw: ch });
      return 1;
    }
    this._emit({ name: ch, ctrl: false, alt: false, shift: false, raw: ch });
    return 1;
  }
}

function parseCSI(params, final, raw) {
  const simple = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end' };
  if (simple[final] && !params) {
    return { name: simple[final], ctrl: false, alt: false, shift: false, raw };
  }
  if (final === '~') {
    const n = parseInt(params, 10);
    const map = {
      1: 'home', 2: 'insert', 3: 'delete', 4: 'end',
      5: 'pgup', 6: 'pgdn', 7: 'home', 8: 'end',
      11: 'f1', 12: 'f2', 13: 'f3', 14: 'f4', 15: 'f5',
      17: 'f6', 18: 'f7', 19: 'f8', 20: 'f9', 21: 'f10',
      23: 'f11', 24: 'f12',
    };
    if (map[n]) return { name: map[n], ctrl: false, alt: false, shift: false, raw };
  }
  // CSI 1;5A → Ctrl-Up, etc.
  if (simple[final] && params.includes(';')) {
    const parts = params.split(';');
    const mod = parseInt(parts[1] || '1', 10) - 1;
    return {
      name: simple[final],
      shift: !!(mod & 1),
      alt:   !!(mod & 2),
      ctrl:  !!(mod & 4),
      raw,
    };
  }
  return null;
}

// ---------- Lifecycle ----------
export function setupTerminal() {
  stdout.write(ansi.altBuffer + ansi.hideCursor + ansi.clearScreen);
}

export function teardownTerminal() {
  stdout.write(ansi.showCursor + ansi.mainBuffer + ansi.reset);
}

export function installCleanup(handler) {
  const cleanup = (code) => {
    try { handler && handler(); } catch {}
    teardownTerminal();
    process.removeAllListeners('exit');
    if (typeof code === 'number') exit(code);
    else exit(0);
  };
  process.on('SIGINT', () => cleanup(130));
  process.on('SIGTERM', () => cleanup(143));
  process.on('uncaughtException', (e) => {
    teardownTerminal();
    console.error('mcpx crashed:', e && e.stack || e);
    exit(1);
  });
}

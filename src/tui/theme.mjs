import { ansi } from './tty.mjs';

const PALETTE = {
  bg:       [16, 18, 24],
  panel:    [22, 25, 33],
  border:   [60, 66, 82],
  borderLo: [40, 44, 56],
  text:     [220, 224, 232],
  textDim:  [140, 148, 168],
  textMute: [90, 96, 112],
  accent:   [120, 200, 220],
  accent2:  [200, 160, 240],
  ok:       [160, 220, 160],
  warn:     [240, 200, 120],
  err:      [240, 130, 140],
  selBg:    [40, 60, 90],
  selFg:    [220, 240, 255],
  highlight:[60, 80, 120],
};

function rgb(c, kind = 'fg') {
  const [r, g, b] = c;
  return kind === 'fg' ? ansi.fgRgb(r, g, b) : ansi.bgRgb(r, g, b);
}

export const theme = {
  // base
  text:     rgb(PALETTE.text),
  dim:      rgb(PALETTE.textDim),
  mute:     rgb(PALETTE.textMute),
  border:   rgb(PALETTE.border),
  borderLo: rgb(PALETTE.borderLo),
  accent:   rgb(PALETTE.accent) + ansi.bold,
  accentSoft: rgb(PALETTE.accent),
  accent2:  rgb(PALETTE.accent2),
  ok:       rgb(PALETTE.ok),
  warn:     rgb(PALETTE.warn),
  err:      rgb(PALETTE.err),

  // backgrounds
  panelBg:  rgb(PALETTE.panel, 'bg'),
  selected: rgb(PALETTE.selBg, 'bg') + rgb(PALETTE.selFg),
  highlight:rgb(PALETTE.highlight, 'bg'),

  // composites
  title:    rgb(PALETTE.accent) + ansi.bold,
  badge:    (kind) => {
    const c = PALETTE[kind] || PALETTE.accent;
    return rgb(c) + ansi.bold;
  },
  status:   rgb(PALETTE.textDim),
  statusKey: rgb(PALETTE.accent) + ansi.bold,

  // syntax (for JSON)
  syn: {
    key:    rgb(PALETTE.accent),
    str:    rgb(PALETTE.ok),
    num:    rgb(PALETTE.accent2),
    bool:   rgb(PALETTE.warn),
    null:   rgb(PALETTE.textMute),
    punct:  rgb(PALETTE.textDim),
  },

  // Diff
  diff: {
    added:   ansi.bgRgb(20, 50, 30) + rgb(PALETTE.ok),
    removed: ansi.bgRgb(60, 25, 30) + rgb(PALETTE.err),
    context: rgb(PALETTE.textDim),
  },

  reset: ansi.reset,
};

export function paint(s, ...styles) {
  return styles.join('') + s + ansi.reset;
}

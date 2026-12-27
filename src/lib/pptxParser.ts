'use client';

import { extractZipCentralDirectoryEntries, parseZipEocdMeta, type ZipCentralDirEntry } from './fileValidation';

export interface PptxTextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  fontSizePt?: number;
  colorHex?: string;
}

export interface PptxParagraph {
  align: 'left' | 'center' | 'right';
  bullet?: string;
  level: number;
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  runs: PptxTextRun[];
}

export interface PptxShapeElement {
  kind: 'shape';
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  rotationDeg?: number;
  shapeGeom?: 'rect' | 'roundRect' | 'ellipse' | 'line';
  flipH?: boolean;
  flipV?: boolean;
  arrowStart?: boolean;
  arrowEnd?: boolean;
  verticalAlign?: 'top' | 'middle' | 'bottom';
  fillHex?: string;
  fillGradientCss?: string;
  strokeHex?: string;
  strokeWidthPt?: number;
  paddingPct?: { l: number; t: number; r: number; b: number };
  paragraphs: PptxParagraph[];
}

export interface PptxImageElement {
  kind: 'image';
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  rotationDeg?: number;
  stretchFill?: boolean;
  src: string;
}

export interface PptxTableCell {
  text: string;
  fillHex?: string;
  textColorHex?: string;
  bold?: boolean;
  align?: 'left' | 'center' | 'right';
}

export interface PptxTableElement {
  kind: 'table';
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  colWidthsPct?: number[];
  firstRowBold?: boolean;
  rows: PptxTableCell[][];
}

export type PptxSlideElement = PptxShapeElement | PptxImageElement | PptxTableElement;

export interface PptxSlideData {
  slideNumber: number;
  backgroundHex?: string;
  backgroundGradientCss?: string;
  backgroundImageUrl?: string;
  isDarkBackground?: boolean;
  elements: PptxSlideElement[];
  notesText?: string;
  plainText: string;
}

export interface PptxPresentationData {
  aspectRatio: number;
  slideWidthPt: number;
  slideHeightPt: number;
  slides: PptxSlideData[];
  dispose: () => void;
}

interface CoordSpace {
  x: number;
  y: number;
  w: number;
  h: number;
  chX: number;
  chY: number;
  chW: number;
  chH: number;
}

interface BoxMetrics {
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  rotationDeg?: number;
  flipH?: boolean;
  flipV?: boolean;
}

interface RelsInfo {
  byId: Record<string, string>;
  byType: Record<string, string[]>;
}

interface LevelStyleDefaults {
  fontSizePt?: number;
  bold?: boolean;
  italic?: boolean;
  colorHex?: string;
  align?: 'left' | 'center' | 'right';
  bullet?: string;
  noBullet?: boolean;
}

interface PlaceholderTemplate {
  type?: string;
  idx?: string;
  spPr?: Element | null;
  style?: Element | null;
  txBody?: Element | null;
  levels: Record<number, LevelStyleDefaults>;
  bodyAnchor?: 'top' | 'middle' | 'bottom';
  fontScale?: number;
}

interface ThemeData {
  schemeColors: Record<string, string>;
}

interface MasterData {
  themePath?: string;
  schemeColors: Record<string, string>;
  clrMap: Record<string, string>;
  bgEl: Element | null;
  rels: RelsInfo;
  placeholdersByType: Map<string, PlaceholderTemplate>;
  placeholdersByIdx: Map<string, PlaceholderTemplate>;
  titleLevels: Record<number, LevelStyleDefaults>;
  bodyLevels: Record<number, LevelStyleDefaults>;
  otherLevels: Record<number, LevelStyleDefaults>;
  staticNodes: Element[];
}

interface LayoutData {
  masterPath?: string;
  bgEl: Element | null;
  clrMapOverride: Record<string, string> | null;
  rels: RelsInfo;
  placeholdersByType: Map<string, PlaceholderTemplate>;
  placeholdersByIdx: Map<string, PlaceholderTemplate>;
  staticNodes: Element[];
}

const MAX_SLIDES = 120;
const MAX_XML_ENTRY_BYTES = 3 * 1024 * 1024;
const MAX_MEDIA_ENTRY_BYTES = 14 * 1024 * 1024;

const PRESET_COLORS: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  gray: '#808080',
  grey: '#808080',
  dkGray: '#404040',
  ltGray: '#c0c0c0',
  silver: '#c0c0c0',
  navy: '#000080',
  teal: '#008080',
  purple: '#800080',
  orange: '#ffa500',
};

function normalizeZipEntryPath(raw: string): string {
  return (raw || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function resolveRelativeZipPath(baseFile: string, target: string): string {
  const cleanTarget = normalizeZipEntryPath(target);
  if (!cleanTarget) return '';
  if (target.startsWith('/')) return cleanTarget;
  const baseParts = normalizeZipEntryPath(baseFile).split('/');
  baseParts.pop();
  if (baseParts[baseParts.length - 1] === '_rels') {
    baseParts.pop();
  }
  const relParts = cleanTarget.split('/');
  const resolved = [...baseParts];
  for (const part of relParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join('/');
}

function relsPathForXml(xmlPath: string): string {
  const norm = normalizeZipEntryPath(xmlPath);
  const slashIdx = norm.lastIndexOf('/');
  return slashIdx >= 0
    ? `${norm.slice(0, slashIdx)}/_rels/${norm.slice(slashIdx + 1)}.rels`
    : `_rels/${norm}.rels`;
}

async function extractZipEntryBytes(
  zipBytes: Uint8Array,
  entry: ZipCentralDirEntry,
  maxBytes: number
): Promise<Uint8Array | null> {
  if (entry.uncompressedSize > maxBytes || entry.compressedSize > maxBytes) {
    return null;
  }
  const lfhOff = entry.localHeaderOffset;
  if (lfhOff < 0 || lfhOff + 30 > zipBytes.length) return null;
  if (
    zipBytes[lfhOff] !== 0x50 ||
    zipBytes[lfhOff + 1] !== 0x4b ||
    zipBytes[lfhOff + 2] !== 0x03 ||
    zipBytes[lfhOff + 3] !== 0x04
  ) {
    return null;
  }
  const fnLen = zipBytes[lfhOff + 26] | (zipBytes[lfhOff + 27] << 8);
  const exLen = zipBytes[lfhOff + 28] | (zipBytes[lfhOff + 29] << 8);
  const dataStart = lfhOff + 30 + fnLen + exLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > zipBytes.length) return null;

  const compressed = zipBytes.subarray(dataStart, dataEnd);
  if (entry.method === 0) {
    return compressed;
  }
  if (entry.method === 8 && typeof DecompressionStream !== 'undefined') {
    try {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      const reader = ds.readable.getReader();
      const copyBuf = new Uint8Array(compressed.byteLength);
      copyBuf.set(compressed);
      const writePromise = writer.write(copyBuf).then(() => writer.close());
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            await writePromise.catch(() => {});
            return null;
          }
          chunks.push(value);
        }
      }
      await writePromise;
      const out = new Uint8Array(total);
      let pos = 0;
      for (const c of chunks) {
        out.set(c, pos);
        pos += c.byteLength;
      }
      return out;
    } catch {
      return null;
    }
  }
  return null;
}

function getElementsByLocalName(root: Element | Document, localName: string): Element[] {
  const result: Element[] = [];
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.localName === localName) {
      result.push(el);
    }
  }
  return result;
}

function getDirectChildByLocalName(parent: Element | null | undefined, localName: string): Element | null {
  if (!parent) return null;
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.localName === localName) return child;
  }
  return null;
}

function getDirectChildrenByLocalName(parent: Element | null | undefined, localName: string): Element[] {
  if (!parent) return [];
  const res: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.localName === localName) res.push(child);
  }
  return res;
}

function parseRelsInfo(xmlStr: string | null, relsFilePath: string): RelsInfo {
  const info: RelsInfo = { byId: {}, byType: {} };
  if (!xmlStr) return info;
  const doc = new DOMParser().parseFromString(xmlStr, 'application/xml');
  const rels = getElementsByLocalName(doc, 'Relationship');
  for (const rel of rels) {
    const id = rel.getAttribute('Id') || '';
    const target = rel.getAttribute('Target') || '';
    const type = (rel.getAttribute('Type') || '').toLowerCase();
    const targetMode = (rel.getAttribute('TargetMode') || '').toLowerCase();
    if (id && target && targetMode !== 'external') {
      const resolved = resolveRelativeZipPath(relsFilePath, target);
      info.byId[id] = resolved;
      const typeShort = type.includes('/') ? type.slice(type.lastIndexOf('/') + 1) : type;
      if (typeShort) {
        if (!info.byType[typeShort]) info.byType[typeShort] = [];
        info.byType[typeShort].push(resolved);
      }
    }
  }
  return info;
}

function mimeForImagePath(path: string): string | null {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return null;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return [r, g, b];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clampByte(r), clampByte(g), clampByte(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  );
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = l * 255;
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    hue2rgb(p, q, h + 1 / 3) * 255,
    hue2rgb(p, q, h) * 255,
    hue2rgb(p, q, h - 1 / 3) * 255,
  ];
}

function applyColorTransforms(baseHex: string, clrEl: Element): string {
  let [r, g, b] = hexToRgb(baseHex);
  let alpha = 1;

  for (let i = 0; i < clrEl.children.length; i++) {
    const mod = clrEl.children[i];
    const valNum = Number(mod.getAttribute('val') || '0');
    if (!Number.isFinite(valNum)) continue;
    const f = valNum / 100000;
    if (mod.localName === 'tint') {
      r = r * f + 255 * (1 - f);
      g = g * f + 255 * (1 - f);
      b = b * f + 255 * (1 - f);
    } else if (mod.localName === 'shade') {
      r = r * f;
      g = g * f;
      b = b * f;
    } else if (mod.localName === 'lumMod') {
      const [h, s, l] = rgbToHsl(r, g, b);
      const nextL = Math.max(0, Math.min(1, l * f));
      [r, g, b] = hslToRgb(h, s, nextL);
    } else if (mod.localName === 'lumOff') {
      const [h, s, l] = rgbToHsl(r, g, b);
      const nextL = Math.max(0, Math.min(1, l + f));
      [r, g, b] = hslToRgb(h, s, nextL);
    } else if (mod.localName === 'satMod') {
      const [h, s, l] = rgbToHsl(r, g, b);
      const nextS = Math.max(0, Math.min(1, s * f));
      [r, g, b] = hslToRgb(h, nextS, l);
    } else if (mod.localName === 'alpha') {
      alpha = Math.max(0.05, Math.min(1, f));
    }
  }

  if (alpha < 0.99) {
    return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha.toFixed(2)})`;
  }
  return rgbToHex(r, g, b);
}

function estimateColorLuminance(colorCss?: string): number | null {
  if (!colorCss) return null;
  if (colorCss.startsWith('#') && colorCss.length === 7) {
    const [r, g, b] = hexToRgb(colorCss);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }
  const rgbaMatch = colorCss.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (rgbaMatch) {
    const r = Number(rgbaMatch[1]);
    const g = Number(rgbaMatch[2]);
    const b = Number(rgbaMatch[3]);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }
  return null;
}

function resolveColorNode(
  node: Element | null | undefined,
  schemeColors: Record<string, string>,
  clrMap: Record<string, string>,
  phClrOverride?: string
): string | undefined {
  if (!node) return undefined;
  const srgb = getDirectChildByLocalName(node, 'srgbClr');
  if (srgb) {
    const val = srgb.getAttribute('val');
    if (val && /^[0-9a-fA-F]{6}$/.test(val)) {
      return applyColorTransforms(`#${val.toLowerCase()}`, srgb);
    }
  }
  const scheme = getDirectChildByLocalName(node, 'schemeClr');
  if (scheme) {
    const rawVal = scheme.getAttribute('val') || '';
    if (rawVal === 'phClr' && phClrOverride) {
      return applyColorTransforms(phClrOverride.startsWith('#') ? phClrOverride : '#4f46e5', scheme);
    }
    const mappedKey = clrMap[rawVal] || rawVal;
    const baseHex = schemeColors[mappedKey] || schemeColors[rawVal];
    if (baseHex) {
      return applyColorTransforms(baseHex, scheme);
    }
  }
  const sys = getDirectChildByLocalName(node, 'sysClr');
  if (sys) {
    const last = sys.getAttribute('lastClr');
    if (last && /^[0-9a-fA-F]{6}$/.test(last)) {
      return applyColorTransforms(`#${last.toLowerCase()}`, sys);
    }
  }
  const prst = getDirectChildByLocalName(node, 'prstClr');
  if (prst) {
    const pVal = prst.getAttribute('val') || '';
    if (PRESET_COLORS[pVal]) {
      return applyColorTransforms(PRESET_COLORS[pVal], prst);
    }
  }
  return undefined;
}

function resolveFillAndGradient(
  fillParent: Element | null | undefined,
  schemeColors: Record<string, string>,
  clrMap: Record<string, string>,
  phClrOverride?: string
): { colorHex?: string; gradientCss?: string; isExplicitNoFill?: boolean } {
  if (!fillParent) return {};
  if (getDirectChildByLocalName(fillParent, 'noFill')) {
    return { isExplicitNoFill: true };
  }
  const solid = getDirectChildByLocalName(fillParent, 'solidFill');
  if (solid) {
    const colorHex = resolveColorNode(solid, schemeColors, clrMap, phClrOverride);
    if (colorHex) return { colorHex };
  }
  const grad = getDirectChildByLocalName(fillParent, 'gradFill');
  if (grad) {
    const gsLst = getDirectChildByLocalName(grad, 'gsLst');
    const stops = getDirectChildrenByLocalName(gsLst, 'gs');
    const parsedStops: Array<{ posPct: number; color: string }> = [];
    for (const st of stops) {
      const pos = Math.max(0, Math.min(100, Number(st.getAttribute('pos') || '0') / 1000));
      const color = resolveColorNode(st, schemeColors, clrMap, phClrOverride);
      if (color) parsedStops.push({ posPct: pos, color });
    }
    parsedStops.sort((a, b) => a.posPct - b.posPct);
    if (parsedStops.length >= 2) {
      const lin = getDirectChildByLocalName(grad, 'lin');
      const angRaw = lin ? Number(lin.getAttribute('ang') || '5400000') : 5400000;
      const cssAngle = Math.round(((angRaw / 60000 + 90) % 360));
      const gradientCss = `linear-gradient(${cssAngle}deg, ${parsedStops
        .map((s) => `${s.color} ${Math.round(s.posPct)}%`)
        .join(', ')})`;
      return {
        colorHex: parsedStops[0].color,
        gradientCss,
      };
    }
    if (parsedStops.length === 1) {
      return { colorHex: parsedStops[0].color };
    }
  }
  return {};
}

function parseColorMapAttrs(el: Element | null | undefined, base: Record<string, string>): Record<string, string> {
  const out = { ...base };
  if (!el) return out;
  for (const key of ['bg1', 'tx1', 'bg2', 'tx2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']) {
    const val = el.getAttribute(key);
    if (val) out[key] = val;
  }
  return out;
}

function parseStyleLevels(
  styleRoot: Element | null | undefined,
  schemeColors: Record<string, string>,
  clrMap: Record<string, string>,
  phClrOverride?: string
): Record<number, LevelStyleDefaults> {
  const out: Record<number, LevelStyleDefaults> = {};
  if (!styleRoot) return out;

  const parseLvlNode = (node: Element | null): LevelStyleDefaults | null => {
    if (!node) return null;
    const algn = node.getAttribute('algn');
    const align: 'left' | 'center' | 'right' | undefined =
      algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : algn === 'l' ? 'left' : undefined;
    const defRPr = getDirectChildByLocalName(node, 'defRPr');
    const szRaw = defRPr ? Number(defRPr.getAttribute('sz') || '0') : 0;
    const fontSizePt = szRaw > 0 ? Math.max(8, Math.min(72, szRaw / 100)) : undefined;
    const colorHex = resolveColorNode(getDirectChildByLocalName(defRPr, 'solidFill') || defRPr, schemeColors, clrMap, phClrOverride);
    const buNone = Boolean(getDirectChildByLocalName(node, 'buNone'));
    const buChar = getDirectChildByLocalName(node, 'buChar')?.getAttribute('char') || undefined;
    const buAuto = Boolean(getDirectChildByLocalName(node, 'buAutoNum'));
    return {
      align,
      fontSizePt,
      bold: defRPr?.getAttribute('b') === '1' ? true : defRPr?.getAttribute('b') === '0' ? false : undefined,
      italic: defRPr?.getAttribute('i') === '1' ? true : defRPr?.getAttribute('i') === '0' ? false : undefined,
      colorHex,
      noBullet: buNone,
      bullet: !buNone ? buChar || (buAuto ? '•' : undefined) : undefined,
    };
  };

  const defP = parseLvlNode(getDirectChildByLocalName(styleRoot, 'defPPr'));
  if (defP) out[-1] = defP;

  for (let lvl = 1; lvl <= 9; lvl++) {
    const lvlNode = getDirectChildByLocalName(styleRoot, `lvl${lvl}pPr`);
    const parsed = parseLvlNode(lvlNode);
    if (parsed) out[lvl - 1] = parsed;
  }
  return out;
}

function getRelEmbedId(el: Element | null | undefined): string {
  if (!el) return '';
  return (
    el.getAttribute('r:embed') ||
    el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'embed') ||
    el.getAttribute('r:id') ||
    el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ||
    ''
  );
}

function extractPlaceholderMeta(node: Element): { isPlaceholder: boolean; type: string; idx: string } {
  const nv =
    getDirectChildByLocalName(node, 'nvSpPr') ||
    getDirectChildByLocalName(node, 'nvPicPr') ||
    getDirectChildByLocalName(node, 'nvGraphicFramePr');
  const nvPr = getDirectChildByLocalName(nv, 'nvPr');
  const ph = getDirectChildByLocalName(nvPr, 'ph');
  if (!ph) return { isPlaceholder: false, type: '', idx: '' };
  return {
    isPlaceholder: true,
    type: (ph.getAttribute('type') || '').trim(),
    idx: (ph.getAttribute('idx') || '').trim(),
  };
}

function normalizePhType(rawType: string): string {
  if (rawType === 'ctrTitle') return 'title';
  if (rawType === 'subTitle') return 'body';
  return rawType;
}

function parseRawXfrm(xfrmParent: Element | null | undefined): {
  x: number;
  y: number;
  cx: number;
  cy: number;
  rotDeg?: number;
  flipH?: boolean;
  flipV?: boolean;
  chX?: number;
  chY?: number;
  chCx?: number;
  chCy?: number;
} | null {
  if (!xfrmParent) return null;
  const xfrm = xfrmParent.localName === 'xfrm' ? xfrmParent : getDirectChildByLocalName(xfrmParent, 'xfrm');
  if (!xfrm) return null;
  const off = getDirectChildByLocalName(xfrm, 'off');
  const ext = getDirectChildByLocalName(xfrm, 'ext');
  if (!off || !ext) return null;
  const x = Number(off.getAttribute('x') || '0');
  const y = Number(off.getAttribute('y') || '0');
  const cx = Number(ext.getAttribute('cx') || '0');
  const cy = Number(ext.getAttribute('cy') || '0');
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || (cx <= 0 && cy <= 0)) return null;

  const rotRaw = Number(xfrm.getAttribute('rot') || '0');
  const rotDeg = Number.isFinite(rotRaw) && rotRaw !== 0 ? rotRaw / 60000 : undefined;
  const flipH = xfrm.getAttribute('flipH') === '1';
  const flipV = xfrm.getAttribute('flipV') === '1';

  const chOff = getDirectChildByLocalName(xfrm, 'chOff');
  const chExt = getDirectChildByLocalName(xfrm, 'chExt');
  const chX = chOff ? Number(chOff.getAttribute('x') || '0') : undefined;
  const chY = chOff ? Number(chOff.getAttribute('y') || '0') : undefined;
  const chCx = chExt ? Number(chExt.getAttribute('cx') || '0') : undefined;
  const chCy = chExt ? Number(chExt.getAttribute('cy') || '0') : undefined;

  return { x, y, cx, cy, rotDeg, flipH, flipV, chX, chY, chCx, chCy };
}

function mapRawToDeckPct(
  raw: { x: number; y: number; cx: number; cy: number; rotDeg?: number; flipH?: boolean; flipV?: boolean },
  space: CoordSpace,
  deckW: number,
  deckH: number
): BoxMetrics {
  const safeChW = space.chW !== 0 ? space.chW : deckW;
  const safeChH = space.chH !== 0 ? space.chH : deckH;
  const worldX = space.x + ((raw.x - space.chX) / safeChW) * space.w;
  const worldY = space.y + ((raw.y - space.chY) / safeChH) * space.h;
  const worldW = (raw.cx / safeChW) * space.w;
  const worldH = (raw.cy / safeChH) * space.h;

  return {
    xPct: Math.max(-8, Math.min(100, (worldX / deckW) * 100)),
    yPct: Math.max(-8, Math.min(100, (worldY / deckH) * 100)),
    wPct: Math.max(0.2, Math.min(115, (worldW / deckW) * 100)),
    hPct: Math.max(0.2, Math.min(115, (worldH / deckH) * 100)),
    rotationDeg: raw.rotDeg,
    flipH: raw.flipH,
    flipV: raw.flipV,
  };
}

export async function parsePptxBlob(blob: Blob): Promise<PptxPresentationData | null> {
  if (!blob || blob.size < 22 || typeof DOMParser === 'undefined') return null;

  const createdBlobUrls: string[] = [];
  const dispose = () => {
    for (const url of createdBlobUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
    createdBlobUrls.length = 0;
  };

  try {
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const tailLen = Math.min(bytes.length, 262144);
    const tail = bytes.subarray(bytes.length - tailLen);
    const eocd = parseZipEocdMeta(tail);
    if (!eocd || eocd.cdSize > 16 * 1024 * 1024) return null;

    const absCdStart = eocd.cdOffset;
    const absCdEnd = absCdStart + eocd.cdSize;
    if (absCdStart < 0 || absCdEnd > bytes.length) return null;
    const cdEntries = extractZipCentralDirectoryEntries(
      bytes.subarray(absCdStart, absCdEnd),
      eocd.totalEntries
    );
    if (!cdEntries || cdEntries.length === 0) return null;

    const entryMap = new Map<string, ZipCentralDirEntry>();
    for (const entry of cdEntries) {
      entryMap.set(normalizeZipEntryPath(entry.name).toLowerCase(), entry);
    }

    const decoder = new TextDecoder('utf-8', { fatal: false });
    const textEntryCache = new Map<string, string | null>();
    const readTextEntry = async (path: string): Promise<string | null> => {
      const key = normalizeZipEntryPath(path).toLowerCase();
      if (!key) return null;
      if (textEntryCache.has(key)) return textEntryCache.get(key) ?? null;
      const entry = entryMap.get(key);
      if (!entry) {
        textEntryCache.set(key, null);
        return null;
      }
      const raw = await extractZipEntryBytes(bytes, entry, MAX_XML_ENTRY_BYTES);
      const val = raw ? decoder.decode(raw) : null;
      textEntryCache.set(key, val);
      return val;
    };

    const mediaUrlCache = new Map<string, string>();
    const loadImageBlobUrl = async (zipPath: string): Promise<string | null> => {
      const key = normalizeZipEntryPath(zipPath).toLowerCase();
      if (!key) return null;
      if (mediaUrlCache.has(key)) return mediaUrlCache.get(key) || null;
      const mime = mimeForImagePath(key);
      if (!mime) return null;
      const entry = entryMap.get(key);
      if (!entry) return null;
      const raw = await extractZipEntryBytes(bytes, entry, MAX_MEDIA_ENTRY_BYTES);
      if (!raw || raw.length === 0) return null;
      const copied = new Uint8Array(raw.byteLength);
      copied.set(raw);
      const url = URL.createObjectURL(new Blob([copied], { type: mime }));
      createdBlobUrls.push(url);
      mediaUrlCache.set(key, url);
      return url;
    };

    const defaultSchemeColors: Record<string, string> = {
      dk1: '#0f172a',
      lt1: '#ffffff',
      dk2: '#1e293b',
      lt2: '#f1f5f9',
      accent1: '#4f46e5',
      accent2: '#0891b2',
      accent3: '#16a34a',
      accent4: '#d97706',
      accent5: '#dc2626',
      accent6: '#7c3aed',
      hlink: '#2563eb',
      folHlink: '#7c3aed',
    };

    const defaultClrMap: Record<string, string> = {
      bg1: 'lt1',
      tx1: 'dk1',
      bg2: 'lt2',
      tx2: 'dk2',
      accent1: 'accent1',
      accent2: 'accent2',
      accent3: 'accent3',
      accent4: 'accent4',
      accent5: 'accent5',
      accent6: 'accent6',
      hlink: 'hlink',
      folHlink: 'folHlink',
    };

    const themeCache = new Map<string, ThemeData>();
    const loadTheme = async (themePath: string): Promise<ThemeData> => {
      const key = normalizeZipEntryPath(themePath).toLowerCase();
      if (themeCache.has(key)) return themeCache.get(key)!;
      const schemeColors = { ...defaultSchemeColors };
      const xml = await readTextEntry(themePath);
      if (xml) {
        const doc = new DOMParser().parseFromString(xml, 'application/xml');
        const clrScheme = getElementsByLocalName(doc, 'clrScheme')[0];
        if (clrScheme) {
          for (let i = 0; i < clrScheme.children.length; i++) {
            const child = clrScheme.children[i];
            const srgb = getDirectChildByLocalName(child, 'srgbClr');
            const sys = getDirectChildByLocalName(child, 'sysClr');
            const hex = srgb?.getAttribute('val') || sys?.getAttribute('lastClr');
            if (hex && /^[0-9a-fA-F]{6}$/.test(hex)) {
              schemeColors[child.localName] = `#${hex.toLowerCase()}`;
            }
          }
        }
      }
      const data = { schemeColors };
      themeCache.set(key, data);
      return data;
    };

    const parsePlaceholderTemplate = (
      node: Element,
      schemeColors: Record<string, string>,
      clrMap: Record<string, string>
    ): PlaceholderTemplate => {
      const meta = extractPlaceholderMeta(node);
      const spPr = getDirectChildByLocalName(node, 'spPr');
      const style = getDirectChildByLocalName(node, 'style');
      const txBody = getDirectChildByLocalName(node, 'txBody');
      const bodyPr = getDirectChildByLocalName(txBody, 'bodyPr');
      const anchorAttr = bodyPr?.getAttribute('anchor');
      const bodyAnchor: 'top' | 'middle' | 'bottom' =
        anchorAttr === 'ctr' ? 'middle' : anchorAttr === 'b' ? 'bottom' : 'top';
      const normAutofit = getDirectChildByLocalName(bodyPr, 'normAutofit');
      const fontScaleAttr = normAutofit ? Number(normAutofit.getAttribute('fontScale') || '100000') : 100000;
      const fontScale =
        Number.isFinite(fontScaleAttr) && fontScaleAttr > 10000 && fontScaleAttr <= 100000
          ? fontScaleAttr / 100000
          : 1;
      const lstStyle = getDirectChildByLocalName(txBody, 'lstStyle');
      const levels = parseStyleLevels(lstStyle, schemeColors, clrMap);
      return {
        type: meta.type || undefined,
        idx: meta.idx || undefined,
        spPr,
        style,
        txBody,
        levels,
        bodyAnchor,
        fontScale,
      };
    };

    const masterCache = new Map<string, MasterData>();
    const loadMaster = async (masterPath: string): Promise<MasterData> => {
      const key = normalizeZipEntryPath(masterPath).toLowerCase();
      if (masterCache.has(key)) return masterCache.get(key)!;

      const relsPath = relsPathForXml(masterPath);
      const rels = parseRelsInfo(await readTextEntry(relsPath), relsPath);
      const themePath = rels.byType['theme']?.[0] || 'ppt/theme/theme1.xml';
      const theme = await loadTheme(themePath);
      const masterXml = await readTextEntry(masterPath);

      let clrMap = { ...defaultClrMap };
      let bgEl: Element | null = null;
      const placeholdersByType = new Map<string, PlaceholderTemplate>();
      const placeholdersByIdx = new Map<string, PlaceholderTemplate>();
      let titleLevels: Record<number, LevelStyleDefaults> = {};
      let bodyLevels: Record<number, LevelStyleDefaults> = {};
      let otherLevels: Record<number, LevelStyleDefaults> = {};
      const staticNodes: Element[] = [];

      if (masterXml) {
        const doc = new DOMParser().parseFromString(masterXml, 'application/xml');
        const clrMapEl = getElementsByLocalName(doc, 'clrMap')[0];
        clrMap = parseColorMapAttrs(clrMapEl, defaultClrMap);

        const cSld = getElementsByLocalName(doc, 'cSld')[0];
        bgEl = cSld ? getDirectChildByLocalName(cSld, 'bg') : null;
        const spTree = cSld ? getDirectChildByLocalName(cSld, 'spTree') : null;
        if (spTree) {
          for (let i = 0; i < spTree.children.length; i++) {
            const child = spTree.children[i];
            if (child.localName === 'nvGrpSpPr' || child.localName === 'grpSpPr') continue;
            const meta = extractPlaceholderMeta(child);
            if (meta.isPlaceholder) {
              const tpl = parsePlaceholderTemplate(child, theme.schemeColors, clrMap);
              if (meta.type) placeholdersByType.set(meta.type, tpl);
              if (meta.idx) placeholdersByIdx.set(meta.idx, tpl);
            } else {
              staticNodes.push(child);
            }
          }
        }

        const txStyles = getElementsByLocalName(doc, 'txStyles')[0];
        if (txStyles) {
          titleLevels = parseStyleLevels(getDirectChildByLocalName(txStyles, 'titleStyle'), theme.schemeColors, clrMap);
          bodyLevels = parseStyleLevels(getDirectChildByLocalName(txStyles, 'bodyStyle'), theme.schemeColors, clrMap);
          otherLevels = parseStyleLevels(getDirectChildByLocalName(txStyles, 'otherStyle'), theme.schemeColors, clrMap);
        }
      }

      const data: MasterData = {
        themePath,
        schemeColors: theme.schemeColors,
        clrMap,
        bgEl,
        rels,
        placeholdersByType,
        placeholdersByIdx,
        titleLevels,
        bodyLevels,
        otherLevels,
        staticNodes,
      };
      masterCache.set(key, data);
      return data;
    };

    const layoutCache = new Map<string, LayoutData>();
    const loadLayout = async (layoutPath: string): Promise<LayoutData> => {
      const key = normalizeZipEntryPath(layoutPath).toLowerCase();
      if (layoutCache.has(key)) return layoutCache.get(key)!;

      const relsPath = relsPathForXml(layoutPath);
      const rels = parseRelsInfo(await readTextEntry(relsPath), relsPath);
      const masterPath = rels.byType['slidemaster']?.[0];
      const master = masterPath ? await loadMaster(masterPath) : null;
      const layoutXml = await readTextEntry(layoutPath);

      let bgEl: Element | null = null;
      let clrMapOverride: Record<string, string> | null = null;
      const placeholdersByType = new Map<string, PlaceholderTemplate>();
      const placeholdersByIdx = new Map<string, PlaceholderTemplate>();
      const staticNodes: Element[] = [];

      const activeScheme = master?.schemeColors || defaultSchemeColors;
      let activeClrMap = master?.clrMap || defaultClrMap;

      if (layoutXml) {
        const doc = new DOMParser().parseFromString(layoutXml, 'application/xml');
        const clrOvr = getElementsByLocalName(doc, 'overrideClrMapping')[0];
        if (clrOvr) {
          clrMapOverride = parseColorMapAttrs(clrOvr, activeClrMap);
          activeClrMap = clrMapOverride;
        }
        const cSld = getElementsByLocalName(doc, 'cSld')[0];
        bgEl = cSld ? getDirectChildByLocalName(cSld, 'bg') : null;
        const spTree = cSld ? getDirectChildByLocalName(cSld, 'spTree') : null;
        if (spTree) {
          for (let i = 0; i < spTree.children.length; i++) {
            const child = spTree.children[i];
            if (child.localName === 'nvGrpSpPr' || child.localName === 'grpSpPr') continue;
            const meta = extractPlaceholderMeta(child);
            if (meta.isPlaceholder) {
              const tpl = parsePlaceholderTemplate(child, activeScheme, activeClrMap);
              if (meta.type) placeholdersByType.set(meta.type, tpl);
              if (meta.idx) placeholdersByIdx.set(meta.idx, tpl);
            } else {
              staticNodes.push(child);
            }
          }
        }
      }

      const data: LayoutData = {
        masterPath,
        bgEl,
        clrMapOverride,
        rels,
        placeholdersByType,
        placeholdersByIdx,
        staticNodes,
      };
      layoutCache.set(key, data);
      return data;
    };

    // Parse presentation.xml for deck size and ordered slide paths
    let deckW = 9144000;
    let deckH = 5143500;
    let orderedSlidePaths: string[] = [];
    const presXml = await readTextEntry('ppt/presentation.xml');
    const presRels = parseRelsInfo(
      await readTextEntry('ppt/_rels/presentation.xml.rels'),
      'ppt/_rels/presentation.xml.rels'
    );

    if (presXml) {
      const presDoc = new DOMParser().parseFromString(presXml, 'application/xml');
      const sldSz = getElementsByLocalName(presDoc, 'sldSz')[0];
      if (sldSz) {
        const cx = Number(sldSz.getAttribute('cx') || '0');
        const cy = Number(sldSz.getAttribute('cy') || '0');
        if (Number.isFinite(cx) && cx > 0 && Number.isFinite(cy) && cy > 0) {
          deckW = cx;
          deckH = cy;
        }
      }
      const sldIds = getElementsByLocalName(presDoc, 'sldId');
      for (const sldId of sldIds) {
        const rId =
          sldId.getAttribute('r:id') ||
          sldId.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ||
          '';
        const target = rId ? presRels.byId[rId] : '';
        if (target && target.toLowerCase().endsWith('.xml')) {
          orderedSlidePaths.push(target);
        }
      }
    }

    if (orderedSlidePaths.length === 0) {
      orderedSlidePaths = cdEntries
        .map((e) => normalizeZipEntryPath(e.name))
        .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
        .sort((a, b) => {
          const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] || 0);
          const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] || 0);
          return na - nb;
        });
    }

    if (orderedSlidePaths.length === 0) {
      dispose();
      return null;
    }

    const themeFallback = await loadTheme('ppt/theme/theme1.xml');
    const slides: PptxSlideData[] = [];
    const cappedPaths = orderedSlidePaths.slice(0, MAX_SLIDES);

    for (let idx = 0; idx < cappedPaths.length; idx++) {
      const slidePath = normalizeZipEntryPath(cappedPaths[idx]);
      const slideXml = await readTextEntry(slidePath);
      if (!slideXml) continue;

      const slideDoc = new DOMParser().parseFromString(slideXml, 'application/xml');
      const sldRoot = slideDoc.documentElement;
      const showMasterSp = sldRoot?.getAttribute('showMasterSp') !== '0';

      const slideRelsPath = relsPathForXml(slidePath);
      const slideRels = parseRelsInfo(await readTextEntry(slideRelsPath), slideRelsPath);

      const layoutPath = slideRels.byType['slidelayout']?.[0];
      const layout = layoutPath ? await loadLayout(layoutPath) : null;
      const master = layout?.masterPath ? await loadMaster(layout.masterPath) : null;

      const schemeColors = master?.schemeColors || themeFallback.schemeColors;
      let clrMap = layout?.clrMapOverride || master?.clrMap || defaultClrMap;
      const slideClrOvr = getElementsByLocalName(slideDoc, 'overrideClrMapping')[0];
      if (slideClrOvr) {
        clrMap = parseColorMapAttrs(slideClrOvr, clrMap);
      }

      const defaultCoordSpace: CoordSpace = {
        x: 0,
        y: 0,
        w: deckW,
        h: deckH,
        chX: 0,
        chY: 0,
        chW: deckW,
        chH: deckH,
      };

      // Resolve Background: slide -> layout -> master -> clrMap bg1
      let backgroundHex: string | undefined;
      let backgroundGradientCss: string | undefined;
      let backgroundImageUrl: string | undefined;

      const tryExtractBg = async (bgEl: Element | null | undefined, rels: RelsInfo): Promise<boolean> => {
        if (!bgEl) return false;
        const bgPr = getDirectChildByLocalName(bgEl, 'bgPr');
        if (bgPr) {
          const blipFill = getDirectChildByLocalName(bgPr, 'blipFill');
          const blip = getDirectChildByLocalName(blipFill, 'blip');
          const rId = getRelEmbedId(blip);
          const mediaPath = rId ? rels.byId[rId] : '';
          if (mediaPath) {
            const url = await loadImageBlobUrl(mediaPath);
            if (url) {
              backgroundImageUrl = url;
              return true;
            }
          }
          const fg = resolveFillAndGradient(bgPr, schemeColors, clrMap);
          if (fg.colorHex || fg.gradientCss) {
            backgroundHex = fg.colorHex;
            backgroundGradientCss = fg.gradientCss;
            return true;
          }
        }
        const bgRef = getDirectChildByLocalName(bgEl, 'bgRef');
        if (bgRef) {
          const refClr = resolveColorNode(bgRef, schemeColors, clrMap);
          if (refClr) {
            backgroundHex = refClr;
            return true;
          }
        }
        return false;
      };

      const cSld = getElementsByLocalName(slideDoc, 'cSld')[0];
      const slideBg = cSld ? getDirectChildByLocalName(cSld, 'bg') : null;
      if (!(await tryExtractBg(slideBg, slideRels))) {
        if (!(await tryExtractBg(layout?.bgEl, layout?.rels || { byId: {}, byType: {} }))) {
          await tryExtractBg(master?.bgEl, master?.rels || { byId: {}, byType: {} });
        }
      }
      if (!backgroundHex) {
        const bg1Key = clrMap['bg1'] || 'lt1';
        backgroundHex = schemeColors[bg1Key] || '#ffffff';
      }

      const elements: PptxSlideElement[] = [];
      const plainChunks: string[] = [];

      const findPlaceholderTemplates = (meta: { isPlaceholder: boolean; type: string; idx: string }): {
        layoutPh?: PlaceholderTemplate;
        masterPh?: PlaceholderTemplate;
      } => {
        if (!meta.isPlaceholder) return {};
        const normType = normalizePhType(meta.type);
        const layoutPh =
          (meta.idx ? layout?.placeholdersByIdx.get(meta.idx) : undefined) ||
          (meta.type ? layout?.placeholdersByType.get(meta.type) : undefined) ||
          (normType ? layout?.placeholdersByType.get(normType) : undefined);
        const masterPh =
          (meta.idx ? master?.placeholdersByIdx.get(meta.idx) : undefined) ||
          (meta.type ? master?.placeholdersByType.get(meta.type) : undefined) ||
          (normType ? master?.placeholdersByType.get(normType) : undefined) ||
          (normType === 'title' ? master?.placeholdersByType.get('title') : undefined) ||
          (normType === 'body' ? master?.placeholdersByType.get('body') : undefined);
        return { layoutPh, masterPh };
      };

      const resolveNodeTree = async (
        container: Element | null,
        space: CoordSpace,
        rels: RelsInfo,
        isTemplateLayer: boolean
      ): Promise<void> => {
        if (!container) return;

        for (let ci = 0; ci < container.children.length; ci++) {
          const node = container.children[ci];

          if (node.localName === 'grpSp') {
            const grpSpPr = getDirectChildByLocalName(node, 'grpSpPr');
            const rawGrp = parseRawXfrm(grpSpPr);
            let childSpace = space;
            if (rawGrp) {
              const safeParentChW = space.chW !== 0 ? space.chW : deckW;
              const safeParentChH = space.chH !== 0 ? space.chH : deckH;
              const worldX = space.x + ((rawGrp.x - space.chX) / safeParentChW) * space.w;
              const worldY = space.y + ((rawGrp.y - space.chY) / safeParentChH) * space.h;
              const worldW = (rawGrp.cx / safeParentChW) * space.w;
              const worldH = (rawGrp.cy / safeParentChH) * space.h;
              childSpace = {
                x: worldX,
                y: worldY,
                w: worldW,
                h: worldH,
                chX: rawGrp.chX ?? rawGrp.x,
                chY: rawGrp.chY ?? rawGrp.y,
                chW: rawGrp.chCx && rawGrp.chCx > 0 ? rawGrp.chCx : rawGrp.cx,
                chH: rawGrp.chCy && rawGrp.chCy > 0 ? rawGrp.chCy : rawGrp.cy,
              };
            }
            await resolveNodeTree(node, childSpace, rels, isTemplateLayer);
            continue;
          }

          if (node.localName === 'sp' || node.localName === 'cxnSp') {
            const meta = extractPlaceholderMeta(node);
            const { layoutPh, masterPh } = isTemplateLayer
              ? { layoutPh: undefined, masterPh: undefined }
              : findPlaceholderTemplates(meta);

            const spPr = getDirectChildByLocalName(node, 'spPr');
            const rawXfrm =
              parseRawXfrm(spPr) ||
              parseRawXfrm(layoutPh?.spPr) ||
              parseRawXfrm(masterPh?.spPr);
            if (!rawXfrm) continue;

            const box = mapRawToDeckPct(rawXfrm, space, deckW, deckH);
            const isConnector = node.localName === 'cxnSp';

            // Resolve geometry
            const prstGeom =
              getDirectChildByLocalName(spPr, 'prstGeom') ||
              getDirectChildByLocalName(layoutPh?.spPr, 'prstGeom') ||
              getDirectChildByLocalName(masterPh?.spPr, 'prstGeom');
            const prst = prstGeom?.getAttribute('prst') || (isConnector ? 'line' : 'rect');
            const shapeGeom: PptxShapeElement['shapeGeom'] =
              prst === 'roundRect'
                ? 'roundRect'
                : prst === 'ellipse' || prst === 'oval'
                ? 'ellipse'
                : isConnector || prst === 'line' || prst.toLowerCase().includes('connector')
                ? 'line'
                : 'rect';

            // Resolve style ref (fillRef, lnRef, fontRef)
            const styleEl =
              getDirectChildByLocalName(node, 'style') || layoutPh?.style || masterPh?.style;
            const fillRefEl = getDirectChildByLocalName(styleEl, 'fillRef');
            const fillRefIdx = Number(fillRefEl?.getAttribute('idx') || '0');
            const fillRefColor =
              fillRefIdx > 0 ? resolveColorNode(fillRefEl, schemeColors, clrMap) : undefined;
            const lnRefEl = getDirectChildByLocalName(styleEl, 'lnRef');
            const lnRefIdx = Number(lnRefEl?.getAttribute('idx') || '0');
            const lnRefColor =
              lnRefIdx > 0 ? resolveColorNode(lnRefEl, schemeColors, clrMap) : undefined;
            const fontRefEl = getDirectChildByLocalName(styleEl, 'fontRef');
            const fontRefColor = resolveColorNode(fontRefEl, schemeColors, clrMap);

            // Fill priority: node spPr -> layout spPr -> master spPr -> style fillRef
            const nodeFill = resolveFillAndGradient(spPr, schemeColors, clrMap);
            const layoutFill = nodeFill.isExplicitNoFill
              ? {}
              : resolveFillAndGradient(layoutPh?.spPr, schemeColors, clrMap);
            const masterFill =
              nodeFill.isExplicitNoFill || layoutFill.isExplicitNoFill
                ? {}
                : resolveFillAndGradient(masterPh?.spPr, schemeColors, clrMap);

            const fillHex = nodeFill.isExplicitNoFill
              ? undefined
              : nodeFill.colorHex || layoutFill.colorHex || masterFill.colorHex || fillRefColor;
            const fillGradientCss = nodeFill.isExplicitNoFill
              ? undefined
              : nodeFill.gradientCss || layoutFill.gradientCss || masterFill.gradientCss;

            // Stroke / Line
            const ln =
              getDirectChildByLocalName(spPr, 'ln') ||
              getDirectChildByLocalName(layoutPh?.spPr, 'ln') ||
              getDirectChildByLocalName(masterPh?.spPr, 'ln');
            const lnFill = resolveFillAndGradient(ln, schemeColors, clrMap);
            const strokeHex = lnFill.isExplicitNoFill
              ? undefined
              : lnFill.colorHex || lnRefColor;
            const lnWAttr = ln ? Number(ln.getAttribute('w') || '0') : 0;
            const strokeWidthPt = lnWAttr > 0 ? Math.max(0.75, Math.min(8, lnWAttr / 12700)) : undefined;
            const headEndType = getDirectChildByLocalName(ln, 'headEnd')?.getAttribute('type');
            const tailEndType = getDirectChildByLocalName(ln, 'tailEnd')?.getAttribute('type');
            const arrowStart = Boolean(headEndType && headEndType !== 'none');
            const arrowEnd = Boolean(tailEndType && tailEndType !== 'none');

            // Text body & hierarchical level defaults
            const txBody = getDirectChildByLocalName(node, 'txBody');
            const bodyPr = getDirectChildByLocalName(txBody, 'bodyPr');
            const anchorRaw = bodyPr?.getAttribute('anchor');
            const verticalAlign: 'top' | 'middle' | 'bottom' =
              anchorRaw === 'ctr'
                ? 'middle'
                : anchorRaw === 'b'
                ? 'bottom'
                : layoutPh?.bodyAnchor || masterPh?.bodyAnchor || 'top';

            const normAutofit = getDirectChildByLocalName(bodyPr, 'normAutofit');
            const fontScaleAttr = normAutofit ? Number(normAutofit.getAttribute('fontScale') || '100000') : 0;
            const fontScale =
              fontScaleAttr > 10000 && fontScaleAttr <= 100000
                ? fontScaleAttr / 100000
                : layoutPh?.fontScale || masterPh?.fontScale || 1;

            const shapeLstLevels = parseStyleLevels(
              getDirectChildByLocalName(txBody, 'lstStyle'),
              schemeColors,
              clrMap
            );

            const normPh = normalizePhType(meta.type);
            const masterStylePool =
              normPh === 'title'
                ? master?.titleLevels
                : normPh === 'body' || meta.isPlaceholder
                ? master?.bodyLevels
                : master?.otherLevels;

            const paragraphs: PptxParagraph[] = [];
            if (txBody) {
              const pEls = getDirectChildrenByLocalName(txBody, 'p');
              let autoNumCounter = 1;
              for (const pEl of pEls) {
                const pPr = getDirectChildByLocalName(pEl, 'pPr');
                const lvl = Math.max(0, Math.min(8, Number(pPr?.getAttribute('lvl') || '0') || 0));

                const inheritedMaster = masterStylePool?.[lvl] || masterStylePool?.[0] || masterStylePool?.[-1];
                const inheritedMasterPh = masterPh?.levels[lvl] || masterPh?.levels[0] || masterPh?.levels[-1];
                const inheritedLayoutPh = layoutPh?.levels[lvl] || layoutPh?.levels[0] || layoutPh?.levels[-1];
                const inheritedShapeLst = shapeLstLevels[lvl] || shapeLstLevels[-1];

                const pDefRPr = getDirectChildByLocalName(pPr, 'defRPr');
                const pDefSzRaw = pDefRPr ? Number(pDefRPr.getAttribute('sz') || '0') : 0;
                const pDefSzPt = pDefSzRaw > 0 ? pDefSzRaw / 100 : undefined;
                const pDefColor = resolveColorNode(
                  getDirectChildByLocalName(pDefRPr, 'solidFill') || pDefRPr,
                  schemeColors,
                  clrMap
                );

                const algnRaw = pPr?.getAttribute('algn');
                const align: 'left' | 'center' | 'right' =
                  algnRaw === 'ctr'
                    ? 'center'
                    : algnRaw === 'r'
                    ? 'right'
                    : algnRaw === 'l'
                    ? 'left'
                    : inheritedShapeLst?.align ||
                      inheritedLayoutPh?.align ||
                      inheritedMasterPh?.align ||
                      inheritedMaster?.align ||
                      (normPh === 'title' ? 'center' : 'left');

                const buNone = Boolean(getDirectChildByLocalName(pPr, 'buNone'));
                const buChar = getDirectChildByLocalName(pPr, 'buChar')?.getAttribute('char') || undefined;
                const buAuto = getDirectChildByLocalName(pPr, 'buAutoNum');
                let bullet: string | undefined;
                if (!buNone) {
                  if (buChar) {
                    bullet = buChar;
                  } else if (buAuto) {
                    const startAt = Number(buAuto.getAttribute('startAt') || '1') || 1;
                    if (autoNumCounter < startAt) autoNumCounter = startAt;
                    bullet = `${autoNumCounter++}.`;
                  } else if (
                    inheritedShapeLst?.bullet ||
                    (!inheritedShapeLst?.noBullet &&
                      (inheritedLayoutPh?.bullet ||
                        (!inheritedLayoutPh?.noBullet &&
                          (inheritedMasterPh?.bullet ||
                            (!inheritedMasterPh?.noBullet && inheritedMaster?.bullet)))))
                  ) {
                    bullet =
                      inheritedShapeLst?.bullet ||
                      inheritedLayoutPh?.bullet ||
                      inheritedMasterPh?.bullet ||
                      inheritedMaster?.bullet;
                  }
                }

                const defaultFontSizePt =
                  pDefSzPt ||
                  inheritedShapeLst?.fontSizePt ||
                  inheritedLayoutPh?.fontSizePt ||
                  inheritedMasterPh?.fontSizePt ||
                  inheritedMaster?.fontSizePt ||
                  (normPh === 'title' ? 32 : meta.type === 'subTitle' ? 20 : 16);

                const defaultTextColor =
                  pDefColor ||
                  inheritedShapeLst?.colorHex ||
                  inheritedLayoutPh?.colorHex ||
                  inheritedMasterPh?.colorHex ||
                  inheritedMaster?.colorHex ||
                  fontRefColor ||
                  (() => {
                    const fillLum = estimateColorLuminance(fillHex);
                    if (fillLum !== null) return fillLum < 0.45 ? '#ffffff' : '#0f172a';
                    const bgLum = estimateColorLuminance(backgroundHex);
                    if (bgLum !== null && bgLum < 0.45) return '#f8fafc';
                    return schemeColors[clrMap['tx1'] || 'dk1'] || '#0f172a';
                  })();

                const defaultBold =
                  pDefRPr?.getAttribute('b') === '1' ||
                  inheritedShapeLst?.bold ||
                  inheritedLayoutPh?.bold ||
                  inheritedMasterPh?.bold ||
                  inheritedMaster?.bold;

                const runs: PptxTextRun[] = [];
                for (let ri = 0; ri < pEl.children.length; ri++) {
                  const child = pEl.children[ri];
                  if (child.localName === 'r' || child.localName === 'fld') {
                    const rPr = getDirectChildByLocalName(child, 'rPr');
                    const tEl = getDirectChildByLocalName(child, 't');
                    const txt = tEl?.textContent ?? '';
                    if (!txt) continue;
                    const szRaw = rPr ? Number(rPr.getAttribute('sz') || '0') : 0;
                    const rawFontPt = szRaw > 0 ? Math.max(8, Math.min(84, szRaw / 100)) : defaultFontSizePt;
                    const fontSizePt = Math.max(8, Math.round(rawFontPt * fontScale * 10) / 10);
                    const rColor = resolveColorNode(
                      getDirectChildByLocalName(rPr, 'solidFill') || rPr,
                      schemeColors,
                      clrMap
                    );
                    const boldAttr = rPr?.getAttribute('b');
                    const bold = boldAttr === '1' ? true : boldAttr === '0' ? false : defaultBold;
                    const uAttr = rPr?.getAttribute('u');
                    const underline = Boolean(uAttr && uAttr !== 'none');
                    runs.push({
                      text: txt,
                      bold,
                      italic: rPr?.getAttribute('i') === '1',
                      underline,
                      fontSizePt,
                      colorHex: rColor || defaultTextColor,
                    });
                    if (!isTemplateLayer) plainChunks.push(txt);
                  } else if (child.localName === 'br') {
                    runs.push({ text: '\n' });
                  }
                }
                if (runs.length > 0) {
                  const endParaRPr = getDirectChildByLocalName(pEl, 'endParaRPr');
                  if (!runs[0].fontSizePt && endParaRPr) {
                    const eSz = Number(endParaRPr.getAttribute('sz') || '0');
                    if (eSz > 0) runs[0].fontSizePt = eSz / 100;
                  }
                  paragraphs.push({
                    align,
                    bullet,
                    level: Math.min(4, lvl),
                    runs,
                  });
                }
              }
            }

            if (paragraphs.length > 0 || fillHex || fillGradientCss || strokeHex) {
              if (isTemplateLayer && meta.isPlaceholder) continue;
              elements.push({
                kind: 'shape',
                ...box,
                shapeGeom,
                verticalAlign,
                fillHex,
                fillGradientCss,
                strokeHex,
                strokeWidthPt,
                arrowStart,
                arrowEnd,
                paragraphs,
              });
            }
          } else if (node.localName === 'pic') {
            if (isTemplateLayer && extractPlaceholderMeta(node).isPlaceholder) continue;
            const spPr = getDirectChildByLocalName(node, 'spPr');
            const rawXfrm = parseRawXfrm(spPr);
            if (!rawXfrm) continue;
            const box = mapRawToDeckPct(rawXfrm, space, deckW, deckH);
            const blipFill = getDirectChildByLocalName(node, 'blipFill');
            const blip = getDirectChildByLocalName(blipFill, 'blip');
            const svgBlip = blip ? getElementsByLocalName(blip, 'svgBlip')[0] : null;
            const rId = getRelEmbedId(svgBlip) || getRelEmbedId(blip);
            const mediaPath = rId ? rels.byId[rId] : '';
            if (mediaPath) {
              const src = await loadImageBlobUrl(mediaPath);
              if (src) {
                const stretchFill = Boolean(getDirectChildByLocalName(blipFill, 'stretch'));
                elements.push({ kind: 'image', ...box, stretchFill, src });
              }
            }
          } else if (node.localName === 'graphicFrame') {
            const xfrm = getDirectChildByLocalName(node, 'xfrm');
            const rawXfrm = parseRawXfrm(xfrm);
            if (!rawXfrm) continue;
            const box = mapRawToDeckPct(rawXfrm, space, deckW, deckH);

            // 1. Table inside graphicFrame
            const tblEls = getElementsByLocalName(node, 'tbl');
            if (tblEls.length > 0) {
              const tbl = tblEls[0];
              const tblPr = getDirectChildByLocalName(tbl, 'tblPr');
              const firstRowBold = tblPr?.getAttribute('firstRow') === '1';

              const tblGrid = getDirectChildByLocalName(tbl, 'tblGrid');
              const gridCols = getDirectChildrenByLocalName(tblGrid, 'gridCol');
              const rawWidths = gridCols.map((c) => Number(c.getAttribute('w') || '0')).filter((w) => w > 0);
              const totalColW = rawWidths.reduce((sum, w) => sum + w, 0);
              const colWidthsPct =
                totalColW > 0 ? rawWidths.map((w) => (w / totalColW) * 100) : undefined;

              const trEls = getDirectChildrenByLocalName(tbl, 'tr');
              const rows: PptxTableCell[][] = [];
              for (let rIdx = 0; rIdx < Math.min(trEls.length, 30); rIdx++) {
                const tr = trEls[rIdx];
                const tcEls = getDirectChildrenByLocalName(tr, 'tc');
                const rowCells: PptxTableCell[] = [];
                for (const tc of tcEls.slice(0, 16)) {
                  const tcPr = getDirectChildByLocalName(tc, 'tcPr');
                  const tcFill = resolveFillAndGradient(tcPr, schemeColors, clrMap);
                  const tEls = getElementsByLocalName(tc, 't');
                  const cellText = tEls.map((el) => el.textContent || '').join(' ').trim();
                  const firstPPr = getElementsByLocalName(tc, 'pPr')[0];
                  const algnRaw = firstPPr?.getAttribute('algn');
                  const align: 'left' | 'center' | 'right' =
                    algnRaw === 'ctr' ? 'center' : algnRaw === 'r' ? 'right' : 'left';
                  const firstRPr = getElementsByLocalName(tc, 'rPr')[0];
                  const rColor = resolveColorNode(
                    getDirectChildByLocalName(firstRPr, 'solidFill') || firstRPr,
                    schemeColors,
                    clrMap
                  );
                  const cellLum = estimateColorLuminance(tcFill.colorHex);
                  const textColorHex =
                    rColor || (cellLum !== null && cellLum < 0.45 ? '#ffffff' : undefined);
                  rowCells.push({
                    text: cellText,
                    fillHex: tcFill.colorHex,
                    textColorHex,
                    bold: firstRPr?.getAttribute('b') === '1' || (firstRowBold && rIdx === 0),
                    align,
                  });
                  if (cellText && !isTemplateLayer) plainChunks.push(cellText);
                }
                if (rowCells.length > 0) rows.push(rowCells);
              }
              if (rows.length > 0) {
                elements.push({ kind: 'table', ...box, colWidthsPct, firstRowBold, rows });
              }
              continue;
            }

            // 2. SmartArt cached drawing fallback inside graphicFrame
            const relIdsEl = getElementsByLocalName(node, 'relIds')[0];
            const dmId = relIdsEl
              ? relIdsEl.getAttribute('r:dm') ||
                relIdsEl.getAttributeNS(
                  'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
                  'dm'
                )
              : '';
            if (dmId && rels.byType['diagramdrawing']?.length) {
              const dmNum = dmId.match(/\d+/)?.[0];
              const drawingPath =
                (dmNum
                  ? rels.byType['diagramdrawing'].find((p) => p.includes(`drawing${dmNum}`))
                  : undefined) || rels.byType['diagramdrawing'][0];
              if (drawingPath) {
                const drawingXml = await readTextEntry(drawingPath);
                if (drawingXml) {
                  const dDoc = new DOMParser().parseFromString(drawingXml, 'application/xml');
                  const dTree = getElementsByLocalName(dDoc, 'spTree')[0];
                  const dRelsPath = relsPathForXml(drawingPath);
                  const dRels = parseRelsInfo(await readTextEntry(dRelsPath), dRelsPath);
                  const safeParentChW = space.chW !== 0 ? space.chW : deckW;
                  const safeParentChH = space.chH !== 0 ? space.chH : deckH;
                  const frameSpace: CoordSpace = {
                    x: space.x + ((rawXfrm.x - space.chX) / safeParentChW) * space.w,
                    y: space.y + ((rawXfrm.y - space.chY) / safeParentChH) * space.h,
                    w: (rawXfrm.cx / safeParentChW) * space.w,
                    h: (rawXfrm.cy / safeParentChH) * space.h,
                    chX: 0,
                    chY: 0,
                    chW: rawXfrm.cx,
                    chH: rawXfrm.cy,
                  };
                  await resolveNodeTree(dTree, frameSpace, dRels, false);
                }
              }
            }
          }
        }
      };

      // 1. Master static decorative shapes/logos (if showMasterSp)
      if (showMasterSp && master && master.staticNodes.length > 0) {
        const wrapper = master.staticNodes[0].parentElement;
        if (wrapper) {
          await resolveNodeTree(wrapper, defaultCoordSpace, master.rels, true);
        }
      }

      // 2. Layout static shapes/logos (if showMasterSp)
      if (showMasterSp && layout && layout.staticNodes.length > 0) {
        const wrapper = layout.staticNodes[0].parentElement;
        if (wrapper) {
          await resolveNodeTree(wrapper, defaultCoordSpace, layout.rels, true);
        }
      }

      // 3. Actual Slide Elements
      const spTree = cSld ? getDirectChildByLocalName(cSld, 'spTree') : null;
      await resolveNodeTree(spTree, defaultCoordSpace, slideRels, false);

      // Extract optional speaker notes
      let notesText: string | undefined;
      const notesTarget = slideRels.byType['notesslide']?.[0];
      if (notesTarget) {
        const notesXml = await readTextEntry(notesTarget);
        if (notesXml) {
          const notesDoc = new DOMParser().parseFromString(notesXml, 'application/xml');
          const textNodes = getElementsByLocalName(notesDoc, 't')
            .map((el) => (el.textContent || '').trim())
            .filter(Boolean);
          if (textNodes.length > 0) {
            notesText = textNodes.join(' ');
          }
        }
      }

      const bgLum = estimateColorLuminance(backgroundHex);
      slides.push({
        slideNumber: idx + 1,
        backgroundHex,
        backgroundGradientCss,
        backgroundImageUrl,
        isDarkBackground: bgLum !== null ? bgLum < 0.42 : false,
        elements,
        notesText,
        plainText: plainChunks.join(' ').replace(/\s+/g, ' ').trim(),
      });
    }

    if (slides.length === 0) {
      dispose();
      return null;
    }

    const slideWidthPt = Math.max(360, deckW / 12700);
    const slideHeightPt = Math.max(240, deckH / 12700);
    return {
      aspectRatio: slideWidthPt / slideHeightPt,
      slideWidthPt,
      slideHeightPt,
      slides,
      dispose,
    };
  } catch {
    dispose();
    return null;
  }
}

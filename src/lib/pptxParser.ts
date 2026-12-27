'use client';

import { extractZipCentralDirectoryEntries, parseZipEocdMeta, type ZipCentralDirEntry } from './fileValidation';

export interface PptxTextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  fontSizePt?: number;
  colorHex?: string;
}

export interface PptxParagraph {
  align: 'left' | 'center' | 'right';
  bullet?: string;
  level: number;
  runs: PptxTextRun[];
}

export interface PptxShapeElement {
  kind: 'shape';
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  fillHex?: string;
  strokeHex?: string;
  paragraphs: PptxParagraph[];
}

export interface PptxImageElement {
  kind: 'image';
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  src: string;
}

export interface PptxTableElement {
  kind: 'table';
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  rows: string[][];
}

export type PptxSlideElement = PptxShapeElement | PptxImageElement | PptxTableElement;

export interface PptxSlideData {
  slideNumber: number;
  backgroundHex?: string;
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

const MAX_SLIDES = 120;
const MAX_XML_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_MEDIA_ENTRY_BYTES = 12 * 1024 * 1024;

function normalizeZipEntryPath(raw: string): string {
  return (raw || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function resolveRelativeZipPath(baseFile: string, target: string): string {
  const cleanTarget = normalizeZipEntryPath(target);
  if (!cleanTarget) return '';
  if (target.startsWith('/')) return cleanTarget;
  const baseParts = normalizeZipEntryPath(baseFile).split('/');
  baseParts.pop(); // drop filename
  // If baseFile is in a _rels/ folder, resolve relative to parent of _rels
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

function getDirectChildByLocalName(parent: Element, localName: string): Element | null {
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.localName === localName) return child;
  }
  return null;
}

function getDirectChildrenByLocalName(parent: Element, localName: string): Element[] {
  const res: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.localName === localName) res.push(child);
  }
  return res;
}

function resolveColorFromFillNode(
  fillParent: Element | null,
  schemeColors: Record<string, string>
): string | undefined {
  if (!fillParent) return undefined;
  if (getDirectChildByLocalName(fillParent, 'noFill')) return undefined;
  const solid = getDirectChildByLocalName(fillParent, 'solidFill');
  if (!solid) return undefined;
  const srgb = getDirectChildByLocalName(solid, 'srgbClr');
  const srgbVal = srgb?.getAttribute('val');
  if (srgbVal && /^[0-9a-fA-F]{6}$/.test(srgbVal)) {
    return `#${srgbVal.toLowerCase()}`;
  }
  const scheme = getDirectChildByLocalName(solid, 'schemeClr');
  const schemeVal = scheme?.getAttribute('val');
  if (schemeVal) {
    const alias =
      schemeVal === 'tx1'
        ? 'dk1'
        : schemeVal === 'tx2'
        ? 'dk2'
        : schemeVal === 'bg1'
        ? 'lt1'
        : schemeVal === 'bg2'
        ? 'lt2'
        : schemeVal;
    const mapped = schemeColors[alias] || schemeColors[schemeVal];
    if (mapped) return mapped;
  }
  return undefined;
}

function parseTransformBox(
  xfrmParent: Element | null,
  deckW: number,
  deckH: number
): { xPct: number; yPct: number; wPct: number; hPct: number } | null {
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
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || cx <= 0 || cy <= 0) return null;
  return {
    xPct: Math.max(-5, Math.min(98, (x / deckW) * 100)),
    yPct: Math.max(-5, Math.min(98, (y / deckH) * 100)),
    wPct: Math.max(2, Math.min(105, (cx / deckW) * 100)),
    hPct: Math.max(2, Math.min(105, (cy / deckH) * 100)),
  };
}

function parseRelsMap(xmlStr: string, relsFilePath: string): Record<string, string> {
  const map: Record<string, string> = {};
  if (!xmlStr) return map;
  const doc = new DOMParser().parseFromString(xmlStr, 'application/xml');
  const rels = getElementsByLocalName(doc, 'Relationship');
  for (const rel of rels) {
    const id = rel.getAttribute('Id') || '';
    const target = rel.getAttribute('Target') || '';
    const targetMode = (rel.getAttribute('TargetMode') || '').toLowerCase();
    if (id && target && targetMode !== 'external') {
      map[id] = resolveRelativeZipPath(relsFilePath, target);
    }
  }
  return map;
}

function mimeForImagePath(path: string): string | null {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return null;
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
    const readTextEntry = async (path: string): Promise<string | null> => {
      const entry = entryMap.get(normalizeZipEntryPath(path).toLowerCase());
      if (!entry) return null;
      const raw = await extractZipEntryBytes(bytes, entry, MAX_XML_ENTRY_BYTES);
      return raw ? decoder.decode(raw) : null;
    };

    // Extract theme scheme colors
    const schemeColors: Record<string, string> = {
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
    };
    const themeXml = await readTextEntry('ppt/theme/theme1.xml');
    if (themeXml) {
      const themeDoc = new DOMParser().parseFromString(themeXml, 'application/xml');
      const clrScheme = getElementsByLocalName(themeDoc, 'clrScheme')[0];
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

    // Parse presentation.xml for deck size and ordered slide paths
    let deckW = 9144000;
    let deckH = 5143500;
    let orderedSlidePaths: string[] = [];
    const presXml = await readTextEntry('ppt/presentation.xml');
    const presRelsXml = await readTextEntry('ppt/_rels/presentation.xml.rels');
    const presRels = presRelsXml ? parseRelsMap(presRelsXml, 'ppt/_rels/presentation.xml.rels') : {};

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
        const target = rId ? presRels[rId] : '';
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

    const mediaUrlCache = new Map<string, string>();
    const loadImageBlobUrl = async (zipPath: string): Promise<string | null> => {
      const key = normalizeZipEntryPath(zipPath).toLowerCase();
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

    const slides: PptxSlideData[] = [];
    const cappedPaths = orderedSlidePaths.slice(0, MAX_SLIDES);

    for (let idx = 0; idx < cappedPaths.length; idx++) {
      const slidePath = normalizeZipEntryPath(cappedPaths[idx]);
      const slideXml = await readTextEntry(slidePath);
      if (!slideXml) continue;

      const slideDoc = new DOMParser().parseFromString(slideXml, 'application/xml');
      const slashIdx = slidePath.lastIndexOf('/');
      const relsPath =
        slashIdx >= 0
          ? `${slidePath.slice(0, slashIdx)}/_rels/${slidePath.slice(slashIdx + 1)}.rels`
          : `_rels/${slidePath}.rels`;
      const slideRelsXml = await readTextEntry(relsPath);
      const slideRels = slideRelsXml ? parseRelsMap(slideRelsXml, relsPath) : {};

      const cSld = getElementsByLocalName(slideDoc, 'cSld')[0];
      const bgEl = cSld ? getDirectChildByLocalName(cSld, 'bg') : null;
      const bgPr = bgEl ? getDirectChildByLocalName(bgEl, 'bgPr') : null;
      const backgroundHex = resolveColorFromFillNode(bgPr, schemeColors);

      const spTree = cSld ? getDirectChildByLocalName(cSld, 'spTree') : null;
      const elements: PptxSlideElement[] = [];
      const plainChunks: string[] = [];

      const collectTreeNodes = async (container: Element | null) => {
        if (!container) return;
        for (let ci = 0; ci < container.children.length; ci++) {
          const node = container.children[ci];
          if (node.localName === 'grpSp') {
            await collectTreeNodes(node);
            continue;
          }
          if (node.localName === 'sp') {
            const spPr = getDirectChildByLocalName(node, 'spPr');
            const box = parseTransformBox(spPr, deckW, deckH);
            const fillHex = resolveColorFromFillNode(spPr, schemeColors);
            const ln = spPr ? getDirectChildByLocalName(spPr, 'ln') : null;
            const strokeHex = resolveColorFromFillNode(ln, schemeColors);
            const txBody = getDirectChildByLocalName(node, 'txBody');
            const paragraphs: PptxParagraph[] = [];

            if (txBody) {
              const pEls = getDirectChildrenByLocalName(txBody, 'p');
              let autoNumCounter = 1;
              for (const pEl of pEls) {
                const pPr = getDirectChildByLocalName(pEl, 'pPr');
                const algnRaw = pPr?.getAttribute('algn') || 'l';
                const align: 'left' | 'center' | 'right' =
                  algnRaw === 'ctr' ? 'center' : algnRaw === 'r' ? 'right' : 'left';
                const lvl = Math.max(0, Math.min(4, Number(pPr?.getAttribute('lvl') || '0') || 0));
                const buNone = pPr ? getDirectChildByLocalName(pPr, 'buNone') : null;
                const buChar = pPr ? getDirectChildByLocalName(pPr, 'buChar') : null;
                const buAuto = pPr ? getDirectChildByLocalName(pPr, 'buAutoNum') : null;
                let bullet: string | undefined;
                if (!buNone) {
                  if (buChar?.getAttribute('char')) {
                    bullet = buChar.getAttribute('char') || '•';
                  } else if (buAuto) {
                    bullet = `${autoNumCounter++}.`;
                  }
                }

                const runs: PptxTextRun[] = [];
                for (let ri = 0; ri < pEl.children.length; ri++) {
                  const child = pEl.children[ri];
                  if (child.localName === 'r') {
                    const rPr = getDirectChildByLocalName(child, 'rPr');
                    const tEl = getDirectChildByLocalName(child, 't');
                    const txt = tEl?.textContent ?? '';
                    if (!txt) continue;
                    const szRaw = rPr ? Number(rPr.getAttribute('sz') || '0') : 0;
                    const fontSizePt = szRaw > 0 ? Math.max(8, Math.min(72, szRaw / 100)) : undefined;
                    const colorHex = resolveColorFromFillNode(rPr, schemeColors);
                    runs.push({
                      text: txt,
                      bold: rPr?.getAttribute('b') === '1',
                      italic: rPr?.getAttribute('i') === '1',
                      fontSizePt,
                      colorHex,
                    });
                    plainChunks.push(txt);
                  } else if (child.localName === 'br') {
                    runs.push({ text: '\n' });
                  }
                }
                if (runs.length > 0) {
                  paragraphs.push({ align, bullet, level: lvl, runs });
                }
              }
            }

            if (box && (paragraphs.length > 0 || fillHex || strokeHex)) {
              elements.push({
                kind: 'shape',
                ...box,
                fillHex,
                strokeHex,
                paragraphs,
              });
            }
          } else if (node.localName === 'pic') {
            const spPr = getDirectChildByLocalName(node, 'spPr');
            const box = parseTransformBox(spPr, deckW, deckH);
            const blipFill = getDirectChildByLocalName(node, 'blipFill');
            const blip = blipFill ? getDirectChildByLocalName(blipFill, 'blip') : null;
            const rId =
              blip?.getAttribute('r:embed') ||
              blip?.getAttributeNS(
                'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
                'embed'
              ) ||
              '';
            const mediaPath = rId ? slideRels[rId] : '';
            if (box && mediaPath) {
              const src = await loadImageBlobUrl(mediaPath);
              if (src) {
                elements.push({ kind: 'image', ...box, src });
              }
            }
          } else if (node.localName === 'graphicFrame') {
            const xfrm = getDirectChildByLocalName(node, 'xfrm');
            const box = parseTransformBox(xfrm, deckW, deckH);
            const tblEls = getElementsByLocalName(node, 'tbl');
            if (box && tblEls.length > 0) {
              const trEls = getDirectChildrenByLocalName(tblEls[0], 'tr');
              const rows: string[][] = [];
              for (const tr of trEls.slice(0, 30)) {
                const tcEls = getDirectChildrenByLocalName(tr, 'tc');
                const rowCells: string[] = [];
                for (const tc of tcEls.slice(0, 16)) {
                  const tEls = getElementsByLocalName(tc, 't');
                  const cellText = tEls.map((el) => el.textContent || '').join(' ').trim();
                  rowCells.push(cellText);
                  if (cellText) plainChunks.push(cellText);
                }
                if (rowCells.length > 0) rows.push(rowCells);
              }
              if (rows.length > 0) {
                elements.push({ kind: 'table', ...box, rows });
              }
            }
          }
        }
      };

      await collectTreeNodes(spTree);

      // Extract optional speaker notes
      let notesText: string | undefined;
      for (const relTarget of Object.values(slideRels)) {
        if (relTarget.toLowerCase().includes('notesslide') && relTarget.toLowerCase().endsWith('.xml')) {
          const notesXml = await readTextEntry(relTarget);
          if (notesXml) {
            const notesDoc = new DOMParser().parseFromString(notesXml, 'application/xml');
            const textNodes = getElementsByLocalName(notesDoc, 't')
              .map((el) => (el.textContent || '').trim())
              .filter(Boolean);
            if (textNodes.length > 0) {
              notesText = textNodes.join(' ');
            }
          }
          break;
        }
      }

      slides.push({
        slideNumber: idx + 1,
        backgroundHex,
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

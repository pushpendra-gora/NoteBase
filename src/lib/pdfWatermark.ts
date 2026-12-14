'use client';

import { PDFDocument, degrees } from 'pdf-lib';
import { isPdfFile, validateFileMetadataOnly } from './fileValidation';

const DEFAULT_WATERMARK_OPACITY = 0.1; // Subtle 10% opacity so text & diagrams stay 100% crisp
let cachedTransparentLogoBytes: Uint8Array | null = null;
let inflightLogoPromise: Promise<Uint8Array> | null = null;

/**
 * Loads `/logo.png` strictly in the browser and converts light/white card pixels to transparent
 * so only the clean NoteBase emblem is stamped over PDF pages without obscuring text or diagrams.
 */
async function getTransparentLogoPngBytes(): Promise<Uint8Array> {
  if (cachedTransparentLogoBytes) {
    return cachedTransparentLogoBytes;
  }
  if (inflightLogoPromise) {
    return inflightLogoPromise;
  }

  inflightLogoPromise = (async () => {
    const res = await fetch('/logo.png?v=4', { cache: 'force-cache' });
    if (!res.ok) {
      throw new Error('Could not load NoteBase logo for PDF watermarking.');
    }
    const rawBytes = new Uint8Array(await res.arrayBuffer());

    // Process through offscreen HTML5 Canvas to remove white card background & outer border
    try {
      if (typeof document !== 'undefined' && typeof Image !== 'undefined') {
        const blobUrl = URL.createObjectURL(new Blob([rawBytes], { type: 'image/png' }));
        try {
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error('Image decode failed'));
            el.src = blobUrl;
          });

          const w = img.naturalWidth || img.width || 512;
          const h = img.naturalHeight || img.height || 512;
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, w, h);
            const imgData = ctx.getImageData(0, 0, w, h);
            const data = imgData.data;

            for (let i = 0; i < data.length; i += 4) {
              const r = data[i];
              const g = data[i + 1];
              const b = data[i + 2];
              const a = data[i + 3];
              if (a === 0) continue;

              const lum = 0.299 * r + 0.587 * g + 0.114 * b;
              // Remove pure white & faint grey rounded-border background; keep dark NoteBase emblem smooth
              if (lum >= 200) {
                data[i + 3] = 0;
              } else if (lum > 110) {
                const factor = Math.max(0, Math.min(1, (200 - lum) / 90));
                data[i + 3] = Math.round(a * factor);
              }
            }

            ctx.putImageData(imgData, 0, 0);
            const pngBlob = await new Promise<Blob | null>((resolve) =>
              canvas.toBlob((out) => resolve(out), 'image/png')
            );
            if (pngBlob && pngBlob.size > 0) {
              const processed = new Uint8Array(await pngBlob.arrayBuffer());
              cachedTransparentLogoBytes = processed;
              return processed;
            }
          }
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      }
    } catch {
      // Fallback cleanly to raw PNG bytes if canvas processing is unavailable
    }

    cachedTransparentLogoBytes = null;
    return rawBytes;
  })();

  try {
    return await inflightLogoPromise;
  } finally {
    inflightLogoPromise = null;
  }
}

/**
 * Client-side ONLY (zero Vercel traffic): stamps a subtle, centered NoteBase logo watermark
 * onto every page of a PDF file while keeping vector text, fonts, and embedded image quality 100% intact.
 * Non-PDF files (Images, HTML) are returned completely untouched.
 */
export async function addNoteBaseLogoWatermark(
  file: File,
  options?: {
    opacity?: number;
    onProgress?: (donePages: number, totalPages: number) => void;
  }
): Promise<File> {
  if (typeof window === 'undefined' || !file) {
    return file;
  }

  const fileMeta = validateFileMetadataOnly(file.name, file.type, file.size);
  const looksLikePdf = isPdfFile(file.name, file.type) || fileMeta.category === 'pdf';
  if (!looksLikePdf) {
    return file;
  }

  const pdfBuffer = await file.arrayBuffer();
  const headerSlice = new TextDecoder('latin1').decode(new Uint8Array(pdfBuffer, 0, Math.min(1024, pdfBuffer.byteLength)));
  if (!headerSlice.includes('%PDF-')) {
    return file;
  }

  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(pdfBuffer, {
      ignoreEncryption: false,
      updateMetadata: false,
    });
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('encrypt') || msg.includes('password')) {
      throw new Error(
        'This PDF is password-protected / encrypted. Please remove the PDF lock (or Print -> Save as PDF) before uploading.'
      );
    }
    throw new Error('Could not process this PDF file for watermarking. Please verify the PDF is valid.');
  }

  if (pdfDoc.isEncrypted) {
    throw new Error(
      'This PDF is password-protected / encrypted. Please remove the PDF lock (or Print -> Save as PDF) before uploading.'
    );
  }

  const logoBytes = await getTransparentLogoPngBytes();
  const logoImage = await pdfDoc.embedPng(logoBytes);
  const pages = pdfDoc.getPages();
  const totalPages = pages.length;
  const opacity = options?.opacity ?? DEFAULT_WATERMARK_OPACITY;

  // Shared q / Q streams isolate any unclosed CTM, scale, flip, or clip state per page
  const qStream = totalPages > 0 ? pdfDoc.context.register(pdfDoc.context.stream('q\n')) : null;
  const QStream = totalPages > 0 ? pdfDoc.context.register(pdfDoc.context.stream('\nQ\n')) : null;

  for (let i = 0; i < totalPages; i++) {
    const page = pages[i];
    if (qStream && QStream) {
      try {
        page.node.wrapContentStreams(qStream, QStream);
      } catch {
        // Ignore if page has no existing content streams
      }
    }
    const box = page.getCropBox() || page.getMediaBox();
    const rawBoxX = Number.isFinite(box.x) ? box.x : 0;
    const rawBoxY = Number.isFinite(box.y) ? box.y : 0;
    const rawBoxW = Number.isFinite(box.width) && box.width !== 0 ? box.width : page.getWidth();
    const rawBoxH = Number.isFinite(box.height) && box.height !== 0 ? box.height : page.getHeight();
    const boxX = Math.min(rawBoxX, rawBoxX + rawBoxW);
    const boxY = Math.min(rawBoxY, rawBoxY + rawBoxH);
    const boxW = Math.abs(rawBoxW);
    const boxH = Math.abs(rawBoxH);

    const angle = (((page.getRotation()?.angle ?? 0) % 360) + 360) % 360;
    const minDim = Math.min(boxW, boxH);
    const targetSize = Math.max(72, Math.min(minDim * 0.42, 300));
    const scaled = logoImage.scaleToFit(targetSize, targetSize);
    const drawW = scaled.width;
    const drawH = scaled.height;

    const cx = boxX + boxW / 2;
    const cy = boxY + boxH / 2;

    let drawX = cx - drawW / 2;
    let drawY = cy - drawH / 2;

    if (angle === 90) {
      drawX = cx + drawH / 2;
      drawY = cy - drawW / 2;
    } else if (angle === 180) {
      drawX = cx + drawW / 2;
      drawY = cy + drawH / 2;
    } else if (angle === 270) {
      drawX = cx - drawH / 2;
      drawY = cy + drawW / 2;
    }

    page.drawImage(logoImage, {
      x: drawX,
      y: drawY,
      width: drawW,
      height: drawH,
      opacity,
      ...(angle ? { rotate: degrees(angle) } : {}),
    });

    if (i === totalPages - 1 || i % 15 === 14) {
      options?.onProgress?.(i + 1, totalPages);
      if (i + 1 < totalPages) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
  }

  const watermarkedBytes = await pdfDoc.save({ useObjectStreams: true });
  const fileBuffer: ArrayBuffer =
    watermarkedBytes.buffer instanceof ArrayBuffer &&
    watermarkedBytes.byteOffset === 0 &&
    watermarkedBytes.byteLength === watermarkedBytes.buffer.byteLength
      ? watermarkedBytes.buffer
      : watermarkedBytes.slice().buffer;

  return new File([fileBuffer], file.name, {
    type: 'application/pdf',
    lastModified: file.lastModified || Date.now(),
  });
}

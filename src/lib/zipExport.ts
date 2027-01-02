/**
 * Lightweight client-side PKZIP 2.0 (STORE method, CRC-32, UTF-8 filenames) builder
 * for bundling multiple downloaded materials into a single `.zip` archive without
 * extra runtime dependencies.
 */

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(d: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Sanitizes and deduplicates a filename inside a ZIP archive (no path traversal or illegal chars).
 */
export function deduplicateZipFilename(rawName: string, usedNames: Set<string>): string {
  const cleaned = (rawName || 'file')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[/\\?%*:|"<>]/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/\s+/g, ' ')
    .trim();

  const safeBaseName = cleaned && cleaned !== '.' ? cleaned : 'file';
  const dotIdx = safeBaseName.lastIndexOf('.');
  const hasExt = dotIdx > 0 && dotIdx < safeBaseName.length - 1;
  const rawStem = hasExt ? safeBaseName.slice(0, dotIdx) : safeBaseName;
  const ext = hasExt ? safeBaseName.slice(dotIdx).slice(0, 16) : '';
  const stem = rawStem.slice(0, 160).trim() || 'file';

  let candidate = `${stem}${ext}`;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${stem} (${counter})${ext}`;
    counter += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Builds a valid standard `.zip` Blob containing all supplied entries.
 */
export function createZipBlob(entries: ZipEntryInput[]): Blob {
  const encoder = new TextEncoder();
  const usedNames = new Set<string>();
  const { dosTime, dosDate } = toDosTimeDate(new Date());

  const prepared = entries.map((entry) => {
    const uniqueName = deduplicateZipFilename(entry.name, usedNames);
    const nameBytes = encoder.encode(uniqueName);
    const crc = computeCrc32(entry.data);
    return {
      nameBytes,
      data: entry.data,
      crc,
      localHeaderOffset: 0,
    };
  });

  let localSectionSize = 0;
  let centralSectionSize = 0;
  for (const item of prepared) {
    localSectionSize += 30 + item.nameBytes.length + item.data.byteLength;
    centralSectionSize += 46 + item.nameBytes.length;
  }

  const totalSize = localSectionSize + centralSectionSize + 22;
  const buffer = new ArrayBuffer(totalSize);
  const out = new Uint8Array(buffer);
  const view = new DataView(buffer);

  let offset = 0;
  for (const item of prepared) {
    item.localHeaderOffset = offset;
    view.setUint32(offset, 0x04034b50, true); // Local file header signature
    view.setUint16(offset + 4, 20, true); // Version needed to extract (2.0)
    view.setUint16(offset + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(offset + 8, 0, true); // Compression method: STORE
    view.setUint16(offset + 10, dosTime, true);
    view.setUint16(offset + 12, dosDate, true);
    view.setUint32(offset + 14, item.crc, true);
    view.setUint32(offset + 18, item.data.byteLength, true);
    view.setUint32(offset + 22, item.data.byteLength, true);
    view.setUint16(offset + 26, item.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // Extra field length
    out.set(item.nameBytes, offset + 30);
    out.set(item.data, offset + 30 + item.nameBytes.length);
    offset += 30 + item.nameBytes.length + item.data.byteLength;
  }

  const centralStartOffset = offset;
  for (const item of prepared) {
    view.setUint32(offset, 0x02014b50, true); // Central directory header signature
    view.setUint16(offset + 4, 20, true); // Version made by
    view.setUint16(offset + 6, 20, true); // Version needed
    view.setUint16(offset + 8, 0x0800, true); // UTF-8 filename flag
    view.setUint16(offset + 10, 0, true); // Compression method: STORE
    view.setUint16(offset + 12, dosTime, true);
    view.setUint16(offset + 14, dosDate, true);
    view.setUint32(offset + 16, item.crc, true);
    view.setUint32(offset + 20, item.data.byteLength, true);
    view.setUint32(offset + 24, item.data.byteLength, true);
    view.setUint16(offset + 28, item.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true); // Extra field length
    view.setUint16(offset + 32, 0, true); // File comment length
    view.setUint16(offset + 34, 0, true); // Disk number start
    view.setUint16(offset + 36, 0, true); // Internal file attributes
    view.setUint32(offset + 38, 0, true); // External file attributes
    view.setUint32(offset + 42, item.localHeaderOffset, true);
    out.set(item.nameBytes, offset + 46);
    offset += 46 + item.nameBytes.length;
  }

  // End of Central Directory Record
  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, prepared.length, true);
  view.setUint16(offset + 10, prepared.length, true);
  view.setUint32(offset + 12, centralSectionSize, true);
  view.setUint32(offset + 16, centralStartOffset, true);
  view.setUint16(offset + 20, 0, true);

  return new Blob([buffer], { type: 'application/zip' });
}

/**
 * Triggers a single clean file download from a generated Blob.
 * In Android APK WebView, routes through NoteBaseAndroid.saveBase64ToDownloads
 * because WebView DownloadListener blocks `blob:` URLs.
 */
import {
  NoteBaseWindow,
  isAndroidBridgeReady,
  isAndroidStudentApp,
} from './offlineCache';

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  if (typeof window === 'undefined') return;

  if (isAndroidStudentApp() && isAndroidBridgeReady()) {
    const bridge = (window as NoteBaseWindow).NoteBaseAndroid;
    if (bridge?.saveBase64ToDownloads) {
      if (blob.size > 35 * 1024 * 1024) {
        alert('Export exceeds 35 MB Android offline save limit. Select fewer files or use Web/Desktop.');
        return;
      }
      const reader = new FileReader();
      reader.onloadend = () => {
        try {
          const result = typeof reader.result === 'string' ? reader.result : '';
          const commaIdx = result.indexOf(',');
          const base64Data = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
          if (base64Data) {
            bridge.saveBase64ToDownloads!(
              base64Data,
              fileName,
              blob.type || 'application/octet-stream'
            );
          }
        } catch {}
      };
      reader.readAsDataURL(blob);
      return;
    }
  }

  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    try {
      URL.revokeObjectURL(blobUrl);
    } catch {}
  }, 15_000);
}

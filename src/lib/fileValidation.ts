export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024; // 500 MB
export const MAX_HTML_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB max for HTML study notes

export type AllowedFileCategory = 'pdf' | 'image' | 'html' | 'pptx' | 'excel' | 'text';

export const ALLOWED_FILE_INPUT_ACCEPT =
  '.pdf,.png,.jpg,.jpeg,.webp,.gif,.html,.htm,.pptx,.ppt,.xlsx,.xls,.csv,.txt,application/pdf,image/png,image/jpeg,image/webp,image/gif,text/html,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv,text/plain';

const ALLOWED_EXTENSIONS = new Set([
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'html',
  'htm',
  'pptx',
  'ppt',
  'xlsx',
  'xls',
  'csv',
  'txt',
]);

const EXTENSION_MIME_MAP: Record<string, { category: AllowedFileCategory; defaultMime: string; allowedMimes: string[] }> = {
  pdf: {
    category: 'pdf',
    defaultMime: 'application/pdf',
    allowedMimes: ['application/pdf', 'application/x-pdf', ''],
  },
  png: {
    category: 'image',
    defaultMime: 'image/png',
    allowedMimes: ['image/png', ''],
  },
  jpg: {
    category: 'image',
    defaultMime: 'image/jpeg',
    allowedMimes: ['image/jpeg', 'image/jpg', 'image/pjpeg', ''],
  },
  jpeg: {
    category: 'image',
    defaultMime: 'image/jpeg',
    allowedMimes: ['image/jpeg', 'image/jpg', 'image/pjpeg', ''],
  },
  webp: {
    category: 'image',
    defaultMime: 'image/webp',
    allowedMimes: ['image/webp', ''],
  },
  gif: {
    category: 'image',
    defaultMime: 'image/gif',
    allowedMimes: ['image/gif', ''],
  },
  html: {
    category: 'html',
    defaultMime: 'text/html',
    allowedMimes: ['text/html', 'application/xhtml+xml', ''],
  },
  htm: {
    category: 'html',
    defaultMime: 'text/html',
    allowedMimes: ['text/html', 'application/xhtml+xml', ''],
  },
  pptx: {
    category: 'pptx',
    defaultMime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    allowedMimes: [
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'application/vnd.ms-powerpoint',
      'application/zip',
      'application/x-zip-compressed',
      '',
    ],
  },
  ppt: {
    category: 'pptx',
    defaultMime: 'application/vnd.ms-powerpoint',
    allowedMimes: [
      'application/vnd.ms-powerpoint',
      'application/powerpoint',
      'application/mspowerpoint',
      'application/x-mspowerpoint',
      '',
    ],
  },
  xlsx: {
    category: 'excel',
    defaultMime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    allowedMimes: [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
      'application/zip',
      'application/x-zip-compressed',
      '',
    ],
  },
  xls: {
    category: 'excel',
    defaultMime: 'application/vnd.ms-excel',
    allowedMimes: [
      'application/vnd.ms-excel',
      'application/msexcel',
      'application/x-msexcel',
      'application/x-ms-excel',
      'application/xls',
      '',
    ],
  },
  csv: {
    category: 'excel',
    defaultMime: 'text/csv',
    allowedMimes: ['text/csv', 'application/csv', 'text/x-csv', 'application/vnd.ms-excel', 'text/plain', ''],
  },
  txt: {
    category: 'text',
    defaultMime: 'text/plain',
    allowedMimes: ['text/plain', ''],
  },
};

export interface FileValidationResult {
  valid: boolean;
  category?: AllowedFileCategory;
  extension?: string;
  canonicalMime?: string;
  error?: string;
}

export function getFileExtension(fileName: string): string {
  const clean = (fileName || '').trim().split('#')[0].split('?')[0];
  if (!clean) return '';

  let targetSegment = clean;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(clean)) {
    try {
      const parsed = new URL(clean);
      const parts = parsed.pathname.split('/').filter(Boolean);
      targetSegment = parts.length > 0 ? parts[parts.length - 1] : '';
    } catch {
      const parts = clean.split(/[/\\]/).filter(Boolean);
      targetSegment = parts.length > 0 ? parts[parts.length - 1] : '';
    }
  } else if (clean.includes('/') || clean.includes('\\')) {
    const parts = clean.split(/[/\\]/).filter(Boolean);
    targetSegment = parts.length > 0 ? parts[parts.length - 1] : '';
  }

  const lastDot = targetSegment.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === targetSegment.length - 1) return '';
  return targetSegment.slice(lastDot + 1).toLowerCase();
}

export function isAllowedExtension(ext?: string): boolean {
  if (!ext) return false;
  return ALLOWED_EXTENSIONS.has(ext.toLowerCase());
}

export function hasAllowedFileExtension(fileName?: string): boolean {
  const ext = getFileExtension(fileName || '');
  return Boolean(ext && ALLOWED_EXTENSIONS.has(ext));
}

function inferGoogleWorkspaceExt(raw?: string): string {
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (lower.includes('docs.google.com/spreadsheets/d/')) return 'xlsx';
  if (lower.includes('docs.google.com/presentation/d/')) return 'pptx';
  if (lower.includes('docs.google.com/document/d/')) return 'pdf';
  return '';
}

export function mimeTypeToExtension(mimeType?: string): string {
  const clean = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (!clean || clean === 'application/octet-stream' || clean === 'binary/octet-stream') return '';
  for (const [ext, entry] of Object.entries(EXTENSION_MIME_MAP)) {
    if (entry.defaultMime === clean) return ext;
  }
  for (const [ext, entry] of Object.entries(EXTENSION_MIME_MAP)) {
    if (entry.allowedMimes.includes(clean)) return ext;
  }
  return '';
}

export function isPdfFile(fileName?: string, mimeType?: string): boolean {
  const ext = getFileExtension(fileName || '');
  if (ext === 'pdf') return true;
  const normalizedMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  const isPdfMime = normalizedMime === 'application/pdf' || normalizedMime === 'application/x-pdf';
  return isPdfMime && !hasAllowedFileExtension(fileName);
}

export function resolveDocumentFilename(title: string, sourceFileName?: string, cachedMimeType?: string): string {
  const cleanTitle = (title || 'document').trim() || 'document';
  const cleanSourceName = (sourceFileName || '').split(/[?#]/)[0].trim();
  const rawSourceExt = getFileExtension(cleanSourceName);
  const sourceExt =
    (rawSourceExt && isAllowedExtension(rawSourceExt) ? rawSourceExt : '') ||
    inferGoogleWorkspaceExt(sourceFileName) ||
    mimeTypeToExtension(cachedMimeType);
  const validSourceExt = sourceExt && ALLOWED_EXTENSIONS.has(sourceExt) ? sourceExt : null;
  if (validSourceExt) {
    const titleExt = getFileExtension(cleanTitle);
    if (titleExt && EXTENSION_MIME_MAP[titleExt]?.category === EXTENSION_MIME_MAP[validSourceExt]?.category) {
      return cleanTitle;
    }
    const baseTitle =
      titleExt && ALLOWED_EXTENSIONS.has(titleExt)
        ? cleanTitle.slice(0, -(titleExt.length + 1)).trim() || 'document'
        : cleanTitle;
    return `${baseTitle}.${validSourceExt}`;
  }
  if (hasAllowedFileExtension(cleanTitle)) {
    return cleanTitle;
  }
  return `${cleanTitle}.pdf`;
}

export function detectPreviewFileCategory(
  title?: string,
  fileUrl?: string,
  filePath?: string,
  cachedMimeType?: string
): AllowedFileCategory {
  const candidates = [title, fileUrl, filePath];
  for (const raw of candidates) {
    if (!raw) continue;
    const withoutQuery = raw.split('#')[0].split('?')[0];
    const rawExt = getFileExtension(withoutQuery);
    const ext = (rawExt && isAllowedExtension(rawExt) ? rawExt : '') || inferGoogleWorkspaceExt(raw);
    if (ext && EXTENSION_MIME_MAP[ext]) {
      return EXTENSION_MIME_MAP[ext].category;
    }
  }
  const mimeExt = mimeTypeToExtension(cachedMimeType);
  if (mimeExt && EXTENSION_MIME_MAP[mimeExt]) {
    return EXTENSION_MIME_MAP[mimeExt].category;
  }
  return 'pdf';
}

export function getDocumentBadgeLabel(
  title?: string,
  fileUrl?: string,
  filePath?: string,
  cachedMimeType?: string
): string {
  for (const raw of [title, fileUrl, filePath]) {
    if (!raw) continue;
    const rawExt = getFileExtension(raw.split('#')[0].split('?')[0]);
    const ext = (rawExt && isAllowedExtension(rawExt) ? rawExt : '') || inferGoogleWorkspaceExt(raw);
    if (ext && EXTENSION_MIME_MAP[ext]) {
      const cat = EXTENSION_MIME_MAP[ext].category;
      if (cat === 'image') return 'IMG';
      if (cat === 'html') return 'HTML';
      return ext.toUpperCase();
    }
  }
  const mimeExt = mimeTypeToExtension(cachedMimeType);
  if (mimeExt && EXTENSION_MIME_MAP[mimeExt]) {
    const cat = EXTENSION_MIME_MAP[mimeExt].category;
    if (cat === 'image') return 'IMG';
    if (cat === 'html') return 'HTML';
    return mimeExt.toUpperCase();
  }
  return 'PDF';
}

export function validateFileMetadataOnly(
  fileName: string,
  mimeType?: string,
  fileSize?: number
): FileValidationResult {
  const cleanName = (fileName || '').trim();
  if (!cleanName) {
    return { valid: false, error: 'File name is missing.' };
  }

  const normalizedMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  let ext = getFileExtension(cleanName);

  // Treat non-extension dot fragments (e.g. "Ch.1 Notes", "B.Tech", "v1.0") as extensionless when a valid allowed MIME is provided
  const hasAllowedMime =
    Boolean(normalizedMime) &&
    Object.values(EXTENSION_MIME_MAP).some((entry) => entry.allowedMimes.includes(normalizedMime));
  if (ext && !ALLOWED_EXTENSIONS.has(ext) && hasAllowedMime) {
    ext = '';
  }

  // Android content providers sometimes supply extensionless display names paired with a valid MIME type.
  // Match canonical defaultMime first so shared fallbacks (text/plain on csv, vnd.ms-excel on xlsx, vnd.ms-powerpoint on pptx) do not shadow txt/xls/ppt.
  if (!ext && normalizedMime) {
    const exactDefaultEntry = Object.entries(EXTENSION_MIME_MAP).find(
      ([, entry]) => entry.defaultMime === normalizedMime
    );
    const inferredEntry =
      exactDefaultEntry ||
      Object.entries(EXTENSION_MIME_MAP).find(([, entry]) =>
        entry.allowedMimes.includes(normalizedMime)
      );
    if (inferredEntry) {
      ext = inferredEntry[0];
    }
  }

  if (!ext || !ALLOWED_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error:
        'Invalid file type! Only PDF (.pdf), Image (.png, .jpg, .jpeg, .webp, .gif), HTML (.html, .htm), PowerPoint (.pptx, .ppt), Excel (.xlsx, .xls, .csv), and Text (.txt) files are allowed.',
    };
  }

  const rule = EXTENSION_MIME_MAP[ext];
  const isGenericBinaryMime =
    normalizedMime === '' ||
    normalizedMime === 'application/octet-stream' ||
    normalizedMime === 'binary/octet-stream';

  // Reject when caller explicitly passes an unrelated/dangerous MIME type; allow generic octet-stream from OS/Android pickers (content bytes verified separately)
  if (!isGenericBinaryMime && !rule.allowedMimes.includes(normalizedMime)) {
    return {
      valid: false,
      error: `File MIME type (${normalizedMime}) does not match .${ext}. Only verified PDF, Image, HTML, PPTX, Excel, or TXT files are allowed.`,
    };
  }

  if (typeof fileSize === 'number') {
    if (!Number.isFinite(fileSize) || fileSize <= 0) {
      return { valid: false, error: 'Selected file is empty.' };
    }
    const maxLimit = rule.category === 'html' ? MAX_HTML_UPLOAD_BYTES : MAX_UPLOAD_BYTES;
    if (fileSize > maxLimit) {
      return {
        valid: false,
        error:
          rule.category === 'html'
            ? 'HTML study note exceeds the maximum 25 MB upload limit.'
            : 'File exceeds the maximum 500 MB Google Drive upload limit.',
      };
    }
  }

  return {
    valid: true,
    category: rule.category,
    extension: ext,
    canonicalMime: rule.defaultMime,
  };
}

function startsWithBytes(bytes: Uint8Array, prefix: number[], offset = 0): boolean {
  if (bytes.length < offset + prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[offset + i] !== prefix[i]) return false;
  }
  return true;
}

function startsWithAscii(bytes: Uint8Array, text: string, offset = 0): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function looksLikeBinaryExecutableOrArchive(bytes: Uint8Array): boolean {
  // MZ (Windows PE/EXE), ELF, ZIP/JAR/DOCX (PK), RAR, 7z, Mach-O
  if (startsWithAscii(bytes, 'MZ')) return true;
  if (startsWithBytes(bytes, [0x7f, 0x45, 0x4c, 0x46])) return true; // \x7FELF
  if (startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04])) return true; // PK..
  if (startsWithAscii(bytes, 'Rar!')) return true;
  if (startsWithBytes(bytes, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return true; // 7z
  return false;
}

/**
 * Verifies file extension + MIME + actual binary magic bytes / HTML text signature.
 * Can run in both browser and Node.js server using the first up to 4 KB of the file.
 */
export function inspectFileSignatureAndContent(
  fileName: string,
  mimeType: string | undefined,
  headBytes: Uint8Array,
  fileSize?: number
): FileValidationResult {
  const metaCheck = validateFileMetadataOnly(fileName, mimeType, fileSize);
  if (!metaCheck.valid || !metaCheck.extension || !metaCheck.category) {
    return metaCheck;
  }

  if (!headBytes || headBytes.length === 0) {
    return { valid: false, error: 'File content is empty or unreadable.' };
  }

  const ext = metaCheck.extension;
  const headerAsciiPreview = new TextDecoder('utf-8', { fatal: false })
    .decode(headBytes.subarray(0, Math.min(headBytes.length, 2048)))
    .toLowerCase();

  if (ext === 'pdf') {
    const hasBom = startsWithBytes(headBytes, [0xef, 0xbb, 0xbf], 0);
    const startsPdf =
      startsWithAscii(headBytes, '%PDF-', 0) || (hasBom && startsWithAscii(headBytes, '%PDF-', 3));
    if (!startsPdf) {
      return {
        valid: false,
        error: 'Fake or corrupted PDF rejected: file content must begin with %PDF-.',
      };
    }
    return metaCheck;
  }

  if (ext === 'png') {
    const isPng = startsWithBytes(headBytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (!isPng) {
      return {
        valid: false,
        error: 'Fake or corrupted PNG rejected: invalid PNG image header.',
      };
    }
    return metaCheck;
  }

  if (ext === 'jpg' || ext === 'jpeg') {
    const isJpeg = startsWithBytes(headBytes, [0xff, 0xd8, 0xff]);
    if (!isJpeg) {
      return {
        valid: false,
        error: 'Fake or corrupted JPEG rejected: invalid JPG/JPEG image header.',
      };
    }
    return metaCheck;
  }

  if (ext === 'gif') {
    const isGif = startsWithAscii(headBytes, 'GIF87a') || startsWithAscii(headBytes, 'GIF89a');
    if (!isGif || headerAsciiPreview.includes('<script') || headerAsciiPreview.includes('<html')) {
      return {
        valid: false,
        error: 'Fake or polyglot GIF rejected: invalid GIF image header.',
      };
    }
    return metaCheck;
  }

  if (ext === 'webp') {
    const isWebp = startsWithAscii(headBytes, 'RIFF', 0) && startsWithAscii(headBytes, 'WEBP', 8);
    if (!isWebp) {
      return {
        valid: false,
        error: 'Fake or corrupted WEBP rejected: invalid WEBP image header.',
      };
    }
    return metaCheck;
  }

  if (ext === 'html' || ext === 'htm') {
    if (looksLikeBinaryExecutableOrArchive(headBytes) || startsWithAscii(headBytes, '%PDF-')) {
      return {
        valid: false,
        error: 'Invalid HTML file rejected: binary/archive content disguised as HTML.',
      };
    }
    // Reject NUL bytes (binary file)
    for (let i = 0; i < headBytes.length; i++) {
      if (headBytes[i] === 0x00) {
        return {
          valid: false,
          error: 'Invalid HTML file rejected: contains binary NUL bytes.',
        };
      }
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(headBytes).trim();
    const hasHtmlTag =
      /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|<(?:div|p|h[1-6]|section|article|main|header|footer|nav|table|ul|ol|style|meta|title|link|span|a|img|svg|form|canvas|template)[\s>/]/i.test(
        text
      );
    if (!hasHtmlTag) {
      return {
        valid: false,
        error: 'Invalid HTML file rejected: file does not contain valid HTML markup.',
      };
    }
    return metaCheck;
  }

  if (ext === 'pptx' || ext === 'xlsx') {
    const isZipContainer = startsWithBytes(headBytes, [0x50, 0x4b, 0x03, 0x04]);
    if (!isZipContainer) {
      return {
        valid: false,
        error: `Fake or corrupted .${ext.toUpperCase()} rejected: invalid Office Open XML package header.`,
      };
    }
    return metaCheck;
  }

  if (ext === 'ppt' || ext === 'xls') {
    const isOle2 = startsWithBytes(headBytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const isSpreadsheetXml =
      ext === 'xls' &&
      !looksLikeBinaryExecutableOrArchive(headBytes) &&
      headerAsciiPreview.trimStart().startsWith('<?xml') &&
      (headerAsciiPreview.includes('<workbook') || headerAsciiPreview.includes('spreadsheet'));
    const hasBinaryNul = headBytes.some((b) => b === 0x00);
    if (!isOle2 && !(isSpreadsheetXml && !hasBinaryNul)) {
      return {
        valid: false,
        error: `Fake or corrupted .${ext.toUpperCase()} rejected: invalid Microsoft Office binary header.`,
      };
    }
    return metaCheck;
  }

  if (ext === 'txt' || ext === 'csv') {
    if (looksLikeBinaryExecutableOrArchive(headBytes) || startsWithAscii(headBytes, '%PDF-')) {
      return {
        valid: false,
        error: `Invalid .${ext.toUpperCase()} file rejected: binary/archive content disguised as ${ext.toUpperCase()}.`,
      };
    }
    const hasUtf16Bom =
      startsWithBytes(headBytes, [0xff, 0xfe]) || startsWithBytes(headBytes, [0xfe, 0xff]);
    if (!hasUtf16Bom) {
      for (let i = 0; i < headBytes.length; i++) {
        if (headBytes[i] === 0x00) {
          return {
            valid: false,
            error: `Invalid .${ext.toUpperCase()} file rejected: contains binary NUL bytes.`,
          };
        }
      }
    }
    return metaCheck;
  }

  return {
    valid: false,
    error: 'Unsupported file type. Only PDF, Image, HTML, PPTX/PPT, Excel (.xlsx/.xls/.csv), and TXT files are allowed.',
  };
}

/**
 * Browser-side File validator: inspects first 4 KB + extension + MIME + 500 MB size cap.
 */
export async function validateUploadFileClient(file: File): Promise<FileValidationResult & { headBase64?: string }> {
  const metaCheck = validateFileMetadataOnly(file.name, file.type, file.size);
  if (!metaCheck.valid) {
    return metaCheck;
  }

  try {
    const sliceLimit = metaCheck.category === 'html' ? MAX_HTML_UPLOAD_BYTES : 4096;
    const slice = file.slice(0, sliceLimit);
    const buf = await slice.arrayBuffer();
    const headBytes = new Uint8Array(buf);
    const inspected = inspectFileSignatureAndContent(file.name, file.type, headBytes, file.size);
    return inspected;
  } catch {
    return { valid: false, error: 'Failed to read and verify selected file.' };
  }
}

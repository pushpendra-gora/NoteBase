export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024; // 500 MB
export const MAX_HTML_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB max for HTML study notes

export type AllowedFileCategory = 'pdf' | 'image' | 'html' | 'pptx' | 'excel' | 'word' | 'text';

export const ALLOWED_FILE_INPUT_ACCEPT =
  '.pdf,.png,.jpg,.jpeg,.webp,.gif,.html,.htm,.pptx,.ppt,.xlsx,.xls,.csv,.docx,.doc,.txt,application/pdf,image/png,image/jpeg,image/webp,image/gif,text/html,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/msword,text/plain';

const BLOCKED_DANGEROUS_EXTENSIONS = new Set([
  'svg', 'svgz', 'exe', 'dll', 'msi', 'msp', 'com', 'bat', 'cmd', 'ps1', 'vbs', 'vbe',
  'js', 'mjs', 'cjs', 'jse', 'wsf', 'wsh', 'hta', 'reg', 'lnk', 'pif', 'cpl', 'scr',
  'apk', 'aab', 'jar', 'war', 'ear', 'class', 'dex', 'so', 'dylib', 'elf', 'bin',
  'sh', 'bash', 'zsh', 'py', 'php', 'phtml', 'asp', 'aspx', 'jsp',
  'docm', 'dotm', 'xlsm', 'xltm', 'xlam', 'pptm', 'potm', 'ppam', 'ppsm', 'sldm',
  'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'img', 'dmg', 'pkg', 'deb', 'rpm',
  'xml', 'xhtml', 'mhtml', 'mht', 'swf',
]);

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
  'docx',
  'doc',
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
  docx: {
    category: 'word',
    defaultMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    allowedMimes: [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/msword',
      'application/zip',
      'application/x-zip-compressed',
      '',
    ],
  },
  doc: {
    category: 'word',
    defaultMime: 'application/msword',
    allowedMimes: [
      'application/msword',
      'application/vnd.ms-word',
      'application/x-msword',
      'application/rtf',
      'text/rtf',
      '',
    ],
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
  const workspaceExt = inferGoogleWorkspaceExt(sourceFileName);
  const sourceExt =
    workspaceExt ||
    (rawSourceExt && isAllowedExtension(rawSourceExt) ? rawSourceExt : '') ||
    mimeTypeToExtension(cachedMimeType);
  const validSourceExt = sourceExt && ALLOWED_EXTENSIONS.has(sourceExt) ? sourceExt : null;
  if (validSourceExt) {
    const titleExt = getFileExtension(cleanTitle);
    if (titleExt === validSourceExt) {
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
  for (const raw of [fileUrl, filePath]) {
    const wsExt = inferGoogleWorkspaceExt(raw);
    if (wsExt && EXTENSION_MIME_MAP[wsExt]) {
      return EXTENSION_MIME_MAP[wsExt].category;
    }
  }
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
  for (const raw of [fileUrl, filePath]) {
    const wsExt = inferGoogleWorkspaceExt(raw);
    if (wsExt && EXTENSION_MIME_MAP[wsExt]) {
      return wsExt.toUpperCase();
    }
  }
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

  if (ext && BLOCKED_DANGEROUS_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error: `Blocked file extension (.${ext.toUpperCase()}): this file type is not permitted.`,
    };
  }

  // Treat purely numeric or known prose fragments (e.g. "Ch.1", "v1.0", "B.Tech") as extensionless ONLY when paired with a non-dangerous fragment & allowed MIME
  const hasAllowedMime =
    Boolean(normalizedMime) &&
    Object.values(EXTENSION_MIME_MAP).some((entry) => entry.allowedMimes.includes(normalizedMime));
  if (ext && !ALLOWED_EXTENSIONS.has(ext) && hasAllowedMime && (/^\d+$/.test(ext) || ext === 'tech')) {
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
        'Invalid file type! Only PDF (.pdf), Image (.png, .jpg, .jpeg, .webp, .gif), HTML (.html, .htm), Word (.docx, .doc), PowerPoint (.pptx, .ppt), Excel (.xlsx, .xls, .csv), and Text (.txt) files are allowed.',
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
      error: `File MIME type (${normalizedMime}) does not match .${ext}. Only verified PDF, Image, HTML, Word, PPTX, Excel, or TXT files are allowed.`,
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

export function hasExecutableSignature(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 2) return false;
  // Windows PE/MZ, ELF, RAR, 7z, Mach-O, Unix #! script
  if (startsWithAscii(bytes, 'MZ')) return true;
  if (startsWithBytes(bytes, [0x7f, 0x45, 0x4c, 0x46])) return true;
  if (startsWithAscii(bytes, 'Rar!')) return true;
  if (startsWithBytes(bytes, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return true;
  if (
    startsWithBytes(bytes, [0xfe, 0xed, 0xfa, 0xce]) ||
    startsWithBytes(bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWithBytes(bytes, [0xce, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(bytes, [0xcf, 0xfa, 0xed, 0xfe])
  ) {
    return true;
  }
  if (startsWithAscii(bytes, '#!/')) return true;
  return false;
}

function looksLikeBinaryExecutableOrArchive(bytes: Uint8Array): boolean {
  if (hasExecutableSignature(bytes)) return true;
  if (startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04])) return true; // PK..
  return false;
}

const DANGEROUS_ZIP_ENTRY_EXT_REGEX =
  /\.(?:exe|dll|msi|msp|apk|jar|bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|scr|com|sh|bash|elf|lnk|hta|reg|pif|cpl)$/i;

export function inspectOoxmlEntries(
  rawEntries: string[],
  expectedExt: 'docx' | 'xlsx' | 'pptx',
  contentTypesXml?: string
): FileValidationResult | null {
  const entries: string[] = [];
  const seenEntries = new Set<string>();
  for (const rawEntry of rawEntries) {
    const slashNorm = rawEntry.replace(/\\/g, '/');
    if (slashNorm.split('/').some((seg) => seg === '..')) {
      return {
        valid: false,
        error: `Blocked .${expectedExt.toUpperCase()}: unsafe ZIP path traversal entry detected.`,
      };
    }
    const clean = slashNorm.replace(/^\/+/, '').toLowerCase();
    if (seenEntries.has(clean)) {
      return {
        valid: false,
        error: `Blocked .${expectedExt.toUpperCase()}: duplicate ZIP entry names detected.`,
      };
    }
    seenEntries.add(clean);
    entries.push(clean);
  }
  const entrySet = seenEntries;

  for (const entry of entries) {
    if (
      entry.includes('vbaproject.bin') ||
      entry.includes('vbadata.xml') ||
      entry.includes('activex/') ||
      entry === 'classes.dex' ||
      entry.endsWith('/classes.dex') ||
      entry === 'androidmanifest.xml' ||
      entry.startsWith('meta-inf/') ||
      DANGEROUS_ZIP_ENTRY_EXT_REGEX.test(entry)
    ) {
      return {
        valid: false,
        error: `Blocked .${expectedExt.toUpperCase()}: file contains active macros, scripts, or executable/archive components.`,
      };
    }
  }

  if (contentTypesXml) {
    const lowerCt = contentTypesXml.toLowerCase();
    if (
      lowerCt.includes('macroenabled') ||
      lowerCt.includes('vbaproject') ||
      lowerCt.includes('<!doctype') ||
      lowerCt.includes('<!entity')
    ) {
      return {
        valid: false,
        error: `Blocked .${expectedExt.toUpperCase()}: macro-enabled or unsafe XML directives detected.`,
      };
    }
  }

  if (!entrySet.has('[content_types].xml')) {
    return {
      valid: false,
      error: `Fake or corrupted .${expectedExt.toUpperCase()} rejected: not a valid Office Open XML document.`,
    };
  }

  const hasWord = entrySet.has('word/document.xml') || entries.some((e) => e.startsWith('word/'));
  const hasExcel = entrySet.has('xl/workbook.xml') || entries.some((e) => e.startsWith('xl/'));
  const hasPptx = entrySet.has('ppt/presentation.xml') || entries.some((e) => e.startsWith('ppt/'));

  if (expectedExt === 'docx' && (!hasWord || hasExcel || hasPptx)) {
    return {
      valid: false,
      error: 'Actual file type does not match .DOCX (file is another Office/ZIP format renamed as .DOCX).',
    };
  }
  if (expectedExt === 'xlsx' && (!hasExcel || hasWord || hasPptx)) {
    return {
      valid: false,
      error: 'Actual file type does not match .XLSX (file is another Office/ZIP format renamed as .XLSX).',
    };
  }
  if (expectedExt === 'pptx' && (!hasPptx || hasWord || hasExcel)) {
    return {
      valid: false,
      error: 'Actual file type does not match .PPTX (file is another Office/ZIP format renamed as .PPTX).',
    };
  }

  return null;
}

export interface ZipCentralDirEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface ZipEocdMeta {
  cdOffset: number;
  cdSize: number;
  totalEntries: number;
  eocdOffsetInTail: number;
}

export function parseZipEocdMeta(tailSource: Uint8Array): ZipEocdMeta | null {
  if (!tailSource || tailSource.length < 22) return null;
  for (let i = tailSource.length - 22; i >= 0; i--) {
    if (
      tailSource[i] === 0x50 &&
      tailSource[i + 1] === 0x4b &&
      tailSource[i + 2] === 0x05 &&
      tailSource[i + 3] === 0x06
    ) {
      const diskNum = tailSource[i + 4] | (tailSource[i + 5] << 8);
      const cdDiskNum = tailSource[i + 6] | (tailSource[i + 7] << 8);
      const totalEntries = tailSource[i + 10] | (tailSource[i + 11] << 8);
      const cdSize = (
        tailSource[i + 12] |
        (tailSource[i + 13] << 8) |
        (tailSource[i + 14] << 16) |
        (tailSource[i + 15] << 24)
      ) >>> 0;
      const cdOffset = (
        tailSource[i + 16] |
        (tailSource[i + 17] << 8) |
        (tailSource[i + 18] << 16) |
        (tailSource[i + 19] << 24)
      ) >>> 0;
      const commentLen = tailSource[i + 20] | (tailSource[i + 21] << 8);
      // Require exact EOF alignment so trailing polyglot data or appended fake EOCDs cannot slip past
      if (i + 22 + commentLen !== tailSource.length) {
        continue;
      }
      if (
        diskNum !== 0 ||
        cdDiskNum !== 0 ||
        cdSize === 0 ||
        cdSize === 0xffffffff ||
        cdOffset === 0xffffffff ||
        totalEntries === 0 ||
        totalEntries === 0xffff
      ) {
        return null;
      }
      return { cdOffset, cdSize, totalEntries, eocdOffsetInTail: i };
    }
  }
  return null;
}

export function extractZipCentralDirectoryEntries(
  cdBytes: Uint8Array,
  expectedCount?: number
): ZipCentralDirEntry[] | null {
  if (!cdBytes || cdBytes.length < 46) return null;
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries: ZipCentralDirEntry[] = [];
  let pos = 0;
  let totalUncompressedBytes = 0;
  const MAX_ZIP_ENTRIES = 20000;
  const MAX_SINGLE_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;
  const MAX_TOTAL_UNCOMPRESSED_BYTES = 300 * 1024 * 1024;
  const MAX_ZIP_EXPANSION_RATIO = 100;
  while (pos + 46 <= cdBytes.length) {
    if (entries.length >= MAX_ZIP_ENTRIES) return null;
    if (
      cdBytes[pos] !== 0x50 ||
      cdBytes[pos + 1] !== 0x4b ||
      cdBytes[pos + 2] !== 0x01 ||
      cdBytes[pos + 3] !== 0x02
    ) {
      return null;
    }
    const method = cdBytes[pos + 10] | (cdBytes[pos + 11] << 8);
    const compressedSize = (
      cdBytes[pos + 20] |
      (cdBytes[pos + 21] << 8) |
      (cdBytes[pos + 22] << 16) |
      (cdBytes[pos + 23] << 24)
    ) >>> 0;
    const uncompressedSize = (
      cdBytes[pos + 24] |
      (cdBytes[pos + 25] << 8) |
      (cdBytes[pos + 26] << 16) |
      (cdBytes[pos + 27] << 24)
    ) >>> 0;
    if (
      uncompressedSize > MAX_SINGLE_UNCOMPRESSED_BYTES ||
      (uncompressedSize > 1024 * 1024 && uncompressedSize / Math.max(1, compressedSize) > MAX_ZIP_EXPANSION_RATIO)
    ) {
      return null;
    }
    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      return null;
    }
    const fnLen = cdBytes[pos + 28] | (cdBytes[pos + 29] << 8);
    const exLen = cdBytes[pos + 30] | (cdBytes[pos + 31] << 8);
    const cmLen = cdBytes[pos + 32] | (cdBytes[pos + 33] << 8);
    const localHeaderOffset = (
      cdBytes[pos + 42] |
      (cdBytes[pos + 43] << 8) |
      (cdBytes[pos + 44] << 16) |
      (cdBytes[pos + 45] << 24)
    ) >>> 0;
    if (pos + 46 + fnLen + exLen + cmLen > cdBytes.length) return null;
    entries.push({
      name: decoder.decode(cdBytes.subarray(pos + 46, pos + 46 + fnLen)),
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    pos += 46 + fnLen + exLen + cmLen;
  }
  if (pos !== cdBytes.length) return null;
  if (typeof expectedCount === 'number' && entries.length !== expectedCount) return null;
  return entries.length > 0 ? entries : null;
}

export function inspectOoxmlXmlPartSafety(
  partName: string,
  xmlText: string,
  expectedExt: 'docx' | 'xlsx' | 'pptx'
): FileValidationResult | null {
  const lower = xmlText.toLowerCase();
  if (/<!(?:doctype|entity)\b/i.test(lower)) {
    return {
      valid: false,
      error: `Blocked .${expectedExt.toUpperCase()}: unsafe XML DOCTYPE/ENTITY declaration detected.`,
    };
  }
  if (partName.toLowerCase().endsWith('.rels') && /targetmode\s*=\s*["']\s*external\s*["']/i.test(lower)) {
    if (/<relationship\b[^>]*type\s*=\s*["'][^"']*\/(?:oleobject|attachedtemplate|frame|subdocument|externallinkpath|officeDocument)/i.test(lower)) {
      return {
        valid: false,
        error: `Blocked .${expectedExt.toUpperCase()}: external template/OLE relationship target is not permitted.`,
      };
    }
  }
  return null;
}

export function extractZipEntryNamesFromSlices(
  headBytes: Uint8Array,
  tailBytes?: Uint8Array,
  totalFileSize?: number
): string[] | null {
  const tailSource = tailBytes && tailBytes.length > 0 ? tailBytes : headBytes;
  const eocd = parseZipEocdMeta(tailSource);
  if (!eocd) return null;
  if (eocd.cdSize > eocd.eocdOffsetInTail) return null;
  if (typeof totalFileSize === 'number') {
    const sliceOffset = tailBytes && tailBytes.length > 0 ? Math.max(0, totalFileSize - tailBytes.length) : 0;
    if (eocd.cdOffset !== sliceOffset + eocd.eocdOffsetInTail - eocd.cdSize) {
      return null;
    }
  }
  const cdSlice = tailSource.subarray(eocd.eocdOffsetInTail - eocd.cdSize, eocd.eocdOffsetInTail);
  const entries = extractZipCentralDirectoryEntries(cdSlice, eocd.totalEntries);
  return entries ? entries.map((e) => e.name) : null;
}

export interface Ole2HeaderInfo {
  sectorSize: number;
  dirStartSector: number;
  dirByteOffset: number;
  difatSectors: number[];
  firstExternalDifatSector: number;
  numDifatSectors: number;
}

export function parseOle2HeaderInfo(headBytes: Uint8Array): Ole2HeaderInfo | null {
  if (!startsWithBytes(headBytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) || headBytes.length < 512) {
    return null;
  }
  const sectorShift = headBytes[30] | (headBytes[31] << 8);
  if (sectorShift < 7 || sectorShift > 16) return null;
  const sectorSize = 1 << sectorShift;
  const readU32 = (pos: number): number =>
    (headBytes[pos] |
      (headBytes[pos + 1] << 8) |
      (headBytes[pos + 2] << 16) |
      (headBytes[pos + 3] << 24)) >>>
    0;
  const dirStartSector = readU32(48);
  if (dirStartSector === 0xfffffffe || dirStartSector === 0xffffffff) return null;
  const dirByteOffset = (dirStartSector + 1) * sectorSize;
  if (!Number.isSafeInteger(dirByteOffset) || dirByteOffset < sectorSize) return null;
  const difatSectors: number[] = [];
  for (let i = 0; i < 109 && 76 + i * 4 + 4 <= headBytes.length; i++) {
    const fatSec = readU32(76 + i * 4);
    if (fatSec === 0xfffffffe || fatSec === 0xffffffff) break;
    difatSectors.push(fatSec);
  }
  const firstExternalDifatSector = readU32(68);
  const numDifatSectors = readU32(72);
  return {
    sectorSize,
    dirStartSector,
    dirByteOffset,
    difatSectors,
    firstExternalDifatSector,
    numDifatSectors,
  };
}

export async function collectOle2DirectoryBytes(
  headBytes: Uint8Array,
  readRange: (start: number, endInclusive: number) => Promise<Uint8Array | null>,
  totalSize?: number
): Promise<Uint8Array | null> {
  const info = parseOle2HeaderInfo(headBytes);
  if (!info || info.difatSectors.length === 0) return null;
  const { sectorSize, dirStartSector, firstExternalDifatSector, numDifatSectors } = info;
  const difatSectors = [...info.difatSectors];
  const fatEntriesPerSector = sectorSize >>> 2;
  const fatSectorCache = new Map<number, Uint8Array>();

  const readSector = async (sectorIdx: number): Promise<Uint8Array | null> => {
    const byteOff = (sectorIdx + 1) * sectorSize;
    if (!Number.isSafeInteger(byteOff) || byteOff < sectorSize) return null;
    if (typeof totalSize === 'number' && byteOff >= totalSize) return null;
    if (byteOff + sectorSize <= headBytes.length) {
      return headBytes.subarray(byteOff, byteOff + sectorSize);
    }
    const endInc =
      typeof totalSize === 'number'
        ? Math.min(totalSize - 1, byteOff + sectorSize - 1)
        : byteOff + sectorSize - 1;
    return await readRange(byteOff, endInc);
  };

  let extDifatLoaded = false;
  const ensureDifatIndex = async (targetIdx: number): Promise<void> => {
    if (targetIdx < difatSectors.length || extDifatLoaded) return;
    extDifatLoaded = true;
    let curExt = firstExternalDifatSector;
    const seenExt = new Set<number>();
    const maxExt = Math.min(64, numDifatSectors || 64);
    const entriesPerDifat = Math.max(1, (sectorSize >>> 2) - 1);
    while (
      curExt !== 0xfffffffe &&
      curExt !== 0xffffffff &&
      curExt <= 0x0ffffff0 &&
      !seenExt.has(curExt) &&
      seenExt.size < maxExt
    ) {
      seenExt.add(curExt);
      const sec = await readSector(curExt);
      if (!sec || sec.length < sectorSize) break;
      for (let i = 0; i < entriesPerDifat; i++) {
        const off = i * 4;
        const val =
          (sec[off] | (sec[off + 1] << 8) | (sec[off + 2] << 16) | (sec[off + 3] << 24)) >>> 0;
        if (val === 0xfffffffe || val === 0xffffffff) {
          return;
        }
        difatSectors.push(val);
      }
      const nextOff = entriesPerDifat * 4;
      curExt =
        (sec[nextOff] |
          (sec[nextOff + 1] << 8) |
          (sec[nextOff + 2] << 16) |
          (sec[nextOff + 3] << 24)) >>>
        0;
    }
  };

  const getNextSector = async (curSector: number): Promise<number> => {
    const difatIdx = Math.floor(curSector / fatEntriesPerSector);
    await ensureDifatIndex(difatIdx);
    const fatSectorIdx = difatSectors[difatIdx];
    if (fatSectorIdx === undefined) return 0xffffffff;
    let fatSec = fatSectorCache.get(fatSectorIdx);
    if (!fatSec) {
      const fetched = await readSector(fatSectorIdx);
      if (!fetched) return 0xffffffff;
      fatSec = fetched;
      fatSectorCache.set(fatSectorIdx, fatSec);
    }
    const entryOff = (curSector % fatEntriesPerSector) * 4;
    if (entryOff + 4 > fatSec.length) return 0xffffffff;
    return (
      (fatSec[entryOff] |
        (fatSec[entryOff + 1] << 8) |
        (fatSec[entryOff + 2] << 16) |
        (fatSec[entryOff + 3] << 24)) >>>
      0
    );
  };

  const chunks: Uint8Array[] = [];
  const visited = new Set<number>();
  let cur = dirStartSector;
  let totalRead = 0;
  const MAX_DIR_BYTES = 524288;
  const MAX_DIR_SECTORS = 128;

  while (
    cur !== 0xfffffffe &&
    cur !== 0xffffffff &&
    cur <= 0x0ffffff0 &&
    !visited.has(cur) &&
    visited.size < MAX_DIR_SECTORS &&
    totalRead < MAX_DIR_BYTES
  ) {
    visited.add(cur);
    const secBytes = await readSector(cur);
    if (!secBytes || secBytes.length === 0) return null;
    chunks.push(secBytes);
    totalRead += secBytes.length;
    cur = await getNextSector(cur);
  }

  // Fail closed if FAT traversal did not reach ENDOFCHAIN cleanly
  if (chunks.length === 0 || cur !== 0xfffffffe) return null;
  const merged = new Uint8Array(totalRead);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.length;
  }
  return merged;
}

export function inspectOle2DirectoryBytes(
  dirBytes: Uint8Array,
  expectedExt: 'doc' | 'xls' | 'ppt'
): FileValidationResult | null {
  if (!dirBytes || dirBytes.length < 128) return null;
  const names: string[] = [];
  for (let off = 0; off + 128 <= dirBytes.length; off += 128) {
    const typeFlag = dirBytes[off + 66];
    if (typeFlag === 0) continue;
    const nameByteLen = dirBytes[off + 64] | (dirBytes[off + 65] << 8);
    if (nameByteLen >= 2 && nameByteLen <= 64) {
      let name = '';
      for (let k = 0; k + 1 < nameByteLen - 2; k += 2) {
        const ch = dirBytes[off + k] | (dirBytes[off + k + 1] << 8);
        if (ch === 0) break;
        name += String.fromCharCode(ch);
      }
      if (name) names.push(name.toLowerCase());
    }
  }
  if (names.length === 0) return null;
  const nameSet = new Set(names);

  if (
    nameSet.has('_vba_project_cur') ||
    nameSet.has('vba') ||
    nameSet.has('macros') ||
    names.some((n) => n.includes('installexecutesequence') || n.includes('adminexecutesequence') || n.includes('windows installer') || n.includes('\u0005msi'))
  ) {
    return {
      valid: false,
      error: `Blocked .${expectedExt.toUpperCase()}: macro-enabled or installer/executable OLE2 streams detected.`,
    };
  }

  const isWord = nameSet.has('worddocument');
  const isExcel = nameSet.has('workbook') || nameSet.has('book');
  const isPpt = nameSet.has('powerpoint document');

  if (expectedExt === 'doc' && (!isWord || isExcel || isPpt)) {
    return {
      valid: false,
      error: 'Actual file type does not match .DOC (OLE2 package is not a valid Word document).',
    };
  }
  if (expectedExt === 'xls' && (!isExcel || isWord || isPpt)) {
    return {
      valid: false,
      error: 'Actual file type does not match .XLS (OLE2 package is not a valid Excel spreadsheet).',
    };
  }
  if (expectedExt === 'ppt' && (!isPpt || isWord || isExcel)) {
    return {
      valid: false,
      error: 'Actual file type does not match .PPT (OLE2 package is not a valid PowerPoint file).',
    };
  }
  return null;
}

export function inspectPdfSafetyBytes(bytes: Uint8Array): FileValidationResult | null {
  if (!bytes || bytes.length === 0) return null;
  const ascii = new TextDecoder('latin1').decode(bytes);
  const normalized = ascii.replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16))
  );
  if (
    /\/JavaScript\b|\/JS(?=\s*[\(<\[\/])|\/Launch\b|\/RichMedia\b|\/SubmitForm\b|\/EmbeddedFile\b/i.test(
      normalized
    ) ||
    /\/(?:OpenAction|AA)\b[\s\S]{0,120}\/(?:JavaScript|JS|Launch|SubmitForm|ImportData)\b/i.test(
      normalized
    )
  ) {
    return {
      valid: false,
      error: 'Blocked PDF: active JavaScript, Launch, RichMedia, SubmitForm, or EmbeddedFile action detected.',
    };
  }
  return null;
}

export function inspectImageSafetyBytes(headBytes: Uint8Array, tailBytes?: Uint8Array): FileValidationResult | null {
  for (const chunk of tailBytes ? [headBytes, tailBytes] : [headBytes]) {
    if (!chunk || chunk.length === 0) continue;
    const lower = new TextDecoder('latin1').decode(chunk).toLowerCase();
    if (
      lower.includes('<script') ||
      lower.includes('<?php') ||
      lower.includes('<?=') ||
      /<svg(?:\s|>|\/)/i.test(lower) ||
      lower.includes('<!doctype html') ||
      /<html(?:\s|>)/i.test(lower) ||
      /<iframe(?:\s|>|\/)/i.test(lower) ||
      /\bon(?:error|load)\s*=/i.test(lower) ||
      lower.includes('javascript:')
    ) {
      return {
        valid: false,
        error: 'Blocked image: active script or HTML/SVG polyglot payload detected inside image.',
      };
    }
  }
  return null;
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
    const pdfSafety = inspectPdfSafetyBytes(headBytes);
    if (pdfSafety) return pdfSafety;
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
    const imgSafety = inspectImageSafetyBytes(headBytes);
    if (imgSafety) return imgSafety;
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
    const imgSafety = inspectImageSafetyBytes(headBytes);
    if (imgSafety) return imgSafety;
    return metaCheck;
  }

  if (ext === 'gif') {
    const isGif = startsWithAscii(headBytes, 'GIF87a') || startsWithAscii(headBytes, 'GIF89a');
    if (!isGif) {
      return {
        valid: false,
        error: 'Fake or polyglot GIF rejected: invalid GIF image header.',
      };
    }
    const imgSafety = inspectImageSafetyBytes(headBytes);
    if (imgSafety) return imgSafety;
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
    const imgSafety = inspectImageSafetyBytes(headBytes);
    if (imgSafety) return imgSafety;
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

  if (ext === 'pptx' || ext === 'xlsx' || ext === 'docx') {
    const isZipContainer = startsWithBytes(headBytes, [0x50, 0x4b, 0x03, 0x04]);
    if (!isZipContainer) {
      return {
        valid: false,
        error: `Fake or corrupted .${ext.toUpperCase()} rejected: invalid Office Open XML package header.`,
      };
    }
    return metaCheck;
  }

  if (ext === 'doc') {
    const isOle2 = startsWithBytes(headBytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const isRtfDoc =
      !looksLikeBinaryExecutableOrArchive(headBytes) &&
      startsWithAscii(headBytes, '{\\rtf', 0);
    const isWordXml =
      !looksLikeBinaryExecutableOrArchive(headBytes) &&
      headerAsciiPreview.trimStart().startsWith('<?xml') &&
      (headerAsciiPreview.includes('word') || headerAsciiPreview.includes('office'));
    const hasBinaryNul = headBytes.some((b) => b === 0x00);
    if (!isOle2 && !(isRtfDoc && !hasBinaryNul) && !(isWordXml && !hasBinaryNul)) {
      return {
        valid: false,
        error: 'Fake or corrupted .DOC rejected: invalid Microsoft Word document header.',
      };
    }
    if (isOle2 && headBytes.length >= 512 && !parseOle2HeaderInfo(headBytes)) {
      return {
        valid: false,
        error: 'Fake or corrupted .DOC rejected: invalid OLE2 header.',
      };
    }
    const extendedTextScan =
      isRtfDoc || isWordXml
        ? new TextDecoder('utf-8', { fatal: false }).decode(headBytes).toLowerCase()
        : headerAsciiPreview;
    if (isRtfDoc && /\\(?:object|objdata|objemb|objlink|objautlink)\b/i.test(extendedTextScan)) {
      return {
        valid: false,
        error: 'Blocked .DOC RTF file: embedded OLE objects are not permitted.',
      };
    }
    if (isWordXml && /<!(?:doctype|entity)\b/i.test(extendedTextScan)) {
      return {
        valid: false,
        error: 'Blocked .DOC XML file: DOCTYPE/ENTITY directives are not permitted.',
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
    if (isOle2 && headBytes.length >= 512 && !parseOle2HeaderInfo(headBytes)) {
      return {
        valid: false,
        error: `Fake or corrupted .${ext.toUpperCase()} rejected: invalid OLE2 header.`,
      };
    }
    const extendedSheetScan = isSpreadsheetXml
      ? new TextDecoder('utf-8', { fatal: false }).decode(headBytes).toLowerCase()
      : headerAsciiPreview;
    if (isSpreadsheetXml && /<!(?:doctype|entity)\b/i.test(extendedSheetScan)) {
      return {
        valid: false,
        error: 'Blocked .XLS XML file: DOCTYPE/ENTITY directives are not permitted.',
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
    error: 'Unsupported file type. Only PDF, Image, HTML, Word (.docx/.doc), PPTX/PPT, Excel (.xlsx/.xls/.csv), and TXT files are allowed.',
  };
}

/**
 * Browser-side File validator: inspects magic bytes, internal OOXML/OLE2 package structure,
 * active script/macro traps, and 500 MB size cap.
 */
export async function validateUploadFileClient(file: File): Promise<FileValidationResult & { headBase64?: string }> {
  const metaCheck = validateFileMetadataOnly(file.name, file.type, file.size);
  if (!metaCheck.valid || !metaCheck.extension || !metaCheck.category) {
    return metaCheck;
  }

  try {
    const ext = metaCheck.extension;
    const headLimit = metaCheck.category === 'html' ? MAX_HTML_UPLOAD_BYTES : 65536;
    const headBuf = await file.slice(0, headLimit).arrayBuffer();
    const headBytes = new Uint8Array(headBuf);
    const inspected = inspectFileSignatureAndContent(file.name, file.type, headBytes, file.size);
    if (!inspected.valid) {
      return inspected;
    }

    if (file.size > headLimit && (ext === 'pdf' || metaCheck.category === 'image' || ext === 'txt' || ext === 'csv')) {
      const tailStart = Math.max(headLimit, file.size - 65536);
      const tailBytes = new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer());
      const sampleWindows: Uint8Array[] = [];
      if (file.size > headLimit * 3 && (ext === 'pdf' || metaCheck.category === 'image')) {
        for (const frac of [0.25, 0.5, 0.75]) {
          const wStart = Math.max(headLimit, Math.floor(file.size * frac) - 32768);
          const wEnd = Math.min(tailStart, wStart + 65536);
          if (wEnd > wStart) {
            sampleWindows.push(new Uint8Array(await file.slice(wStart, wEnd).arrayBuffer()));
          }
        }
      }
      if (ext === 'pdf') {
        for (const winBytes of sampleWindows) {
          const pdfWinErr = inspectPdfSafetyBytes(winBytes);
          if (pdfWinErr) return pdfWinErr;
        }
        const pdfTailErr = inspectPdfSafetyBytes(tailBytes);
        if (pdfTailErr) return pdfTailErr;
      } else if (metaCheck.category === 'image') {
        const imgTailErr = inspectImageSafetyBytes(headBytes, tailBytes);
        if (imgTailErr) return imgTailErr;
        for (const winBytes of sampleWindows) {
          const imgWinErr = inspectImageSafetyBytes(winBytes);
          if (imgWinErr) return imgWinErr;
        }
      } else if (ext === 'txt' || ext === 'csv') {
        const hasUtf16Bom =
          startsWithBytes(headBytes, [0xff, 0xfe]) || startsWithBytes(headBytes, [0xfe, 0xff]);
        if (!hasUtf16Bom && tailBytes.some((b) => b === 0x00)) {
          return {
            valid: false,
            error: `Invalid .${ext.toUpperCase()} file rejected: contains binary NUL bytes.`,
          };
        }
      }
    }

    if (ext === 'docx' || ext === 'xlsx' || ext === 'pptx') {
      if (file.size <= 50 * 1024 * 1024) {
        try {
          const jszipMod = await import('jszip');
          const JSZip = (jszipMod as unknown as { default?: typeof jszipMod }).default || jszipMod;
          const zip = await JSZip.loadAsync(file);
          const entries = Object.keys(zip.files);
          let totalUncompressed = 0;
          for (const entryName of entries) {
            const zf = zip.file(entryName) as { _data?: { uncompressedSize?: number; compressedSize?: number } } | null;
            const uSize = Number(zf?._data?.uncompressedSize || 0);
            const cSize = Number(zf?._data?.compressedSize || 0);
            if (uSize > 128 * 1024 * 1024 || (uSize > 1024 * 1024 && uSize / Math.max(1, cSize) > 100)) {
              return { valid: false, error: `Blocked .${ext.toUpperCase()}: excessive ZIP compression ratio detected.` };
            }
            totalUncompressed += uSize;
            if (totalUncompressed > 300 * 1024 * 1024) {
              return { valid: false, error: `Blocked .${ext.toUpperCase()}: uncompressed archive size exceeds limit.` };
            }
          }
          const ctEntryName = entries.find(
            (e) => e.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() === '[content_types].xml'
          );
          const ctFile = ctEntryName ? zip.file(ctEntryName) : null;
          const ctXml = ctFile ? await ctFile.async('string').catch(() => undefined) : undefined;
          const ooxmlErr = inspectOoxmlEntries(entries, ext, ctXml);
          if (ooxmlErr) return ooxmlErr;
          const xmlPartsToCheck = entries.filter((e) => {
            const lower = e.replace(/\\/g, '/').toLowerCase();
            return lower.endsWith('.rels') || lower === 'word/document.xml' || lower === 'xl/workbook.xml' || lower === 'ppt/presentation.xml';
          }).slice(0, 25);
          for (const partName of xmlPartsToCheck) {
            const pf = zip.file(partName);
            if (!pf) continue;
            const partXml = await pf.async('string').catch(() => undefined);
            if (partXml) {
              const partErr = inspectOoxmlXmlPartSafety(partName, partXml.slice(0, 262144), ext);
              if (partErr) return partErr;
            }
          }
        } catch {
          return {
            valid: false,
            error: `Corrupted or unreadable .${ext.toUpperCase()} ZIP package.`,
          };
        }
      } else {
        const tailStart = Math.max(0, file.size - 262144);
        const tailBytes = new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer());
        let entries = extractZipEntryNamesFromSlices(headBytes, tailBytes, file.size);
        if (!entries) {
          const eocd = parseZipEocdMeta(tailBytes);
          if (
            eocd &&
            eocd.cdSize > 0 &&
            eocd.cdSize <= 2 * 1024 * 1024 &&
            eocd.cdOffset >= 0 &&
            eocd.cdOffset + eocd.cdSize <= file.size
          ) {
            const fullCdBytes = new Uint8Array(
              await file.slice(eocd.cdOffset, eocd.cdOffset + eocd.cdSize).arrayBuffer()
            );
            const fullCdEntries = extractZipCentralDirectoryEntries(fullCdBytes, eocd.totalEntries);
            if (fullCdEntries) {
              entries = fullCdEntries.map((entry) => entry.name);
            }
          }
        }
        if (!entries) {
          return {
            valid: false,
            error: `Fake or corrupted .${ext.toUpperCase()} rejected: invalid Office Open XML directory.`,
          };
        }
        const ooxmlErr = inspectOoxmlEntries(entries, ext);
        if (ooxmlErr) return ooxmlErr;
      }
    }

    if (ext === 'doc' || ext === 'xls' || ext === 'ppt') {
      const hasOle2Magic = startsWithBytes(headBytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
      if (hasOle2Magic) {
        const oleInfo = parseOle2HeaderInfo(headBytes);
        if (!oleInfo || oleInfo.dirByteOffset >= file.size) {
          return {
            valid: false,
            error: `Fake or corrupted .${ext.toUpperCase()} rejected: invalid OLE2 directory offset.`,
          };
        }
        const dirBytes = await collectOle2DirectoryBytes(
          headBytes,
          async (start, endInclusive) =>
            new Uint8Array(await file.slice(start, endInclusive + 1).arrayBuffer()),
          file.size
        );
        if (!dirBytes) {
          return {
            valid: false,
            error: `Corrupted .${ext.toUpperCase()} rejected: unable to read complete OLE2 directory.`,
          };
        }
        const oleErr = inspectOle2DirectoryBytes(dirBytes, ext);
        if (oleErr) return oleErr;
      }
    }

    return inspected;
  } catch {
    return { valid: false, error: 'Failed to read and verify selected file.' };
  }
}

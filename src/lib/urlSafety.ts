import DOMPurify from 'dompurify';

/**
 * Validates that a URL is an explicit http://, https://, or gdrive:// reference
 * and blocks dangerous protocols such as javascript:, data:, vbscript:, or file:.
 */
export function normalizeSafeExternalUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('gdrive://')) {
    const fileId = trimmed.replace('gdrive://', '').trim();
    if (/^[a-zA-Z0-9_-]+$/.test(fileId)) {
      return `https://drive.google.com/file/d/${fileId}/view?usp=sharing`;
    }
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function normalizeSafeEmbedUrl(rawUrl?: string | null): string | null {
  const safe = normalizeSafeExternalUrl(rawUrl);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export const TRUSTED_DOCUMENT_EMBED_HOSTS = new Set<string>([
  'drive.google.com',
  'docs.google.com',
]);

export const TRUSTED_LECTURE_EMBED_HOSTS = new Set<string>([
  'www.youtube.com',
  'youtube.com',
  'www.youtube-nocookie.com',
  'youtu.be',
  'drive.google.com',
  'docs.google.com',
]);

/**
 * Restricts iframe embed targets strictly to HTTPS URLs on an explicit host allowlist.
 */
export function normalizeTrustedEmbedUrl(
  rawUrl?: string | null,
  allowedHosts: ReadonlySet<string> = TRUSTED_DOCUMENT_EMBED_HOSTS
): string | null {
  const safe = normalizeSafeEmbedUrl(rawUrl);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    if (parsed.protocol !== 'https:') return null;
    if (!allowedHosts.has(parsed.hostname.toLowerCase())) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Strips executable markup and dangerous URIs before rendering untrusted HTML in a sandboxed preview.
 */
export function sanitizePreviewHtml(rawHtml: string): string {
  if (!rawHtml || typeof rawHtml !== 'string') return '';
  if (typeof window !== 'undefined') {
    return DOMPurify.sanitize(rawHtml, {
      WHOLE_DOCUMENT: true,
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'base', 'meta', 'form', 'noscript'],
      FORBID_ATTR: ['formaction', 'srcdoc'],
      ALLOW_UNKNOWN_PROTOCOLS: false,
    });
  }
  return '';
}

/**
 * Sanitizes HTML fragments generated client-side from Word (.docx) files before embedding.
 */
export function sanitizeWordFragmentHtml(rawHtml: string): string {
  if (!rawHtml || typeof rawHtml !== 'string') return '';
  if (typeof window !== 'undefined') {
    return DOMPurify.sanitize(rawHtml, {
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'base', 'meta', 'form', 'style', 'link', 'noscript'],
      FORBID_ATTR: ['formaction', 'srcdoc', 'style'],
      ALLOW_UNKNOWN_PROTOCOLS: false,
    });
  }
  return '';
}

export function openSafeExternalUrl(rawUrl?: string | null): boolean {
  const safe = normalizeSafeExternalUrl(rawUrl);
  if (!safe || typeof window === 'undefined') return false;
  window.open(safe, '_blank', 'noopener,noreferrer');
  return true;
}

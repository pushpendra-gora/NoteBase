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
  'view.officeapps.live.com',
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

function stripUntrustedExternalSubresources(html: string): string {
  if (!html || typeof window === 'undefined') return '';
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const urlAttrs = ['src', 'href', 'xlink:href', 'poster', 'background', 'data', 'srcset'];
    const allEls = doc.querySelectorAll('*');
    allEls.forEach((el) => {
      for (const attr of urlAttrs) {
        const val = el.getAttribute(attr);
        if (!val) continue;
        const trimmed = val.trim();
        if (trimmed.startsWith('#')) continue;
        const lower = trimmed.toLowerCase();
        if (
          lower.startsWith('data:image/png;') ||
          lower.startsWith('data:image/jpeg;') ||
          lower.startsWith('data:image/jpg;') ||
          lower.startsWith('data:image/gif;') ||
          lower.startsWith('data:image/webp;')
        ) {
          continue;
        }
        // Keep clickable <a href="https://..."> navigation links on anchors (sandbox="" still prevents navigation/requests),
        // while removing external subresource loads from img/video/audio/source/link/svg tags.
        if (el.tagName.toLowerCase() === 'a' && attr === 'href' && /^https?:\/\//i.test(trimmed)) {
          continue;
        }
        el.removeAttribute(attr);
      }
    });
    const hasDocRoot = /<html[\s>]/i.test(html);
    return hasDocRoot ? `<!doctype html>\n${doc.documentElement.outerHTML}` : doc.body.innerHTML;
  } catch {
    return html;
  }
}

/**
 * Strips executable markup and dangerous URIs before rendering untrusted HTML in a sandboxed preview.
 */
export function sanitizePreviewHtml(rawHtml: string): string {
  if (!rawHtml || typeof rawHtml !== 'string') return '';
  if (typeof window !== 'undefined') {
    const cleaned = DOMPurify.sanitize(rawHtml, {
      WHOLE_DOCUMENT: true,
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'base', 'meta', 'form', 'noscript', 'svg'],
      FORBID_ATTR: ['formaction', 'srcdoc', 'srcset'],
      ALLOW_UNKNOWN_PROTOCOLS: false,
    });
    const isolated = stripUntrustedExternalSubresources(cleaned);
    const cspMeta =
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:;">';
    if (/<head[^>]*>/i.test(isolated)) {
      return isolated.replace(/<head([^>]*)>/i, `<head$1>${cspMeta}`);
    }
    return `${cspMeta}${isolated}`;
  }
  return '';
}

/**
 * Sanitizes HTML fragments generated client-side from Word (.docx) files before embedding.
 */
export function sanitizeWordFragmentHtml(rawHtml: string): string {
  if (!rawHtml || typeof rawHtml !== 'string') return '';
  if (typeof window !== 'undefined') {
    const cleaned = DOMPurify.sanitize(rawHtml, {
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'base', 'meta', 'form', 'style', 'link', 'noscript', 'svg'],
      FORBID_ATTR: ['formaction', 'srcdoc', 'style', 'srcset'],
      ALLOW_UNKNOWN_PROTOCOLS: false,
    });
    return stripUntrustedExternalSubresources(cleaned);
  }
  return '';
}

export function openSafeExternalUrl(rawUrl?: string | null): boolean {
  const safe = normalizeSafeExternalUrl(rawUrl);
  if (!safe || typeof window === 'undefined') return false;
  window.open(safe, '_blank', 'noopener,noreferrer');
  return true;
}

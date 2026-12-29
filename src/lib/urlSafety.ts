import DOMPurify from 'dompurify';

/**
 * Validates that a URL is an explicit http://, https://, or gdrive:// reference
 * and blocks dangerous protocols such as javascript:, data:, vbscript:, or file:.
 */
function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !h ||
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === '::1' ||
    h.startsWith('fe80:') ||
    h.startsWith('fc') ||
    h.startsWith('fd')
  ) {
    return true;
  }
  const ipv4Match = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  return false;
}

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
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return null;
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return null;
    }
    return parsed.toString();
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

function stripUntrustedExternalSubresources(html: string, injectPreviewCsp = false): string {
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
    if (injectPreviewCsp) {
      const metaEl = doc.createElement('meta');
      metaEl.setAttribute('http-equiv', 'Content-Security-Policy');
      metaEl.setAttribute('content', "default-src 'none'; style-src 'unsafe-inline'; img-src data:;");
      const headEl = doc.head || doc.createElement('head');
      if (!headEl.parentNode) {
        doc.documentElement.insertBefore(headEl, doc.body || doc.documentElement.firstChild);
      }
      headEl.insertBefore(metaEl, headEl.firstChild);
    }
    const hasDocRoot = /<html[\s>]/i.test(html);
    return hasDocRoot || injectPreviewCsp ? `<!doctype html>\n${doc.documentElement.outerHTML}` : doc.body.innerHTML;
  } catch {
    return injectPreviewCsp
      ? '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\';"></head><body><p>Preview unavailable.</p></body></html>'
      : '';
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
    return stripUntrustedExternalSubresources(cleaned, true);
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

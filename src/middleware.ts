import { NextRequest, NextResponse } from 'next/server';

const COORDINATOR_COOKIE_NAME = 'notebase_coordinator_session';

interface EdgeSessionPayload {
  role: 'admin' | 'coordinator';
  id: string;
  name?: string;
  year?: string;
  branch?: string;
  jti?: string;
  exp: number;
}

function base64UrlToUint8Array(base64Url: string): Uint8Array {
  const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4));
  const binary = atob(base64 + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function getEdgeSigningSecret(): Promise<string | null> {
  const explicit = (process.env.ADMIN_SESSION_SECRET || process.env.SESSION_SECRET || '').trim();
  if (explicit.length >= 32) {
    return explicit;
  }

  if (process.env.NODE_ENV === 'production') {
    return null;
  }

  if (explicit.length >= 16) {
    return explicit;
  }

  const devServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (devServiceKey.length >= 16) {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`notebase-dev|${devServiceKey}`)
    );
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  return null;
}

async function verifyEdgeCoordinatorToken(token: string | undefined): Promise<EdgeSessionPayload | null> {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;

  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  try {
    const secret = await getEdgeSigningSecret();
    if (!secret) return null;
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(encoded));
    const expectedSig = uint8ArrayToBase64Url(new Uint8Array(mac));

    // Constant-time comparison
    if (sig.length !== expectedSig.length) return null;
    let diff = 0;
    for (let i = 0; i < sig.length; i++) {
      diff |= sig.charCodeAt(i) ^ expectedSig.charCodeAt(i);
    }
    if (diff !== 0) return null;

    const payloadBytes = base64UrlToUint8Array(encoded);
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as EdgeSessionPayload;
    if (
      !payload ||
      payload.role !== 'coordinator' ||
      !payload.id ||
      !payload.jti ||
      !payload.exp ||
      payload.exp < Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

async function isSessionStillActiveInDb(
  session: EdgeSessionPayload
): Promise<'ok' | 'invalid' | 'error'> {
  if (!session.jti) return 'invalid';
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const supabaseKey = serviceKey
    ? serviceKey
    : process.env.NODE_ENV === 'production'
    ? ''
    : (
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
        process.env.SUPABASE_ANON_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_KEY ||
        process.env.SUPABASE_KEY ||
        ''
      ).trim();
  if (!supabaseUrl || !supabaseKey) return 'error';

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  try {
    const fetchCordRow = async (includeExpires: boolean) => {
      const cols = includeExpires
        ? 'id,status,active_session_id,session_expires_at'
        : 'id,status,active_session_id';
      const endpoint = `${supabaseUrl.replace(/\/+$/, '')}/rest/v1/coordinators?id=eq.${encodeURIComponent(
        session.id
      )}&select=${cols}&limit=1`;
      return fetch(endpoint, {
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
        },
        cache: 'no-store',
        signal: controller.signal,
      });
    };

    let res = await fetchCordRow(true);
    if (!res.ok && res.status === 400) {
      const errBody = await res.text().catch(() => '');
      if (errBody.toLowerCase().includes('session_expires_at')) {
        res = await fetchCordRow(false);
      }
    }

    if (!res.ok) {
      if (!serviceKey && process.env.NODE_ENV !== 'production' && (res.status === 401 || res.status === 403)) {
        return 'error';
      }
      return res.status >= 500 || res.status === 400 ? 'error' : 'invalid';
    }
    const rows = (await res.json()) as Array<{
      id?: string;
      status?: string;
      active_session_id?: string | null;
      session_expires_at?: string | null;
    }>;
    if (!Array.isArray(rows) || rows.length === 0) {
      return 'invalid';
    }
    const row = rows[0];
    if (row.status === 'Inactive') return 'invalid';
    if (!row.active_session_id || row.active_session_id !== session.jti) return 'invalid';
    if (row.session_expires_at && new Date(row.session_expires_at).getTime() < Date.now()) {
      return 'invalid';
    }
    return 'ok';
  } catch {
    return 'error';
  } finally {
    clearTimeout(timeout);
  }
}

function redirectToCoordinatorLogin(req: NextRequest, clearCookie = true) {
  const target = clearCookie ? '/coordinator' : '/coordinator?retry=1';
  const res = NextResponse.redirect(new URL(target, req.url));
  if (clearCookie) {
    res.cookies.delete(COORDINATOR_COOKIE_NAME);
  }
  res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return res;
}

function isValidSameOriginMutation(req: NextRequest): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const fetchSite = (req.headers.get('sec-fetch-site') || '').toLowerCase().trim();
  if (fetchSite === 'cross-site') {
    return false;
  }

  const trustProxyHeaders =
    process.env.VERCEL === '1' || process.env.TRUST_PROXY_HEADERS === '1';
  const rawForwardedProto = trustProxyHeaders
    ? (req.headers.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase()
    : '';
  const forwardedProto = rawForwardedProto === 'http' || rawForwardedProto === 'https' ? rawForwardedProto : '';
  const rawForwardedHost = trustProxyHeaders
    ? (req.headers.get('x-forwarded-host') || '').split(',').pop()?.trim().toLowerCase() || ''
    : '';
  const validForwardedHost =
    rawForwardedHost && /^[a-z0-9.-]+(?::\d+)?$/.test(rawForwardedHost) ? rawForwardedHost : '';

  const expectedProto = (
    forwardedProto ||
    req.nextUrl.protocol.replace(':', '') ||
    'https'
  ).toLowerCase();
  const expectedHost = (
    validForwardedHost ||
    req.headers.get('host') ||
    req.nextUrl.host ||
    ''
  )
    .split(',')[0]
    .trim()
    .toLowerCase();

  let expectedOrigin = req.nextUrl.origin.toLowerCase();
  if (expectedHost) {
    try {
      expectedOrigin = new URL(`${expectedProto}://${expectedHost}`).origin.toLowerCase();
    } catch {
      expectedOrigin = req.nextUrl.origin.toLowerCase();
    }
  }

  const origin = (req.headers.get('origin') || '').trim();
  if (origin) {
    if (origin === 'null') return false;
    try {
      const parsedOrigin = new URL(origin).origin.toLowerCase();
      return parsedOrigin === expectedOrigin || parsedOrigin === req.nextUrl.origin.toLowerCase();
    } catch {
      return false;
    }
  }

  const referer = (req.headers.get('referer') || '').trim();
  if (referer) {
    try {
      const parsedReferer = new URL(referer).origin.toLowerCase();
      return parsedReferer === expectedOrigin || parsedReferer === req.nextUrl.origin.toLowerCase();
    } catch {
      return false;
    }
  }

  return fetchSite === 'same-origin';
}

export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;

  if (pathname.startsWith('/api/')) {
    if (!isValidSameOriginMutation(req)) {
      return NextResponse.json(
        { success: false, error: 'Forbidden cross-origin request.' },
        {
          status: 403,
          headers: {
            'Cache-Control': 'no-store, no-cache, must-revalidate, private',
            Pragma: 'no-cache',
            Expires: '0',
          },
        }
      );
    }
    const isPublicCacheableGet =
      (req.method === 'GET' || req.method === 'HEAD') &&
      ((pathname === '/api/documents' ||
        pathname === '/api/subjects' ||
        pathname === '/api/lectures' ||
        pathname === '/api/youtube-playlist') &&
        !req.cookies.get('notebase_admin_session')?.value &&
        !req.cookies.get(COORDINATOR_COOKIE_NAME)?.value ||
        pathname === '/api/preview-file');

    const response = NextResponse.next();
    if (!isPublicCacheableGet) {
      response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      response.headers.set('Pragma', 'no-cache');
      response.headers.set('Expires', '0');
    }
    return response;
  }

  if (pathname.startsWith('/admin')) {
    const response = NextResponse.next();
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    response.headers.set('Pragma', 'no-cache');
    response.headers.set('Expires', '0');
    return response;
  }

  if (pathname.startsWith('/coordinator/dashboard')) {
    const token = req.cookies.get(COORDINATOR_COOKIE_NAME)?.value;
    const session = await verifyEdgeCoordinatorToken(token);

    if (!session || !session.year || !session.branch) {
      return redirectToCoordinatorLogin(req, true);
    }

    const activeState = await isSessionStillActiveInDb(session);
    if (activeState === 'invalid') {
      return redirectToCoordinatorLogin(req, true);
    }
    if (activeState === 'error') {
      return redirectToCoordinatorLogin(req, false);
    }

    // Never expose or rely on query parameters in the Coordinator dashboard URL
    if (search && search.length > 0) {
      const cleanUrl = new URL('/coordinator/dashboard', req.url);
      const res = NextResponse.redirect(cleanUrl);
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      return res;
    }

    const response = NextResponse.next();
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    response.headers.set('Pragma', 'no-cache');
    response.headers.set('Expires', '0');
    return response;
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/coordinator/dashboard/:path*', '/admin/:path*', '/api/:path*'],
};

const isDev = process.env.NODE_ENV !== 'production';

const configuredSupabaseOrigin = (() => {
  try {
    const raw = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
    if (!raw) return 'https://*.supabase.co https://*.supabase.in';
    return new URL(raw).origin;
  } catch {
    return 'https://*.supabase.co https://*.supabase.in';
  }
})();

const CSP_HEADER = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'self' blob:",
  "frame-ancestors 'self'",
  isDev ? "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'" : "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data: https:",
  `connect-src 'self' blob: http://127.0.0.1:* ${configuredSupabaseOrigin} https://www.googleapis.com https://drive.google.com https://docs.google.com https://drive.usercontent.google.com https://lh3.googleusercontent.com https://*.googleusercontent.com`,
  "frame-src 'self' blob: https://drive.google.com https://docs.google.com https://view.officeapps.live.com https://*.officeapps.live.com https://youtube.com https://www.youtube.com https://www.youtube-nocookie.com",
].join('; ');

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  webpack: (config) => {
    config.resolve.alias = {
      ...(config.resolve.alias || {}),
      canvas: false,
    };
    return config;
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'Content-Security-Policy', value: CSP_HEADER },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
        ],
      },
    ];
  },
};

export default nextConfig;

import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Disabled intentionally: all document, image, and HTML previews stream directly
 * from Google Drive (`drive.google.com` / `drive.usercontent.google.com`), never through Vercel.
 */
export async function GET() {
  return NextResponse.json(
    {
      success: false,
      error: 'Direct Google Drive preview is enabled. File bytes are never proxied through Vercel.',
    },
    { status: 410 }
  );
}

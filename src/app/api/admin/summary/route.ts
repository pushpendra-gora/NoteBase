import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/lib/supabase';
import { verifyActiveAdminSession } from '@/lib/serverAuth';
import { readMaterialCounts } from '@/lib/serverCounters';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/summary
 * Read-only read of the single `material_counts` JSONB column from `admin_credentials`.
 */
export async function GET(req: NextRequest) {
  const adminSession = await verifyActiveAdminSession(req);
  if (!adminSession) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized. Admin sign-in required.' },
      { status: 401 }
    );
  }

  const client = getSupabaseClient();
  if (!client) {
    return NextResponse.json(
      {
        success: false,
        connected: false,
        error: 'Database service is unavailable.',
      },
      { status: 503 }
    );
  }

  try {
    const result = await readMaterialCounts(client, false, adminSession.id);

    return NextResponse.json({
      success: !result.error,
      connected: !result.error,
      fromCounterColumn: result.fromCounterColumn,
      counterColumnMissing: result.columnMissing,
      error: result.error ? 'Failed to load summary metrics.' : null,
      counts: result.snapshot,
    });
  } catch (err: unknown) {
    console.error('Admin summary GET error:', err);
    return NextResponse.json(
      {
        success: false,
        connected: false,
        error: 'Failed to load admin summary.',
      },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/summary
 * Recomputes exact counts from database tables and persists `material_counts`.
 */
export async function POST(req: NextRequest) {
  const adminSession = await verifyActiveAdminSession(req);
  if (!adminSession) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized. Admin sign-in required.' },
      { status: 401 }
    );
  }

  const client = getSupabaseClient();
  if (!client) {
    return NextResponse.json(
      {
        success: false,
        connected: false,
        error: 'Database service is unavailable.',
      },
      { status: 503 }
    );
  }

  try {
    const result = await readMaterialCounts(client, true, adminSession.id);

    return NextResponse.json({
      success: !result.error,
      connected: !result.error,
      fromCounterColumn: result.fromCounterColumn,
      counterColumnMissing: result.columnMissing,
      error: result.error ? 'Failed to recompute summary metrics.' : null,
      counts: result.snapshot,
    });
  } catch (err: unknown) {
    console.error('Admin summary POST error:', err);
    return NextResponse.json(
      {
        success: false,
        connected: false,
        error: 'Failed to recompute admin summary.',
      },
      { status: 500 }
    );
  }
}

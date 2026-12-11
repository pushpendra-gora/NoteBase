import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient, getSupabaseCredentials } from '@/lib/supabase';
import { verifyActiveAdminSession } from '@/lib/serverAuth';
import { loadMultiDriveState } from '@/lib/serverDrive';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const adminSession = await verifyActiveAdminSession(req);
  const isAdmin = Boolean(adminSession);

  const creds = getSupabaseCredentials();
  const envMultiDrive = await loadMultiDriveState(null);

  if (!creds.url || !creds.key) {
    return NextResponse.json({
      success: false,
      connected: false,
      ...(isAdmin
        ? {
            error: 'Supabase credentials are missing on the server.',
            tables: {},
          }
        : {}),
      googleDrive: {
        configured: envMultiDrive.drives.length > 0,
      },
    });
  }

  const client = getSupabaseClient();
  if (!client) {
    return NextResponse.json({
      success: false,
      connected: false,
      ...(isAdmin
        ? {
            error: 'Failed to initialize Supabase client on the server.',
            tables: {},
          }
        : {}),
      googleDrive: {
        configured: envMultiDrive.drives.length > 0,
      },
    });
  }

  const tablesStatus: Record<string, { exists: boolean }> = {};

  const publicCheckTables = ['notes', 'pyqs', 'lab_manuals', 'lectures', 'subjects'] as const;
  for (const tbl of publicCheckTables) {
    try {
      const { error } = await client.from(tbl).select('id').limit(1);
      tablesStatus[tbl] = { exists: !error };
    } catch {
      tablesStatus[tbl] = { exists: false };
    }
  }

  if (isAdmin) {
    try {
      const { error } = await client.from('coordinators').select('id').limit(1);
      tablesStatus.coordinators = { exists: !error };
    } catch {
      tablesStatus.coordinators = { exists: false };
    }
    try {
      const { error } = await client.from('admin_credentials').select('id').limit(1).maybeSingle();
      tablesStatus.admin_credentials = { exists: !error };
    } catch {
      tablesStatus.admin_credentials = { exists: false };
    }
  }

  const multiState = await loadMultiDriveState(client, adminSession?.id);
  const optionalTables = new Set<string>(['lab_manuals']);
  const hasAnyTableError = Object.entries(tablesStatus).some(
    ([tbl, info]) => !optionalTables.has(tbl) && !info.exists
  );

  return NextResponse.json({
    success: !hasAnyTableError,
    connected: !hasAnyTableError,
    ...(isAdmin ? { tables: tablesStatus } : {}),
    ...(isAdmin
      ? {
          error: hasAnyTableError
            ? 'One or more Supabase tables are unavailable. Verify supabase-schema.sql and SUPABASE_SERVICE_ROLE_KEY.'
            : null,
        }
      : {}),
    googleDrive: {
      configured: multiState.drives.length > 0,
    },
  });
}

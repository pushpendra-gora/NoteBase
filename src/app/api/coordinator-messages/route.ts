import { NextRequest, NextResponse } from 'next/server';
import { fetchAllRowsPaginated, getSupabaseClient } from '@/lib/supabase';
import {
  consumePersistentRateLimitSlot,
  getClientIp,
  isSafeCredentialInput,
  safeReadJsonBody,
  verifyActiveAdminSession,
  verifyActiveCoordinatorSession,
  verifyActiveStaffSession,
} from '@/lib/serverAuth';
import { isBranchMatch } from '@/lib/coordinatorService';
import { notifyCoordinatorMessageToAdmin } from '@/lib/telegramAlert';

export const dynamic = 'force-dynamic';

const ALLOWED_YEARS = new Set(['1st Year', '2nd Year', '3rd Year', '4th Year']);

interface SeenReceiptRecord {
  coordinator_id: string;
  coordinator_name: string;
  seen_at: string;
}

function isMissingSeenReceiptsColumnError(error: unknown): boolean {
  const errObj = error as { message?: unknown; details?: unknown; code?: unknown } | null;
  const msg = String(errObj?.message || errObj?.details || '').toLowerCase();
  const code = String(errObj?.code || '').toUpperCase();
  return (
    msg.includes('seen_receipts') &&
    (code === '42703' || code === 'PGRST204' || msg.includes('does not exist') || msg.includes('schema cache'))
  );
}

function normalizeSeenReceipts(row: Record<string, unknown>): SeenReceiptRecord[] {
  const raw = Array.isArray(row.seen_receipts) ? row.seen_receipts : [];
  const byCoordId = new Map<string, SeenReceiptRecord>();

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const coordId = typeof obj.coordinator_id === 'string' ? obj.coordinator_id.trim() : '';
    const coordName = typeof obj.coordinator_name === 'string' ? obj.coordinator_name.trim() : '';
    const seenAt = typeof obj.seen_at === 'string' ? obj.seen_at.trim() : '';
    if (!coordId || !seenAt) continue;
    if (!byCoordId.has(coordId)) {
      byCoordId.set(coordId, {
        coordinator_id: coordId,
        coordinator_name: coordName || 'Coordinator',
        seen_at: seenAt,
      });
    }
  }

  // Synthesize legacy single-seen row if seen_receipts is still empty
  if (
    byCoordId.size === 0 &&
    row.is_seen === true &&
    typeof row.seen_by_coordinator_id === 'string' &&
    row.seen_by_coordinator_id.trim()
  ) {
    const legacyId = row.seen_by_coordinator_id.trim();
    byCoordId.set(legacyId, {
      coordinator_id: legacyId,
      coordinator_name:
        typeof row.seen_by_coordinator_name === 'string' && row.seen_by_coordinator_name.trim()
          ? row.seen_by_coordinator_name.trim()
          : 'Coordinator',
      seen_at:
        typeof row.seen_at === 'string' && row.seen_at.trim()
          ? row.seen_at.trim()
          : typeof row.created_at === 'string'
          ? row.created_at
          : new Date().toISOString(),
    });
  }

  return Array.from(byCoordId.values());
}

function isMissingMessagesTableError(error: unknown): boolean {
  const errObj = error as { message?: unknown; code?: unknown } | null;
  const msg = String(errObj?.message || '').toLowerCase();
  const code = String(errObj?.code || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    (msg.includes('coordinator_messages') && (msg.includes('does not exist') || msg.includes('schema cache')))
  );
}

function resolvePortalSessionHint(req: NextRequest, bodyPortal?: unknown): 'admin' | 'coordinator' | null {
  const fromQuery = new URL(req.url).searchParams.get('portal');
  const raw =
    typeof bodyPortal === 'string' && bodyPortal
      ? bodyPortal
      : typeof fromQuery === 'string'
      ? fromQuery
      : '';
  if (raw === 'admin' || raw === 'coordinator') return raw;
  return null;
}

async function resolveScopedStaffSession(req: NextRequest, portalHint: 'admin' | 'coordinator' | null) {
  if (portalHint === 'coordinator') {
    return verifyActiveCoordinatorSession(req);
  }
  if (portalHint === 'admin') {
    return verifyActiveAdminSession(req);
  }
  return verifyActiveStaffSession(req);
}

/**
 * GET /api/coordinator-messages
 * Admin sees all Admin <-> Coordinator messages; Coordinator sees only their own (year, branch) messages.
 */
export async function GET(req: NextRequest) {
  try {
    const portalHint = resolvePortalSessionHint(req);
    const staff = await resolveScopedStaffSession(req, portalHint);
    if (!staff) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Staff sign-in required.' },
        { status: 401 }
      );
    }
    const adminSession = staff.role === 'admin' ? staff : null;
    const coordSession = staff.role === 'coordinator' ? staff : null;

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unavailable.' },
        { status: 503 }
      );
    }

    const { searchParams } = new URL(req.url);
    const filterYear = searchParams.get('year');
    const filterBranch = searchParams.get('branch');

    const fetchMessages = (includeSeenReceipts: boolean) =>
      fetchAllRowsPaginated<Record<string, unknown>>(() => {
        let query = includeSeenReceipts
          ? client
              .from('coordinator_messages')
              .select(
                'id, year, branch, coordinator_id, coordinator_name, sender_role, sender_name, message, is_seen, seen_at, seen_by_coordinator_id, seen_by_coordinator_name, seen_receipts, created_at'
              )
              .order('created_at', { ascending: false })
              .order('id', { ascending: false })
          : client
              .from('coordinator_messages')
              .select(
                'id, year, branch, coordinator_id, coordinator_name, sender_role, sender_name, message, is_seen, seen_at, seen_by_coordinator_id, seen_by_coordinator_name, created_at'
              )
              .order('created_at', { ascending: false })
              .order('id', { ascending: false });

        if (adminSession) {
          if (filterYear && ALLOWED_YEARS.has(filterYear)) {
            query = query.eq('year', filterYear);
          }
        } else if (coordSession?.year) {
          query = query.eq('year', coordSession.year);
        }

        return query;
      });

    let seenReceiptsSetupMissing = false;
    let { data, error } = await fetchMessages(true);
    if (error && isMissingSeenReceiptsColumnError(error)) {
      seenReceiptsSetupMissing = true;
      const fallback = await fetchMessages(false);
      data = fallback.data;
      error = fallback.error;
    }

    if (error) {
      if (isMissingMessagesTableError(error)) {
        return NextResponse.json(
          {
            success: false,
            tableMissing: true,
            error:
              'Table "coordinator_messages" does not exist in Supabase yet. Copy & run the table SQL in Supabase SQL Editor.',
          },
          { status: 503 }
        );
      }
      console.error('Coordinator messages GET DB error:', error);
      return NextResponse.json({ success: false, error: 'Failed to load messages.' }, { status: 500 });
    }

    let messages = (data || []).map((row) => ({
      ...row,
      seen_receipts: normalizeSeenReceipts(row),
    })) as Array<Record<string, unknown> & { year: string; branch: string; seen_receipts: SeenReceiptRecord[] }>;

    if (!adminSession && coordSession) {
      messages = messages.filter(
        (m) =>
          m.year === coordSession.year &&
          coordSession.branch &&
          isBranchMatch(m.branch, coordSession.branch)
      );
    } else if (adminSession && filterBranch) {
      messages = messages.filter((m) => isBranchMatch(m.branch, filterBranch));
    }

    // For Admin, include minimal coordinator roster so UI shows both Seen & Pending coordinators per branch/year
    let coordinatorsList: Array<{ id: string; name: string; year: string; branch: string; status: string }> | undefined;
    if (adminSession) {
      const { data: coordsData } = await fetchAllRowsPaginated<{
        id: string;
        name: string;
        year: string;
        branch: string;
        status: string;
      }>(() =>
        client
          .from('coordinators')
          .select('id, name, year, branch, status')
          .order('name', { ascending: true })
      );
      if (Array.isArray(coordsData)) {
        coordinatorsList = coordsData;
      }
    }

    return NextResponse.json({
      success: true,
      messages,
      ...(adminSession ? { seenReceiptsSetupMissing, ...(coordinatorsList ? { coordinatorsList } : {}) } : {}),
    });
  } catch (err: unknown) {
    console.error('API /api/coordinator-messages GET error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to load messages.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/coordinator-messages
 * Admin sends a message to a selected Year + Branch coordinator; Coordinator can reply to Admin within their own scope.
 */
export async function POST(req: NextRequest) {
  try {
    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }
    const body = parsed.body;
    const staff = await resolveScopedStaffSession(req, resolvePortalSessionHint(req, body?.portal));
    if (!staff) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Staff sign-in required.' },
        { status: 401 }
      );
    }

    const rawMessage = typeof body?.message === 'string' ? body.message.trim() : '';
    if (!rawMessage) {
      return NextResponse.json(
        { success: false, error: 'Please enter a message before sending.' },
        { status: 400 }
      );
    }
    if (rawMessage.length > 2000) {
      return NextResponse.json(
        { success: false, error: 'Message is too long (maximum 2000 characters).' },
        { status: 400 }
      );
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unavailable.' },
        { status: 503 }
      );
    }

    const msgRateKey = `coord-msg:${staff.role}:${staff.id || getClientIp(req)}`;
    const msgLimit = await consumePersistentRateLimitSlot(client, msgRateKey, 30, 5 * 60 * 1000);
    if (!msgLimit.allowed) {
      return NextResponse.json(
        { success: false, error: 'Too many messages sent recently. Please wait a few minutes.' },
        { status: 429, headers: { 'Retry-After': String(msgLimit.retryAfterSec) } }
      );
    }

    let targetYear = '';
    let targetBranch = '';
    let coordinatorId: string | null = null;
    let coordinatorName = '';
    let senderRole: 'admin' | 'coordinator' = 'admin';
    let senderName = 'Administrator';

    if (staff.role === 'admin') {
      const reqYear = typeof body?.year === 'string' ? body.year.trim() : '';
      const reqBranch = typeof body?.branch === 'string' ? body.branch.trim() : '';

      if (!ALLOWED_YEARS.has(reqYear)) {
        return NextResponse.json(
          { success: false, error: 'Please select a valid Year.' },
          { status: 400 }
        );
      }
      if (!isSafeCredentialInput(reqBranch, 100)) {
        return NextResponse.json(
          { success: false, error: 'Please select a valid Branch / Group.' },
          { status: 400 }
        );
      }

      targetYear = reqYear;
      targetBranch = reqBranch;
      senderRole = 'admin';
      senderName = 'Administrator';

      // Resolve coordinator identity from DB if registered for this Year + Branch
      const suppliedCoordId =
        typeof body?.coordinator_id === 'string' && body.coordinator_id.trim()
          ? body.coordinator_id.trim()
          : null;
      const suppliedCoordName =
        typeof body?.coordinator_name === 'string' ? body.coordinator_name.trim().slice(0, 120) : '';

      if (suppliedCoordId && suppliedCoordName) {
        coordinatorId = suppliedCoordId;
        coordinatorName = suppliedCoordName;
      } else {
        try {
          const { data: coords, error: coordErr } = await client
            .from('coordinators')
            .select('id, name, branch, status')
            .eq('year', targetYear);
          if (coordErr) {
            console.warn('Coordinator messages POST coordinator lookup warning:', coordErr.message);
          }
          const matched = (coords || []).filter(
            (c) => c.status !== 'Inactive' && isBranchMatch(c.branch, targetBranch)
          );
          if (matched.length > 0) {
            coordinatorId = matched.map((c) => c.id).join(',');
            coordinatorName = matched.map((c) => c.name).join(', ');
          } else {
            coordinatorName = suppliedCoordName || `${targetBranch} Coordinator`;
          }
        } catch {
          coordinatorName = suppliedCoordName || `${targetBranch} Coordinator`;
        }
      }
    } else {
      // Strictly bind Coordinator replies to verified session (Year + Branch)
      targetYear = String(staff.year || '').trim();
      targetBranch = String(staff.branch || '').trim();
      if (!targetYear || !targetBranch) {
        return NextResponse.json(
          { success: false, error: 'Coordinator session is missing Year or Branch scope.' },
          { status: 403 }
        );
      }
      coordinatorId = staff.id;
      coordinatorName = staff.name || 'Coordinator';
      senderRole = 'coordinator';
      senderName = coordinatorName;
    }

    const row = {
      id: `cmsg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      year: targetYear,
      branch: targetBranch,
      coordinator_id: coordinatorId,
      coordinator_name: coordinatorName,
      sender_role: senderRole,
      sender_name: senderName,
      message: rawMessage,
      is_seen: false,
      seen_at: null,
      seen_by_coordinator_id: null,
      seen_by_coordinator_name: null,
      seen_receipts: [] as SeenReceiptRecord[],
      created_at: new Date().toISOString(),
    };

    let { data, error } = await client
      .from('coordinator_messages')
      .insert(row)
      .select()
      .single();

    if (error && isMissingSeenReceiptsColumnError(error)) {
      const legacyRow = {
        id: row.id,
        year: row.year,
        branch: row.branch,
        coordinator_id: row.coordinator_id,
        coordinator_name: row.coordinator_name,
        sender_role: row.sender_role,
        sender_name: row.sender_name,
        message: row.message,
        is_seen: row.is_seen,
        seen_at: row.seen_at,
        seen_by_coordinator_id: row.seen_by_coordinator_id,
        seen_by_coordinator_name: row.seen_by_coordinator_name,
        created_at: row.created_at,
      };
      const fallbackInsert = await client
        .from('coordinator_messages')
        .insert(legacyRow)
        .select()
        .single();
      data = fallbackInsert.data;
      error = fallbackInsert.error;
    }

    if (error) {
      if (isMissingMessagesTableError(error)) {
        return NextResponse.json(
          {
            success: false,
            tableMissing: true,
            error:
              'Table "coordinator_messages" does not exist in Supabase yet. Copy & run the table SQL in Supabase SQL Editor.',
          },
          { status: 503 }
        );
      }
      console.error('Coordinator messages POST DB error:', error);
      return NextResponse.json({ success: false, error: 'Failed to send message.' }, { status: 500 });
    }

    if (senderRole === 'coordinator') {
      await notifyCoordinatorMessageToAdmin(req, {
        id: data?.id || row.id,
        senderName,
        coordinatorId,
        year: targetYear,
        branch: targetBranch,
        message: rawMessage,
      });
    }

    return NextResponse.json({ success: true, message: data || row }, { status: 201 });
  } catch (err: unknown) {
    console.error('API /api/coordinator-messages POST error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to send message.' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/coordinator-messages
 * Marks Admin message(s) as "Seen" automatically or individually (updating seen_at and coordinator details in DB).
 */
export async function PATCH(req: NextRequest) {
  try {
    const parsed = await safeReadJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }
    const body = parsed.body;
    const staff = await resolveScopedStaffSession(req, resolvePortalSessionHint(req, body?.portal));
    if (!staff) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Staff sign-in required.' },
        { status: 401 }
      );
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unavailable.' },
        { status: 503 }
      );
    }

    const singleId = typeof body?.id === 'string' ? body.id.trim() : '';
    const hasBatchIds = Array.isArray(body?.ids);
    const batchIds: string[] = hasBatchIds
      ? Array.from(
          new Set<string>(
            (body.ids as unknown[])
              .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
              .map((item) => item.trim())
          )
        ).slice(0, 100)
      : [];
    const markAllAdminSeen = body?.markAllAdminSeen === true;

    // Helper: appends THIS coordinator's individual seen receipt with optimistic CAS (and legacy fallback)
    const appendCoordinatorSeenReceipt = async (
      msgId: string,
      coordId: string,
      coordName: string
    ): Promise<{ row: Record<string, unknown> | null; error: unknown }> => {
      for (let attempt = 0; attempt < 3; attempt++) {
        let includeSeenReceipts = true;
        let { data: curr, error: readErr } = await client
          .from('coordinator_messages')
          .select(
            'id, year, branch, coordinator_id, coordinator_name, sender_role, sender_name, message, is_seen, seen_at, seen_by_coordinator_id, seen_by_coordinator_name, seen_receipts, created_at'
          )
          .eq('id', msgId)
          .maybeSingle();

        if (readErr && isMissingSeenReceiptsColumnError(readErr)) {
          includeSeenReceipts = false;
          const legacyRead = await client
            .from('coordinator_messages')
            .select(
              'id, year, branch, coordinator_id, coordinator_name, sender_role, sender_name, message, is_seen, seen_at, seen_by_coordinator_id, seen_by_coordinator_name, created_at'
            )
            .eq('id', msgId)
            .maybeSingle();
          curr = legacyRead.data as typeof curr;
          readErr = legacyRead.error;
        }

        if (readErr || !curr) {
          return { row: null, error: readErr };
        }

        const currRecord = curr as unknown as Record<string, unknown>;
        const existingReceipts = normalizeSeenReceipts(currRecord);
        if (existingReceipts.some((r) => r.coordinator_id === coordId)) {
          return { row: { ...currRecord, seen_receipts: existingReceipts }, error: null };
        }

        const nowIso = new Date().toISOString();
        const nextReceipts: SeenReceiptRecord[] = [
          ...existingReceipts,
          {
            coordinator_id: coordId,
            coordinator_name: coordName,
            seen_at: nowIso,
          },
        ];

        if (!includeSeenReceipts) {
          if (currRecord.is_seen === true) {
            return { row: { ...currRecord, seen_receipts: existingReceipts }, error: null };
          }
          const { data: legUpd, error: legErr } = await client
            .from('coordinator_messages')
            .update({
              is_seen: true,
              seen_at: nowIso,
              seen_by_coordinator_id: coordId,
              seen_by_coordinator_name: coordName,
            })
            .eq('id', msgId)
            .eq('is_seen', false)
            .select()
            .maybeSingle();
          if (legErr) return { row: null, error: legErr };
          if (legUpd) {
            const r = legUpd as Record<string, unknown>;
            return { row: { ...r, seen_receipts: normalizeSeenReceipts(r) }, error: null };
          }
          continue;
        }

        const prevSeenByName =
          typeof currRecord.seen_by_coordinator_name === 'string'
            ? currRecord.seen_by_coordinator_name
            : null;
        const nextNamesSummary = nextReceipts.map((r) => r.coordinator_name).join(', ');
        let updQuery = client
          .from('coordinator_messages')
          .update({
            is_seen: true,
            seen_at: (typeof currRecord.seen_at === 'string' && currRecord.seen_at) || nowIso,
            seen_by_coordinator_id:
              (typeof currRecord.seen_by_coordinator_id === 'string' && currRecord.seen_by_coordinator_id) ||
              coordId,
            seen_by_coordinator_name: nextNamesSummary,
            seen_receipts: nextReceipts,
          })
          .eq('id', msgId);

        updQuery =
          prevSeenByName === null
            ? updQuery.is('seen_by_coordinator_name', null)
            : updQuery.eq('seen_by_coordinator_name', prevSeenByName);

        const { data: updatedRow, error: updErr } = await updQuery.select().maybeSingle();
        if (updErr) {
          return { row: null, error: updErr };
        }
        if (updatedRow) {
          const r = updatedRow as Record<string, unknown>;
          return { row: { ...r, seen_receipts: normalizeSeenReceipts(r) }, error: null };
        }
      }
      return { row: null, error: null };
    };

    // Coordinator batch or auto-mark-all Seen path
    if (staff.role === 'coordinator' && (hasBatchIds || markAllAdminSeen)) {
      if (!staff.year || !staff.branch) {
        return NextResponse.json(
          { success: false, error: 'Coordinator session is missing Year or Branch scope.' },
          { status: 403 }
        );
      }

      if (hasBatchIds && batchIds.length === 0 && !markAllAdminSeen) {
        return NextResponse.json({ success: true, updatedCount: 0, messages: [] });
      }

      const fetchCandidates = (includeSeenReceipts: boolean) =>
        fetchAllRowsPaginated<Record<string, unknown>>(() => {
          let candidateQuery = (
            includeSeenReceipts
              ? client
                  .from('coordinator_messages')
                  .select(
                    'id, branch, is_seen, seen_at, seen_by_coordinator_id, seen_by_coordinator_name, seen_receipts, created_at'
                  )
              : client
                  .from('coordinator_messages')
                  .select(
                    'id, branch, is_seen, seen_at, seen_by_coordinator_id, seen_by_coordinator_name, created_at'
                  )
          )
            .eq('year', staff.year)
            .eq('sender_role', 'admin')
            .order('id', { ascending: true });

          if (!markAllAdminSeen && batchIds.length > 0) {
            candidateQuery = candidateQuery.in('id', batchIds);
          }
          return candidateQuery;
        });

      let hasSeenReceiptsCol = true;
      let { data: candidates, error: candErr } = await fetchCandidates(true);
      if (candErr && isMissingSeenReceiptsColumnError(candErr)) {
        hasSeenReceiptsCol = false;
        const legacyCand = await fetchCandidates(false);
        candidates = legacyCand.data;
        candErr = legacyCand.error;
      }

      if (candErr) {
        if (isMissingMessagesTableError(candErr)) {
          return NextResponse.json(
            {
              success: false,
              tableMissing: true,
              error: 'Table "coordinator_messages" does not exist in Supabase yet.',
            },
            { status: 503 }
          );
        }
        console.error('Coordinator messages PATCH candidates error:', candErr);
        return NextResponse.json({ success: false, error: 'Failed to update message status.' }, { status: 500 });
      }

      const coordId = staff.id || '';
      const coordName = staff.name || 'Coordinator';
      const pendingIds = (candidates || [])
        .filter((m) => {
          const br = typeof m.branch === 'string' ? m.branch : '';
          if (!staff.branch || !isBranchMatch(br, staff.branch)) return false;
          if (!hasSeenReceiptsCol) {
            return m.is_seen !== true;
          }
          const receipts = normalizeSeenReceipts(m);
          return !receipts.some((r) => r.coordinator_id === coordId);
        })
        .map((m) => String(m.id));

      if (pendingIds.length === 0) {
        return NextResponse.json({ success: true, updatedCount: 0, messages: [] });
      }

      const updatedRows: Array<Record<string, unknown>> = [];
      for (const idToMark of pendingIds) {
        const resUpd = await appendCoordinatorSeenReceipt(idToMark, coordId, coordName);
        if (resUpd.error) {
          console.error('Coordinator messages batch PATCH error:', resUpd.error);
          return NextResponse.json({ success: false, error: 'Failed to update message status.' }, { status: 500 });
        }
        if (resUpd.row) {
          updatedRows.push(resUpd.row);
        }
      }

      return NextResponse.json({
        success: true,
        updatedCount: updatedRows.length,
        messages: updatedRows,
        message: updatedRows[0] || null,
      });
    }

    if (!singleId) {
      return NextResponse.json({ success: false, error: 'Missing message ID.' }, { status: 400 });
    }

    const { data: existing, error: lookupError } = await client
      .from('coordinator_messages')
      .select('*')
      .eq('id', singleId)
      .maybeSingle();

    if (lookupError) {
      if (isMissingMessagesTableError(lookupError)) {
        return NextResponse.json(
          {
            success: false,
            tableMissing: true,
            error: 'Table "coordinator_messages" does not exist in Supabase yet.',
          },
          { status: 503 }
        );
      }
      console.error('Coordinator messages PATCH lookup error:', lookupError);
      return NextResponse.json({ success: false, error: 'Failed to look up message.' }, { status: 500 });
    }

    if (!existing) {
      return NextResponse.json({ success: false, error: 'Message not found.' }, { status: 404 });
    }

    if (staff.role === 'coordinator') {
      if (
        existing.year !== staff.year ||
        !staff.branch ||
        !isBranchMatch(existing.branch, staff.branch)
      ) {
        return NextResponse.json(
          { success: false, error: 'Forbidden: This message belongs to another branch/year.' },
          { status: 403 }
        );
      }
      if (existing.sender_role !== 'admin') {
        return NextResponse.json(
          { success: false, error: 'Only Admin messages can be marked as Seen by Coordinator.' },
          { status: 400 }
        );
      }

      const coordId = staff.id || '';
      const coordName = staff.name || 'Coordinator';
      const existingReceipts = normalizeSeenReceipts(existing as Record<string, unknown>);
      if (existingReceipts.some((r) => r.coordinator_id === coordId)) {
        return NextResponse.json({
          success: true,
          message: { ...existing, seen_receipts: existingReceipts },
        });
      }

      const resUpd = await appendCoordinatorSeenReceipt(singleId, coordId, coordName);
      if (resUpd.error) {
        console.error('Coordinator messages PATCH single error:', resUpd.error);
        return NextResponse.json({ success: false, error: 'Failed to mark message as seen.' }, { status: 500 });
      }
      return NextResponse.json({
        success: true,
        message: resUpd.row || { ...existing, seen_receipts: existingReceipts },
      });
    }

    // Admin marking a coordinator reply as seen
    if (existing.sender_role !== 'coordinator') {
      return NextResponse.json(
        { success: false, error: 'Admin can only mark Coordinator replies as seen.' },
        { status: 400 }
      );
    }

    const updates = {
      is_seen: true,
      seen_at: existing.seen_at || new Date().toISOString(),
    };

    const { data: updated, error: updateErr } = await client
      .from('coordinator_messages')
      .update(updates)
      .eq('id', singleId)
      .select()
      .single();

    if (updateErr) {
      console.error('Coordinator messages Admin PATCH error:', updateErr);
      return NextResponse.json({ success: false, error: 'Failed to update message status.' }, { status: 500 });
    }

    return NextResponse.json({ success: true, message: updated });
  } catch (err: unknown) {
    console.error('API /api/coordinator-messages PATCH error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to update message status.' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/coordinator-messages
 * STRICTLY ADMIN-ONLY: Permanently deletes message(s) from the database.
 */
export async function DELETE(req: NextRequest) {
  try {

    const adminSession = await verifyActiveAdminSession(req);
    if (!adminSession) {
      return NextResponse.json(
        {
          success: false,
          error: 'Forbidden. Only Super Admin can permanently delete messages.',
        },
        { status: 403 }
      );
    }

    const client = getSupabaseClient();
    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Database service is unavailable.' },
        { status: 503 }
      );
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const scope = searchParams.get('scope');
    const year = searchParams.get('year');

    if (year && !ALLOWED_YEARS.has(year)) {
      return NextResponse.json(
        { success: false, error: 'Invalid academic year filter.' },
        { status: 400 }
      );
    }

    if (id) {
      const { data: deletedRows, error } = await client
        .from('coordinator_messages')
        .delete()
        .eq('id', id)
        .select('id');

      if (error) {
        console.error('Coordinator messages DELETE id error:', error);
        if (isMissingMessagesTableError(error)) {
          return NextResponse.json(
            { success: false, tableMissing: true, error: 'Coordinator messages table is not initialized yet.' },
            { status: 503 }
          );
        }
        return NextResponse.json({ success: false, error: 'Failed to delete message.' }, { status: 500 });
      }
      return NextResponse.json({
        success: true,
        deletedCount: deletedRows?.length || 0,
      });
    }

    if (scope === 'seen') {
      let query = client.from('coordinator_messages').delete().eq('is_seen', true);
      if (year && ALLOWED_YEARS.has(year)) {
        query = query.eq('year', year);
      }
      const { data: deletedRows, error } = await query.select('id');
      if (error) {
        console.error('Coordinator messages DELETE seen error:', error);
        if (isMissingMessagesTableError(error)) {
          return NextResponse.json(
            { success: false, tableMissing: true, error: 'Coordinator messages table is not initialized yet.' },
            { status: 503 }
          );
        }
        return NextResponse.json({ success: false, error: 'Failed to delete seen messages.' }, { status: 500 });
      }
      return NextResponse.json({
        success: true,
        deletedCount: deletedRows?.length || 0,
      });
    }

    if (scope === 'all') {
      let query = client.from('coordinator_messages').delete().neq('id', '');
      if (year && ALLOWED_YEARS.has(year)) {
        query = query.eq('year', year);
      }
      const { data: deletedRows, error } = await query.select('id');
      if (error) {
        console.error('Coordinator messages DELETE all error:', error);
        if (isMissingMessagesTableError(error)) {
          return NextResponse.json(
            { success: false, tableMissing: true, error: 'Coordinator messages table is not initialized yet.' },
            { status: 503 }
          );
        }
        return NextResponse.json({ success: false, error: 'Failed to clear messages.' }, { status: 500 });
      }
      return NextResponse.json({
        success: true,
        deletedCount: deletedRows?.length || 0,
      });
    }

    return NextResponse.json(
      { success: false, error: 'Missing message ID or valid delete scope.' },
      { status: 400 }
    );
  } catch (err: unknown) {
    console.error('API /api/coordinator-messages DELETE error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to delete message(s).' },
      { status: 500 }
    );
  }
}

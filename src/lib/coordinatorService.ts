import { 
  CoordinatorRecord, 
  fetchCoordinatorsFromSupabase, 
  insertCoordinatorToSupabase, 
  updateCoordinatorInSupabase, 
  deleteCoordinatorFromSupabase 
} from './supabaseService';
import { isSupabaseConfigured } from './supabase';

export const INITIAL_COORDINATORS: CoordinatorRecord[] = [];

const LOCAL_STORAGE_KEY = 'notehub_coordinators';

export function getStoredCoordinators(): CoordinatorRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed;
    }
    return [];
  } catch {
    return [];
  }
}

export function saveStoredCoordinators(list: CoordinatorRecord[]) {
  if (typeof window === 'undefined') return;
  try {
    // Never persist coordinator passwords or private admin-only mobile numbers into browser localStorage
    const sanitized = list.map(({ password: _ignored, mobile_number: _ignoredMobile, ...safe }) => safe);
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(sanitized));
  } catch (err) {
    console.error('Failed to save coordinators to localStorage', err);
  }
}

/**
 * Checks if coordinator branch matches the user selected branch.
 * Normalizes approved NoteBase branches without false cross-matching between distinct specializations (e.g. CSE vs CSE(AI&ML)).
 */
/**
 * Normalize branch names to canonical tokens for matching and rate-limit keying.
 */
export function normalizeBranch(str: string): string {
  const raw = str.toLowerCase().replace(/[\s\-_()&]/g, '');
  if (
    raw.includes('aiml') ||
    raw.includes('aiandml') ||
    raw.includes('artificialintelligencemachinelearning') ||
    (raw.includes('ai') && raw.includes('ml'))
  ) {
    return 'cse_aiml';
  }
  if (raw.includes('ds') || raw.includes('datascience')) return 'cse_ds';
  if (raw === 'it' || raw.includes('informationtechnology')) return 'it';
  if (raw.includes('petroleum')) return 'petroleum';
  if (raw.includes('chemical')) return 'chemical';
  if (raw.includes('civil')) return 'civil';
  if (raw.includes('mechanical')) return 'mechanical';
  if (raw.includes('electrical')) return 'electrical';
  if (raw.includes('electronics') || raw.includes('ece') || raw.includes('communication')) return 'ece';
  if (raw.includes('abcd')) return 'group_abcd';
  if (raw.includes('efgh')) return 'group_efgh';
  if (raw === 'cse' || raw.includes('computerscience')) return 'cse_core';
  return raw;
}

export function isBranchMatch(coordBranch: string, selectedBranch: string): boolean {
  if (!coordBranch || !selectedBranch) return false;
  const c = coordBranch.trim().toLowerCase().replace(/\s+/g, '');
  const s = selectedBranch.trim().toLowerCase().replace(/\s+/g, '');
  if (c === s) return true;

  return normalizeBranch(coordBranch) === normalizeBranch(selectedBranch);
}

const BRANCH_ALIAS_GROUPS: string[][] = [
  ['CSE(AI&ML)', 'CSE (AI&ML)', 'CSE (AI & ML)', 'Computer Science & Engineering (AI & ML)', 'Artificial Intelligence & Machine Learning'],
  ['CSE(DS)', 'CSE (DS)', 'Artificial Intelligence & Data Science (AI/DS)', 'Computer Science & Engineering (DS)'],
  ['Computer Science & Engineering (CSE)', 'Computer Science & Engineering', 'CSE'],
  ['Information Technology (IT)', 'Information Technology', 'IT'],
  ['Petroleum Engineering', 'Petroleum'],
  ['Chemical Engineering', 'Chemical'],
  ['Civil Engineering', 'Civil Engineering (CE)', 'Civil'],
  ['Mechanical Engineering', 'Mechanical Engineering (ME)', 'Mechanical'],
  ['Electrical Engineering', 'Electrical Engineering (EE)', 'Electrical'],
  ['Electronics & Communication Engineering', 'Electronics & Communication (ECE)', 'Electronics & Communication', 'ECE'],
  ['ABCD Group', 'Group ABCD', 'ABCD'],
  ['EFGH Group', 'Group EFGH', 'EFGH'],
];

/**
 * Expands a canonical or legacy branch name to all equivalent branch aliases for SQL `.in('branch', ...)` filters.
 */
export function getBranchFilterAliases(selectedBranch: string): string[] {
  const clean = (selectedBranch || '').trim();
  if (!clean) return [];
  const results = new Set<string>([clean]);
  for (const group of BRANCH_ALIAS_GROUPS) {
    if (group.some((alias) => isBranchMatch(alias, clean))) {
      for (const alias of group) {
        results.add(alias);
      }
    }
  }
  return Array.from(results);
}

export type CombinationSyncScope = 'subjects' | 'documents' | 'lectures' | 'issues' | 'messages' | 'all';

const COMBO_SYNC_CHANNEL = 'notebase_combo_sync';

/**
 * Notifies open browser tabs (Admin <-> Coordinator / Co-Coordinators) that shared
 * data for a (year, branch) combination changed so they can refresh immediately.
 */
export function broadcastCombinationSync(
  year: string,
  branch: string,
  scope: CombinationSyncScope = 'all'
) {
  if (typeof window === 'undefined' || !year || !branch) return;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(COMBO_SYNC_CHANNEL);
      ch.postMessage({ year, branch, scope, ts: Date.now() });
      ch.close();
    }
  } catch {
    // Ignore when BroadcastChannel is restricted
  }
}

/**
 * Subscribes to cross-tab combination sync events for a specific (year, branch).
 */
export function subscribeCombinationSync(
  year: string,
  branch: string,
  onSync: (scope: CombinationSyncScope) => void
): () => void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return () => {};
  }
  try {
    const ch = new BroadcastChannel(COMBO_SYNC_CHANNEL);
    ch.onmessage = (event: MessageEvent) => {
      const data = event?.data;
      if (!data || typeof data.year !== 'string' || typeof data.branch !== 'string') return;
      if (data.year === year && isBranchMatch(data.branch, branch)) {
        onSync((data.scope as CombinationSyncScope) || 'all');
      }
    };
    return () => {
      try {
        ch.close();
      } catch {}
    };
  } catch {
    return () => {};
  }
}

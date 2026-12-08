import fs from 'fs';
import path from 'path';

export interface GitHubReleaseApkInfo {
  appName: string;
  tagline: string;
  version: string;
  releaseDate: string;
  fileSize: string;
  downloadUrl: string;
  assetName: string;
  sourceLabel: string;
  coordinatorDownloadUrl?: string;
  coordinatorFileSize?: string;
  coordinatorVersion?: string;
}

const GITHUB_OWNER = (process.env.GITHUB_REPO_OWNER || 'pushpendra-gora').trim();
const GITHUB_REPO = (process.env.GITHUB_REPO_NAME || 'NoteBase').trim();
const FALLBACK_STUDENT_SIZE_BYTES = 1621610;
const FALLBACK_COORDINATOR_SIZE_BYTES = 1621478;
const FALLBACK_RELEASE_DATE_ISO = '2026-12-07T15:41:00Z';

interface GitHubAsset {
  name?: string;
  size?: number;
  browser_download_url?: string;
  updated_at?: string;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  name?: string;
  published_at?: string;
  created_at?: string;
  assets?: GitHubAsset[];
}

export function formatBytesCompact(bytes?: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(2)} MB`;
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}

export function formatReleaseDate(isoDate?: string | null): string {
  if (!isoDate) return 'Latest Build';
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return 'Latest Build';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(parsed);
}

function isSafeGitHubDownloadUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'github.com' ||
      host.endsWith('.github.com') ||
      host.endsWith('.githubusercontent.com')
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function readLocalStudentVersionFallback(): { studentVersion: string; coordinatorVersion: string } {
  try {
    const gradlePath = path.join(process.cwd(), 'android-app', 'app', 'build.gradle');
    const raw = fs.readFileSync(gradlePath, 'utf8');
    const studentMatch = raw.match(/student\s*\{[\s\S]*?versionName\s+["']([^"']+)["']/);
    const coordMatch = raw.match(/coordinator\s*\{[\s\S]*?versionName\s+["']([^"']+)["']/);
    return {
      studentVersion: studentMatch?.[1] ? `v${studentMatch[1].replace(/^v/i, '')}` : 'v1.1.0',
      coordinatorVersion: coordMatch?.[1] ? `v${coordMatch[1].replace(/^v/i, '')}` : 'v1.0.0',
    };
  } catch {
    return { studentVersion: 'v1.1.0', coordinatorVersion: 'v1.0.0' };
  }
}

function readLocalApkStats(filename: string): { sizeBytes: number | null; mtimeIso: string | null } {
  try {
    const filePath = path.join(process.cwd(), filename);
    const stat = fs.statSync(filePath);
    if (stat.isFile() && stat.size > 0) {
      return {
        sizeBytes: stat.size,
        mtimeIso: stat.mtime.toISOString(),
      };
    }
  } catch {}
  return { sizeBytes: null, mtimeIso: null };
}

function pickStudentAsset(assets: GitHubAsset[]): GitHubAsset | null {
  const apkAssets = assets.filter(
    (a) => typeof a?.name === 'string' && a.name.toLowerCase().endsWith('.apk') && isSafeGitHubDownloadUrl(a.browser_download_url)
  );
  if (apkAssets.length === 0) return null;
  return (
    apkAssets.find((a) => a.name!.toLowerCase().includes('student')) ||
    apkAssets.find((a) => !a.name!.toLowerCase().includes('coordinator')) ||
    apkAssets[0]
  );
}

function pickCoordinatorAsset(assets: GitHubAsset[]): GitHubAsset | null {
  return (
    assets.find(
      (a) =>
        typeof a?.name === 'string' &&
        a.name.toLowerCase().endsWith('.apk') &&
        a.name.toLowerCase().includes('coordinator') &&
        isSafeGitHubDownloadUrl(a.browser_download_url)
    ) || null
  );
}

export async function getLatestApkRelease(): Promise<GitHubReleaseApkInfo> {
  const localVersions = readLocalStudentVersionFallback();
  const localStudentStat = readLocalApkStats('NoteBase-Student.apk');
  const localCoordStat = readLocalApkStats('NoteBase-Coordinator.apk');

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'NoteBase-Release-Page',
  };
  const ghToken = (process.env.GITHUB_TOKEN || '').trim();
  if (ghToken) {
    headers.Authorization = `Bearer ${ghToken}`;
  }

  try {
    const res = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/releases/latest`,
      {
        headers,
        next: { revalidate: 120 },
        signal: AbortSignal.timeout(6000),
      }
    );

    if (res.ok) {
      const release = (await res.json()) as GitHubReleaseResponse;
      const assets = Array.isArray(release.assets) ? release.assets : [];
      const studentAsset = pickStudentAsset(assets);
      const coordAsset = pickCoordinatorAsset(assets);
      const safeStudentUrl = isSafeGitHubDownloadUrl(studentAsset?.browser_download_url);

      if (studentAsset && safeStudentUrl) {
        const rawTag = (release.tag_name || release.name || localVersions.studentVersion).trim();
        const normalizedVersion = rawTag.startsWith('v') || rawTag.startsWith('V') ? rawTag : `v${rawTag}`;
        const rawDate = release.published_at || studentAsset.updated_at || release.created_at || FALLBACK_RELEASE_DATE_ISO;
        const safeCoordUrl = isSafeGitHubDownloadUrl(coordAsset?.browser_download_url);
        const fallbackCoordUrl = `https://github.com/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/raw/main/NoteBase-Coordinator.apk`;

        return {
          appName: 'NoteBase',
          tagline: 'Handwritten Notes, PYQs & Lectures — Fast & Offline Ready',
          version: normalizedVersion,
          releaseDate: formatReleaseDate(rawDate),
          fileSize: formatBytesCompact(studentAsset.size ?? localStudentStat.sizeBytes ?? FALLBACK_STUDENT_SIZE_BYTES),
          downloadUrl: safeStudentUrl,
          assetName: studentAsset.name || 'NoteBase-Student.apk',
          sourceLabel: 'Official GitHub Release',
          coordinatorDownloadUrl: safeCoordUrl || fallbackCoordUrl,
          coordinatorFileSize: safeCoordUrl
            ? formatBytesCompact(coordAsset?.size ?? localCoordStat.sizeBytes ?? FALLBACK_COORDINATOR_SIZE_BYTES)
            : formatBytesCompact(localCoordStat.sizeBytes ?? FALLBACK_COORDINATOR_SIZE_BYTES),
          coordinatorVersion: safeCoordUrl ? localVersions.coordinatorVersion || normalizedVersion : localVersions.coordinatorVersion,
        };
      }
    }
  } catch {
    // Graceful fallback below when GitHub Release API is unavailable or no release tag has been published yet
  }

  return {
    appName: 'NoteBase',
    tagline: 'Handwritten Notes, PYQs & Lectures — Fast & Offline Ready',
    version: localVersions.studentVersion,
    releaseDate: formatReleaseDate(FALLBACK_RELEASE_DATE_ISO),
    fileSize: formatBytesCompact(localStudentStat.sizeBytes ?? FALLBACK_STUDENT_SIZE_BYTES),
    downloadUrl: `https://github.com/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/raw/main/NoteBase-Student.apk`,
    assetName: 'NoteBase-Student.apk',
    sourceLabel: 'Latest GitHub Build',
    coordinatorDownloadUrl: `https://github.com/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/raw/main/NoteBase-Coordinator.apk`,
    coordinatorFileSize: formatBytesCompact(localCoordStat.sizeBytes ?? FALLBACK_COORDINATOR_SIZE_BYTES),
    coordinatorVersion: localVersions.coordinatorVersion,
  };
}

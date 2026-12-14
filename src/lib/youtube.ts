import { normalizeSafeExternalUrl, normalizeTrustedEmbedUrl, TRUSTED_LECTURE_EMBED_HOSTS } from './urlSafety';

export interface YouTubePlaylistVideo {
  videoId: string;
  title: string;
  duration?: string;
  channel?: string;
  index: number;
  thumbnail: string;
}

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

export function isYouTubeUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && YOUTUBE_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function extractYouTubeVideoId(url?: string | null): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!isYouTubeUrl(trimmed)) return '';

  const watchMatch = trimmed.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
  if (watchMatch?.[1]) return watchMatch[1];

  const pathMatch = trimmed.match(
    /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:embed|shorts|live)\/)([a-zA-Z0-9_-]{11})/
  );
  if (pathMatch?.[1] && pathMatch[1] !== 'videoseries') {
    return pathMatch[1];
  }
  return '';
}

export function extractYouTubePlaylistId(url?: string | null): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!isYouTubeUrl(trimmed)) return '';

  try {
    const parsed = new URL(trimmed);
    const listParam = (parsed.searchParams.get('list') || '').trim();
    if (listParam && /^[a-zA-Z0-9_-]{8,120}$/.test(listParam)) {
      return listParam;
    }
  } catch {}

  const listMatch = trimmed.match(/[?&]list=([a-zA-Z0-9_-]{8,120})/);
  return listMatch?.[1] || '';
}

export function buildYouTubeWatchUrl(
  videoId?: string | null,
  playlistId?: string | null,
  fallbackUrl?: string | null
): string {
  const cleanVid = videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId.trim()) ? videoId.trim() : '';
  const cleanList = playlistId && /^[a-zA-Z0-9_-]{8,120}$/.test(playlistId.trim()) ? playlistId.trim() : '';

  if (cleanVid && cleanList) {
    return `https://www.youtube.com/watch?v=${cleanVid}&list=${cleanList}`;
  }
  if (cleanVid) {
    return `https://www.youtube.com/watch?v=${cleanVid}`;
  }
  if (cleanList) {
    return `https://www.youtube.com/playlist?list=${cleanList}`;
  }
  return normalizeSafeExternalUrl(fallbackUrl) || '';
}

export function buildLectureEmbedUrl(
  url?: string | null,
  overrideVideoId?: string | null
): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';

  const playlistId = extractYouTubePlaylistId(trimmed);
  const urlVideoId = extractYouTubeVideoId(trimmed);
  const cleanOverride =
    overrideVideoId && /^[a-zA-Z0-9_-]{11}$/.test(overrideVideoId.trim())
      ? overrideVideoId.trim()
      : '';
  const targetVideoId = cleanOverride || urlVideoId;

  if (targetVideoId && playlistId) {
    return `https://www.youtube-nocookie.com/embed/${targetVideoId}?list=${encodeURIComponent(playlistId)}&autoplay=1&rel=0&modestbranding=1&enablejsapi=1&fs=1`;
  }
  if (targetVideoId) {
    return `https://www.youtube-nocookie.com/embed/${targetVideoId}?autoplay=1&rel=0&modestbranding=1&enablejsapi=1&fs=1`;
  }
  if (playlistId) {
    return `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(playlistId)}&autoplay=1&rel=0&modestbranding=1&enablejsapi=1&fs=1`;
  }

  const embedCandidate = normalizeTrustedEmbedUrl(trimmed, TRUSTED_LECTURE_EMBED_HOSTS);
  if (embedCandidate && embedCandidate.includes('youtube.com/embed/')) {
    const glue = embedCandidate.includes('?') ? '&' : '?';
    return `${embedCandidate}${glue}autoplay=1&rel=0&modestbranding=1&fs=1&enablejsapi=1`;
  }

  const driveMatch =
    trimmed.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) ||
    (trimmed.includes('drive.google.com') ? trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/) : null);
  if (driveMatch?.[1]) {
    return `https://drive.google.com/file/d/${driveMatch[1]}/preview`;
  }

  return normalizeTrustedEmbedUrl(trimmed, TRUSTED_LECTURE_EMBED_HOSTS) || '';
}

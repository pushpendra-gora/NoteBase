import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/lib/supabase';
import {
  checkPersistentRateLimit,
  getClientIp,
  recordPersistentFailedAttempt,
} from '@/lib/serverAuth';
import type { YouTubePlaylistVideo } from '@/lib/youtube';

export const dynamic = 'force-dynamic';

const VALID_PLAYLIST_ID_REGEX = /^[a-zA-Z0-9_-]{8,120}$/;
const YT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const YT_RATE_WINDOW_MS = 5 * 60 * 1000;
const YT_MAX_REQUESTS = 40;

async function readBoundedText(res: Response, maxBytes = YT_MAX_RESPONSE_BYTES): Promise<string> {
  const declaredLen = Number(res.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new Error('Upstream response too large');
  }
  const reader = res.body?.getReader();
  if (!reader) {
    const buf = await res.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      throw new Error('Upstream response exceeded size limit');
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(buf);
  }
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new Error('Upstream response exceeded size limit');
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    try {
      reader.releaseLock();
    } catch {}
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

function extractBalancedJsonObject(source: string, startBraceIdx: number): string | null {
  if (startBraceIdx < 0 || startBraceIdx >= source.length || source[startBraceIdx] !== '{') {
    return null;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startBraceIdx; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startBraceIdx, i + 1);
      }
    }
  }
  return null;
}

function parseYtInitialDataFromHtml(html: string): Record<string, unknown> | null {
  const markers = ['var ytInitialData = ', 'window["ytInitialData"] = ', 'ytInitialData = '];
  for (const marker of markers) {
    const idx = html.indexOf(marker);
    if (idx === -1) continue;
    const braceIdx = html.indexOf('{', idx + marker.length);
    if (braceIdx === -1) continue;
    const jsonSlice = extractBalancedJsonObject(html, braceIdx);
    if (!jsonSlice) continue;
    try {
      const parsed: unknown = JSON.parse(jsonSlice);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next marker
    }
  }
  return null;
}

function readYtText(obj: unknown): string {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  if (typeof obj === 'object') {
    const rec = obj as { simpleText?: unknown; runs?: unknown };
    if (typeof rec.simpleText === 'string') return rec.simpleText;
    if (Array.isArray(rec.runs)) {
      return rec.runs.map((r) => String((r as { text?: unknown } | null)?.text || '')).join('');
    }
  }
  return '';
}

function findNestedByKey(node: unknown, targetKey: string, results: unknown[] = [], depth = 0): unknown[] {
  if (!node || typeof node !== 'object' || depth > 25) return results;
  if (Array.isArray(node)) {
    for (const item of node) {
      findNestedByKey(item, targetKey, results, depth + 1);
    }
    return results;
  }
  const rec = node as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(rec, targetKey)) {
    results.push(rec[targetKey]);
  }
  for (const val of Object.values(rec)) {
    if (val && typeof val === 'object') {
      findNestedByKey(val, targetKey, results, depth + 1);
    }
  }
  return results;
}

function collectVideosFromRendererList(
  items: unknown[],
  seenIds: Set<string>,
  out: YouTubePlaylistVideo[]
): string | null {
  let continuationToken: string | null = null;

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as {
      playlistVideoRenderer?: {
        videoId?: unknown;
        title?: unknown;
        index?: unknown;
        lengthText?: unknown;
        shortBylineText?: unknown;
      };
      continuationItemRenderer?: {
        continuationEndpoint?: {
          continuationCommand?: {
            token?: unknown;
          };
        };
      };
    };
    const renderer = item.playlistVideoRenderer;
    if (renderer && typeof renderer.videoId === 'string') {
      const vid = renderer.videoId.trim();
      if (/^[a-zA-Z0-9_-]{11}$/.test(vid) && !seenIds.has(vid)) {
        const title = readYtText(renderer.title).trim();
        // Skip private/deleted placeholder items when unplayable
        if (title !== '[Private video]' && title !== '[Deleted video]') {
          seenIds.add(vid);
          const indexRaw = parseInt(readYtText(renderer.index), 10);
          out.push({
            videoId: vid,
            title: title || `Video ${out.length + 1}`,
            duration: readYtText(renderer.lengthText).trim() || undefined,
            channel: readYtText(renderer.shortBylineText).trim() || undefined,
            index: Number.isFinite(indexRaw) && indexRaw > 0 ? indexRaw : out.length + 1,
            thumbnail: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`,
          });
        }
      }
      continue;
    }

    const token = item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
    if (typeof token === 'string' && token.trim()) {
      continuationToken = token.trim();
    }
  }

  return continuationToken;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function parseRssFeedVideos(xml: string): { title: string; videos: YouTubePlaylistVideo[] } {
  const feedTitleMatch = xml.match(/<title>([^<]+)<\/title>/);
  const feedTitle = feedTitleMatch?.[1] ? decodeXmlEntities(feedTitleMatch[1].trim()) : '';

  const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
  const videos: YouTubePlaylistVideo[] = [];
  const seenIds = new Set<string>();
  let match: RegExpExecArray | null;

  while ((match = entryRegex.exec(xml)) !== null) {
    const block = match[1];
    const vidMatch = block.match(/<yt:videoId>([a-zA-Z0-9_-]{11})<\/yt:videoId>/);
    if (!vidMatch?.[1]) continue;
    const vid = vidMatch[1];
    if (seenIds.has(vid)) continue;
    seenIds.add(vid);

    const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/);
    const authorMatch = block.match(/<author>\s*<name>([\s\S]*?)<\/name>/);
    videos.push({
      videoId: vid,
      title: titleMatch?.[1] ? decodeXmlEntities(titleMatch[1].trim()) : `Video ${videos.length + 1}`,
      channel: authorMatch?.[1] ? decodeXmlEntities(authorMatch[1].trim()) : undefined,
      index: videos.length + 1,
      thumbnail: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`,
    });
  }

  return { title: feedTitle, videos };
}

export async function GET(req: NextRequest) {
  try {
    const client = getSupabaseClient();
    const rateKey = `yt-playlist:${getClientIp(req)}`;
    const rateCheck = await checkPersistentRateLimit(client, rateKey, YT_MAX_REQUESTS);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { success: false, error: 'Too many playlist requests. Please wait a few minutes.' },
        { status: 429, headers: { 'Retry-After': String(rateCheck.retryAfterSec) } }
      );
    }
    await recordPersistentFailedAttempt(client, rateKey, YT_MAX_REQUESTS, YT_RATE_WINDOW_MS);

    const { searchParams } = new URL(req.url);
    const listId = (searchParams.get('list') || '').trim();

    if (!listId || !VALID_PLAYLIST_ID_REGEX.test(listId)) {
      return NextResponse.json(
        { success: false, error: 'Invalid YouTube playlist ID.' },
        { status: 400 }
      );
    }

    const cacheHeaders = {
      'Cache-Control': 'public, s-maxage=1800, stale-while-revalidate=3600',
    };

    let playlistTitle = '';
    const videos: YouTubePlaylistVideo[] = [];
    const seenIds = new Set<string>();

    // 1. Primary: Parse YouTube playlist page ytInitialData (supports up to 100+ videos, no API key needed)
    try {
      const pageRes = await fetch(
        `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}&hl=en`,
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(8_000),
        }
      );

      if (pageRes.ok) {
        const html = await readBoundedText(pageRes);
        const ytData = parseYtInitialDataFromHtml(html);
        if (ytData) {
          const metadataObj = ytData.metadata as { playlistMetadataRenderer?: { title?: unknown } } | undefined;
          const headerObj = ytData.header as { playlistHeaderRenderer?: { title?: unknown } } | undefined;
          playlistTitle =
            String(metadataObj?.playlistMetadataRenderer?.title || '').trim() ||
            readYtText(headerObj?.playlistHeaderRenderer?.title).trim();

          const listRenderers = findNestedByKey(ytData, 'playlistVideoListRenderer');
          let nextToken: string | null = null;
          for (const rawLr of listRenderers) {
            const lr = rawLr as { contents?: unknown } | null;
            if (Array.isArray(lr?.contents)) {
              const token = collectVideosFromRendererList(lr.contents, seenIds, videos);
              if (token) nextToken = token;
            }
          }

          // Optional 1-page continuation (fetches videos 101–200 cleanly when playlist has >100 items)
          if (nextToken && videos.length > 0 && videos.length < 200) {
            try {
              const contRes = await fetch('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'User-Agent':
                    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                },
                body: JSON.stringify({
                  context: {
                    client: {
                      clientName: 'WEB',
                      clientVersion: '2.20240601.00.00',
                      hl: 'en',
                    },
                  },
                  continuation: nextToken,
                }),
                redirect: 'error',
                signal: AbortSignal.timeout(4_500),
              });
              if (contRes.ok) {
                const contText = await readBoundedText(contRes);
                const contJson = JSON.parse(contText);
                const continuationItems = findNestedByKey(contJson, 'continuationItems');
                for (const ci of continuationItems) {
                  if (Array.isArray(ci)) {
                    collectVideosFromRendererList(ci, seenIds, videos);
                  }
                }
              }
            } catch {
              // Best-effort continuation; keep first 100 videos
            }
          }
        }
      }
    } catch {
      // Fall through to RSS fallback
    }

    // 2. Fallback: YouTube public Atom RSS feed if HTML scrape yielded no items
    if (videos.length === 0) {
      try {
        const rssRes = await fetch(
          `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(listId)}`,
          {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            },
            redirect: 'error',
            signal: AbortSignal.timeout(6_000),
          }
        );
        if (rssRes.ok) {
          const xml = await readBoundedText(rssRes);
          const parsedRss = parseRssFeedVideos(xml);
          if (!playlistTitle && parsedRss.title) {
            playlistTitle = parsedRss.title;
          }
          for (const v of parsedRss.videos) {
            if (!seenIds.has(v.videoId)) {
              seenIds.add(v.videoId);
              videos.push(v);
            }
          }
        }
      } catch {
        // Return clean empty list below
      }
    }

    return NextResponse.json(
      {
        success: true,
        playlistId: listId,
        playlistTitle,
        videos,
      },
      { headers: cacheHeaders }
    );
  } catch (err) {
    console.error('API /api/youtube-playlist error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to load YouTube playlist videos.' },
      { status: 500 }
    );
  }
}

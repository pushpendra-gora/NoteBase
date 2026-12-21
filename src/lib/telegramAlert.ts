import { NextRequest } from 'next/server';
import { getClientIp } from './serverAuth';

export type AdminLoginOutcome =
  | 'success'
  | 'wrong_credentials'
  | 'wrong_credentials_locked'
  | 'rate_limited'
  | 'invalid_input'
  | 'db_uninitialized'
  | 'session_error';

export interface AdminLoginAlertPayload {
  success: boolean;
  adminId?: string;
  outcome: AdminLoginOutcome;
  detail?: string;
}

const RATE_LIMIT_NOTIFY_COOLDOWN_MS = 60_000;
const lastBlockedNotifyByIp = new Map<string, number>();

function escapeTelegramHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function summarizeUserAgent(rawUa: string | null): string {
  const ua = (rawUa || '').trim();
  if (!ua) return 'Unknown device';

  let os = 'Unknown OS';
  if (/android/i.test(ua)) os = 'Android';
  else if (/iphone|ipad|ipod/i.test(ua)) os = 'iOS';
  else if (/windows/i.test(ua)) os = 'Windows';
  else if (/mac os x|macintosh/i.test(ua)) os = 'macOS';
  else if (/linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/; wv\)/i.test(ua) || /notebase/i.test(ua)) browser = 'Android WebView / App';
  else if (/edg\//i.test(ua)) browser = 'Edge';
  else if (/opr\/|opera/i.test(ua)) browser = 'Opera';
  else if (/chrome\//i.test(ua) && !/chromium/i.test(ua)) browser = 'Chrome';
  else if (/safari\//i.test(ua) && !/chrome|chromium/i.test(ua)) browser = 'Safari';
  else if (/firefox\//i.test(ua)) browser = 'Firefox';
  else if (/curl|python|postman|insomnia/i.test(ua)) browser = 'CLI / Script Client';

  const compactRaw = ua.length > 110 ? `${ua.slice(0, 107)}...` : ua;
  return `${browser} on ${os} (${compactRaw})`;
}

function resolveVercelGeoLocation(req: NextRequest): string | null {
  const decodeGeo = (val: string | null): string => {
    if (!val) return '';
    try {
      return decodeURIComponent(val).trim();
    } catch {
      return val.trim();
    }
  };
  const city = decodeGeo(req.headers.get('x-vercel-ip-city'));
  const region = decodeGeo(req.headers.get('x-vercel-ip-country-region'));
  const country = decodeGeo(req.headers.get('x-vercel-ip-country'));
  const parts = [city, region, country].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : null;
}

function formatIstTimestamp(): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(new Date()) + ' IST';
  } catch {
    return new Date().toISOString();
  }
}

function truncateTelegramField(raw: string | null | undefined, maxLen: number): string {
  const clean = (raw || '').trim();
  if (!clean) return '(empty)';
  return clean.length > maxLen ? `${clean.slice(0, Math.max(0, maxLen - 3))}...` : clean;
}

function buildSafeTelegramHtmlText(lines: string[]): string {
  const joined = lines.join('\n');
  if (joined.length <= 4096) return joined;

  // Preserve short structured header lines and trim long trailing details safely without splitting HTML tags
  const trimmedLines = [...lines];
  while (trimmedLines.join('\n').length > 4096 && trimmedLines.length > 1) {
    const lastIdx = trimmedLines.length - 1;
    const line = trimmedLines[lastIdx];
    // Never slice inside an HTML tag (<...>)
    if (!/<[^>]+>/.test(line) && line.length > 80) {
      trimmedLines[lastIdx] = `${line.slice(0, Math.max(20, line.length - 250))}...`;
      if (trimmedLines.join('\n').length <= 4096) break;
    }
    trimmedLines.pop();
  }
  const result = trimmedLines.join('\n');
  if (result.length <= 4096) return result;
  return result.replace(/<[^>]*>/g, '').slice(0, 4090);
}

async function sendTelegramAdminAlert(lines: string[]): Promise<void> {
  const rawToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const botToken = rawToken.replace(/^bot/i, '');
  const chatIdsRaw = (process.env.TELEGRAM_ADMIN_CHAT_ID || process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!botToken || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(botToken) || !chatIdsRaw) {
    return;
  }

  const chatIds = chatIdsRaw
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  if (chatIds.length === 0) {
    return;
  }

  const text = buildSafeTelegramHtmlText(lines);
  // Telegram Bot API requires a literal ':' inside '<bot_id>:<secret>' (encodeURIComponent converts ':' to '%3A' causing 404)
  const endpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;

  await Promise.all(
    chatIds.map(async (chatId) => {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            text,
            parse_mode: 'HTML',
            disable_web_page_preview: true,
          }),
          signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) {
          console.error(`Telegram alert delivery failed with status ${res.status}`);
        }
      } catch {}
    })
  );
}

/**
 * Sends a real-time Telegram Bot alert on every Admin login attempt (success & failure).
 * Reads `TELEGRAM_BOT_TOKEN` and `TELEGRAM_ADMIN_CHAT_ID` strictly on the server.
 */
export async function notifyAdminLoginAttempt(
  req: NextRequest,
  payload: AdminLoginAlertPayload
): Promise<void> {
  const clientIp = getClientIp(req);

  // Prevent repeated rate-limit flood notifications from spamming Telegram within 60s for the same IP
  if (payload.outcome === 'rate_limited') {
    const now = Date.now();
    const prev = lastBlockedNotifyByIp.get(clientIp) || 0;
    if (now - prev < RATE_LIMIT_NOTIFY_COOLDOWN_MS) {
      return;
    }
    if (lastBlockedNotifyByIp.size > 500) {
      lastBlockedNotifyByIp.clear();
    }
    lastBlockedNotifyByIp.set(clientIp, now);
  }

  const statusHeadline = payload.success
    ? '🟢 <b>NoteBase Admin Login: SUCCESS</b>'
    : payload.outcome === 'wrong_credentials_locked' || payload.outcome === 'rate_limited'
    ? '⛔ <b>NoteBase Admin Login: BLOCKED (NOT SUCCESS)</b>'
    : '🔴 <b>NoteBase Admin Login: FAILED (NOT SUCCESS)</b>';

  const statusText = payload.success ? 'Success ✅' : 'Not Success ❌';
  const cleanAdminId = (payload.adminId || '').trim().slice(0, 64) || '(empty)';
  const deviceInfo = summarizeUserAgent(req.headers.get('user-agent'));
  const geo = resolveVercelGeoLocation(req);
  const host = (req.headers.get('host') || 'NoteBase').trim().slice(0, 80);

  const lines = [
    statusHeadline,
    '',
    `<b>Status:</b> ${statusText}`,
    `<b>Admin ID Entered:</b> <code>${escapeTelegramHtml(cleanAdminId)}</code>`,
    `<b>IP Address:</b> <code>${escapeTelegramHtml(clientIp)}</code>`,
    ...(geo ? [`<b>Approx Location:</b> ${escapeTelegramHtml(geo)}`] : []),
    `<b>Device:</b> ${escapeTelegramHtml(deviceInfo)}`,
    `<b>Portal Host:</b> <code>${escapeTelegramHtml(host)}</code>`,
    `<b>Time:</b> ${escapeTelegramHtml(formatIstTimestamp())}`,
    ...(payload.detail ? [`<b>Reason:</b> ${escapeTelegramHtml(payload.detail)}`] : []),
  ];

  await sendTelegramAdminAlert(lines);
}

export interface StudentIssueAlertPayload {
  id: string;
  studentName: string;
  year: string;
  branch: string;
  subject: string;
  description: string;
}

/**
 * Sends an instant Telegram Bot alert to Admin whenever a Student submits an issue.
 */
export async function notifyStudentIssueSubmitted(
  req: NextRequest,
  payload: StudentIssueAlertPayload
): Promise<void> {
  const clientIp = getClientIp(req);
  const geo = resolveVercelGeoLocation(req);
  const host = (req.headers.get('host') || 'NoteBase').trim().slice(0, 80);

  const lines = [
    '🎓 <b>New Student Issue Sent to Admin</b>',
    '',
    `<b>Student:</b> ${escapeTelegramHtml(truncateTelegramField(payload.studentName, 100))}`,
    `<b>Scope:</b> ${escapeTelegramHtml(truncateTelegramField(payload.year, 40))} • ${escapeTelegramHtml(truncateTelegramField(payload.branch, 80))}`,
    `<b>Title:</b> ${escapeTelegramHtml(truncateTelegramField(payload.subject, 160))}`,
    `<b>Issue Details:</b>\n${escapeTelegramHtml(truncateTelegramField(payload.description, 1500))}`,
    '',
    `<b>Issue ID:</b> <code>${escapeTelegramHtml(payload.id)}</code>`,
    `<b>IP Address:</b> <code>${escapeTelegramHtml(clientIp)}</code>`,
    ...(geo ? [`<b>Approx Location:</b> ${escapeTelegramHtml(geo)}`] : []),
    `<b>Portal Host:</b> <code>${escapeTelegramHtml(host)}</code>`,
    `<b>Time:</b> ${escapeTelegramHtml(formatIstTimestamp())}`,
  ];

  await sendTelegramAdminAlert(lines);
}

export interface CoordinatorIssueAlertPayload {
  id: string;
  coordinatorName: string;
  coordinatorId?: string | null;
  year: string;
  branch: string;
  subject: string;
  description: string;
}

/**
 * Sends an instant Telegram Bot alert to Admin whenever a Coordinator submits an issue.
 */
export async function notifyCoordinatorIssueSubmitted(
  req: NextRequest,
  payload: CoordinatorIssueAlertPayload
): Promise<void> {
  const clientIp = getClientIp(req);
  const host = (req.headers.get('host') || 'NoteBase').trim().slice(0, 80);
  const coordLabel = payload.coordinatorId
    ? `${truncateTelegramField(payload.coordinatorName, 100)} (${payload.coordinatorId})`
    : truncateTelegramField(payload.coordinatorName, 100);

  const lines = [
    '🛠️ <b>New Coordinator Issue Sent to Admin</b>',
    '',
    `<b>Coordinator:</b> ${escapeTelegramHtml(coordLabel)}`,
    `<b>Scope:</b> ${escapeTelegramHtml(truncateTelegramField(payload.year, 40))} • ${escapeTelegramHtml(truncateTelegramField(payload.branch, 80))}`,
    `<b>Subject:</b> ${escapeTelegramHtml(truncateTelegramField(payload.subject, 160))}`,
    `<b>Issue Details:</b>\n${escapeTelegramHtml(truncateTelegramField(payload.description, 1500))}`,
    '',
    `<b>Issue ID:</b> <code>${escapeTelegramHtml(payload.id)}</code>`,
    `<b>IP Address:</b> <code>${escapeTelegramHtml(clientIp)}</code>`,
    `<b>Portal Host:</b> <code>${escapeTelegramHtml(host)}</code>`,
    `<b>Time:</b> ${escapeTelegramHtml(formatIstTimestamp())}`,
  ];

  await sendTelegramAdminAlert(lines);
}

export interface CoordinatorMessageAlertPayload {
  id: string;
  senderName: string;
  coordinatorId?: string | null;
  year: string;
  branch: string;
  message: string;
}

/**
 * Sends an instant Telegram Bot alert to Admin whenever a Coordinator sends a direct message in Talk to Admin.
 */
export async function notifyCoordinatorMessageToAdmin(
  req: NextRequest,
  payload: CoordinatorMessageAlertPayload
): Promise<void> {
  const clientIp = getClientIp(req);
  const host = (req.headers.get('host') || 'NoteBase').trim().slice(0, 80);
  const coordLabel = payload.coordinatorId
    ? `${truncateTelegramField(payload.senderName, 100)} (${payload.coordinatorId})`
    : truncateTelegramField(payload.senderName, 100);

  const lines = [
    '💬 <b>Coordinator Message Sent to Admin</b>',
    '',
    `<b>Coordinator:</b> ${escapeTelegramHtml(coordLabel)}`,
    `<b>Scope:</b> ${escapeTelegramHtml(truncateTelegramField(payload.year, 40))} • ${escapeTelegramHtml(truncateTelegramField(payload.branch, 80))}`,
    `<b>Message:</b>\n${escapeTelegramHtml(truncateTelegramField(payload.message, 1500))}`,
    '',
    `<b>Message ID:</b> <code>${escapeTelegramHtml(payload.id)}</code>`,
    `<b>IP Address:</b> <code>${escapeTelegramHtml(clientIp)}</code>`,
    `<b>Portal Host:</b> <code>${escapeTelegramHtml(host)}</code>`,
    `<b>Time:</b> ${escapeTelegramHtml(formatIstTimestamp())}`,
  ];

  await sendTelegramAdminAlert(lines);
}

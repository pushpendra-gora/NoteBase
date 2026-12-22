using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace NoteBaseDesktop
{
    internal static class PortalConfig
    {
#if PORTAL_COORDINATOR
        public const string PortalKey = "Coordinator";
        public const string AppTitle = "NoteBase Coordinator";
        public const string PortalUrl = "https://notebase-sigma.vercel.app/coordinator";
        public const string WindowClass = "NoteBaseCoordinatorApp";
#elif PORTAL_ADMIN
        public const string PortalKey = "Admin";
        public const string AppTitle = "NoteBase Admin";
        public const string PortalUrl = "https://notebase-sigma.vercel.app/admin";
        public const string WindowClass = "NoteBaseAdminApp";
#else
        public const string PortalKey = "Student";
        public const string AppTitle = "NoteBase";
        public const string PortalUrl = "https://notebase-sigma.vercel.app/";
        public const string WindowClass = "NoteBaseStudentApp";
#endif
    }

    internal static class DesktopCacheServer
    {
        private const int MAX_REDIRECTS = 6;
        private const int MAX_HEADER_BYTES = 32 * 1024;
        private const int MAX_ANNOTATION_BODY_BYTES = 16 * 1024 * 1024;
        private static readonly object CacheLock = new object();
        private static readonly object DownloadLockMapSync = new object();
        private static readonly Dictionary<string, object> DocDownloadLocks = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);

        private static string _cacheDir;
        private static string _sessionToken;
        private static string _browserPath;
        private static bool _browserIsEdge;
        private static string _profileDir;
        private static TcpListener _listener;
        private static volatile bool _running;
        private static long _lastActivityUtcTicks = DateTime.UtcNow.Ticks;

        public static long LastActivityUtcTicks
        {
            get { return Interlocked.Read(ref _lastActivityUtcTicks); }
        }

        private static void TouchActivity()
        {
            Interlocked.Exchange(ref _lastActivityUtcTicks, DateTime.UtcNow.Ticks);
        }

        private static object GetDocDownloadLock(string safeId)
        {
            lock (DownloadLockMapSync)
            {
                object docLock;
                if (!DocDownloadLocks.TryGetValue(safeId, out docLock))
                {
                    docLock = new object();
                    DocDownloadLocks[safeId] = docLock;
                }
                return docLock;
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool SystemParametersInfo(int uiAction, int uiParam, ref RECT pvParam, int fWinIni);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll")]
        private static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        private static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        public static void ConfigureDesktopBrowser(string browserPath, bool isEdge, string profileDir)
        {
            _browserPath = browserPath;
            _browserIsEdge = isEdge;
            _profileDir = profileDir;
        }

        private static readonly Regex DriveDRegex = new Regex(@"/file/d/([a-zA-Z0-9_-]+)", RegexOptions.Compiled);
        private static readonly Regex DriveIdRegex = new Regex(@"[?&]id=([a-zA-Z0-9_-]+)", RegexOptions.Compiled);
        private static readonly Regex GdriveSchemeRegex = new Regex(@"^gdrive://([a-zA-Z0-9_-]+)", RegexOptions.Compiled);
        private static readonly Regex InputTagRegex = new Regex(@"<input\b([^>]*)>", RegexOptions.IgnoreCase | RegexOptions.Compiled);
        private static readonly Regex NameAttrRegex = new Regex(@"\bname\s*=\s*(?:[""']([^""']+)[""']|([^\s>]+))", RegexOptions.IgnoreCase | RegexOptions.Compiled);
        private static readonly Regex ValueAttrRegex = new Regex(@"\bvalue\s*=\s*(?:[""']([^""']+)[""']|([^\s>]+))", RegexOptions.IgnoreCase | RegexOptions.Compiled);

        public static int Start(string cacheDir, out string sessionToken)
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | SecurityProtocolType.Tls11 | SecurityProtocolType.Tls;

            _cacheDir = cacheDir;
            Directory.CreateDirectory(_cacheDir);

            byte[] rnd = new byte[24];
            using (var rng = RandomNumberGenerator.Create())
            {
                rng.GetBytes(rnd);
            }
            _sessionToken = BitConverter.ToString(rnd).Replace("-", "").ToLowerInvariant();
            sessionToken = _sessionToken;

            _listener = new TcpListener(IPAddress.Loopback, 0);
            _listener.Start();
            _running = true;

            int port = ((IPEndPoint)_listener.LocalEndpoint).Port;

            var acceptThread = new Thread(AcceptLoop)
            {
                IsBackground = true,
                Name = "NoteBaseDesktopCacheAccept"
            };
            acceptThread.Start();

            return port;
        }

        public static void Stop()
        {
            _running = false;
            try
            {
                if (_listener != null) _listener.Stop();
            }
            catch { }
        }

        private static void AcceptLoop()
        {
            while (_running)
            {
                try
                {
                    TcpClient client = _listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(_ => HandleClient(client));
                }
                catch
                {
                    if (!_running) break;
                    Thread.Sleep(50);
                }
            }
        }

        private static bool TryReadHttpRequest(
            NetworkStream stream,
            out string method,
            out string rawTarget,
            out Dictionary<string, string> headers,
            out byte[] bodyBytes)
        {
            method = "";
            rawTarget = "";
            headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            bodyBytes = new byte[0];

            var headerBuf = new MemoryStream();
            byte[] chunk = new byte[4096];
            int headerEndIndex = -1;

            while (headerBuf.Length < MAX_HEADER_BYTES)
            {
                int read = stream.Read(chunk, 0, chunk.Length);
                if (read <= 0) break;
                headerBuf.Write(chunk, 0, read);

                byte[] arr = headerBuf.GetBuffer();
                int len = (int)headerBuf.Length;
                for (int i = 0; i <= len - 4; i++)
                {
                    if (arr[i] == '\r' && arr[i + 1] == '\n' && arr[i + 2] == '\r' && arr[i + 3] == '\n')
                    {
                        headerEndIndex = i;
                        break;
                    }
                }
                if (headerEndIndex >= 0) break;
            }

            if (headerEndIndex < 0) return false;

            byte[] fullBuf = headerBuf.ToArray();
            string headerText = Encoding.ASCII.GetString(fullBuf, 0, headerEndIndex);
            string[] lines = headerText.Split(new[] { "\r\n" }, StringSplitOptions.None);
            if (lines.Length == 0 || string.IsNullOrEmpty(lines[0])) return false;

            string[] reqParts = lines[0].Split(' ');
            if (reqParts.Length < 2) return false;
            method = reqParts[0].ToUpperInvariant();
            rawTarget = reqParts[1];

            for (int i = 1; i < lines.Length; i++)
            {
                string line = lines[i];
                if (string.IsNullOrEmpty(line)) continue;
                int colon = line.IndexOf(':');
                if (colon > 0)
                {
                    string k = line.Substring(0, colon).Trim();
                    string v = line.Substring(colon + 1).Trim();
                    headers[k] = v;
                }
            }

            int contentLength = 0;
            if (headers.ContainsKey("Content-Length"))
            {
                int parsedLen;
                if (int.TryParse(headers["Content-Length"], NumberStyles.Integer, CultureInfo.InvariantCulture, out parsedLen) && parsedLen > 0)
                {
                    if (parsedLen > MAX_ANNOTATION_BODY_BYTES) return false;
                    contentLength = parsedLen;
                }
            }

            if (contentLength > 0)
            {
                bodyBytes = new byte[contentLength];
                int bodyStart = headerEndIndex + 4;
                int leftover = Math.Max(0, fullBuf.Length - bodyStart);
                int copied = Math.Min(leftover, contentLength);
                if (copied > 0)
                {
                    Buffer.BlockCopy(fullBuf, bodyStart, bodyBytes, 0, copied);
                }
                int offset = copied;
                while (offset < contentLength)
                {
                    int r = stream.Read(bodyBytes, offset, contentLength - offset);
                    if (r <= 0) break;
                    offset += r;
                }
                if (offset < contentLength) return false;
            }

            return true;
        }

        private static void HandleClient(TcpClient tcp)
        {
            try
            {
                tcp.ReceiveTimeout = 10000;
                tcp.SendTimeout = 60000;
                using (tcp)
                using (NetworkStream stream = tcp.GetStream())
                {
                    string method;
                    string rawTarget;
                    Dictionary<string, string> headers;
                    byte[] bodyBytes;
                    if (!TryReadHttpRequest(stream, out method, out rawTarget, out headers, out bodyBytes)) return;
                    TouchActivity();

                    string origin = headers.ContainsKey("Origin") ? headers["Origin"] : "";
                    string allowedOrigin = IsAllowedOrigin(origin) ? origin : "https://notebase-sigma.vercel.app";

                    if (method == "OPTIONS")
                    {
                        WriteOptionsResponse(stream, allowedOrigin);
                        return;
                    }

                    if (!string.IsNullOrEmpty(origin) && !IsAllowedOrigin(origin))
                    {
                        WriteJsonResponse(stream, 403, allowedOrigin, "{\"error\":\"Forbidden origin\"}");
                        return;
                    }

                    Uri targetUri;
                    if (!Uri.TryCreate("http://127.0.0.1" + rawTarget, UriKind.Absolute, out targetUri))
                    {
                        WriteJsonResponse(stream, 400, allowedOrigin, "{\"error\":\"Bad request\"}");
                        return;
                    }

                    var query = ParseQueryString(targetUri.Query);
                    string reqToken = headers.ContainsKey("X-NoteBase-Token")
                        ? headers["X-NoteBase-Token"]
                        : (query.ContainsKey("token") ? query["token"] : "");

                    if (!FixedTimeEquals(reqToken, _sessionToken))
                    {
                        WriteJsonResponse(stream, 401, allowedOrigin, "{\"error\":\"Unauthorized\"}");
                        return;
                    }

                    string path = targetUri.AbsolutePath;

                    if (method == "GET" && path == "/health")
                    {
                        WriteJsonResponse(stream, 200, allowedOrigin, "{\"ok\":true}");
                        return;
                    }

                    if (method == "GET" && path == "/cache/list")
                    {
                        var ids = ListCachedDocIds();
                        var json = new JavaScriptSerializer().Serialize(new { ok = true, ids = ids });
                        WriteJsonResponse(stream, 200, allowedOrigin, json);
                        return;
                    }

                    string docId = query.ContainsKey("docId") ? query["docId"] : "";
                    string safeId = SanitizeDocId(docId);

                    if (method == "GET" && path == "/cache/check")
                    {
                        string binPath = Path.Combine(_cacheDir, safeId + ".bin");
                        string metaPath = Path.Combine(_cacheDir, safeId + ".meta");
                        bool exists = false;
                        long sizeBytes = 0;
                        string mime = "application/octet-stream";

                        lock (CacheLock)
                        {
                            if (File.Exists(binPath))
                            {
                                var fi = new FileInfo(binPath);
                                if (fi.Length > 0)
                                {
                                    exists = true;
                                    sizeBytes = fi.Length;
                                    mime = ReadMimeMeta(metaPath);
                                }
                            }
                        }

                        var json = new JavaScriptSerializer().Serialize(new { cached = exists, sizeBytes = sizeBytes, mimeType = mime });
                        WriteJsonResponse(stream, 200, allowedOrigin, json);
                        return;
                    }

                    if (method == "POST" && path == "/cache/remove")
                    {
                        RemoveFromCache(safeId);
                        WriteJsonResponse(stream, 200, allowedOrigin, "{\"ok\":true}");
                        return;
                    }

                    if (method == "GET" && path == "/annotations/get")
                    {
                        if (string.IsNullOrEmpty(docId))
                        {
                            WriteJsonResponse(stream, 400, allowedOrigin, "{\"error\":\"Missing docId\"}");
                            return;
                        }
                        string annPath = Path.Combine(_cacheDir, safeId + ".ann.json");
                        string jsonPayload = "{\"ok\":true,\"strokes\":[]}";
                        lock (CacheLock)
                        {
                            if (File.Exists(annPath))
                            {
                                try
                                {
                                    string stored = File.ReadAllText(annPath, Encoding.UTF8);
                                    if (!string.IsNullOrEmpty(stored) && stored.TrimStart().StartsWith("{"))
                                    {
                                        jsonPayload = stored;
                                    }
                                }
                                catch { }
                            }
                        }
                        WriteJsonResponse(stream, 200, allowedOrigin, jsonPayload);
                        return;
                    }

                    if (method == "POST" && path == "/annotations/save")
                    {
                        if (string.IsNullOrEmpty(docId))
                        {
                            WriteJsonResponse(stream, 400, allowedOrigin, "{\"error\":\"Missing docId\"}");
                            return;
                        }
                        string rawJson = Encoding.UTF8.GetString(bodyBytes ?? new byte[0]).Trim();
                        if (string.IsNullOrEmpty(rawJson) || !rawJson.StartsWith("{") || !rawJson.EndsWith("}"))
                        {
                            WriteJsonResponse(stream, 400, allowedOrigin, "{\"error\":\"Invalid annotation payload\"}");
                            return;
                        }

                        string annPath = Path.Combine(_cacheDir, safeId + ".ann.json");
                        string tmpAnnPath = annPath + ".tmp";
                        lock (CacheLock)
                        {
                            try
                            {
                                if (rawJson.Contains("\"clear\":true"))
                                {
                                    if (File.Exists(annPath)) File.Delete(annPath);
                                }
                                else
                                {
                                    File.WriteAllText(tmpAnnPath, rawJson, Encoding.UTF8);
                                    if (File.Exists(annPath)) File.Delete(annPath);
                                    File.Move(tmpAnnPath, annPath);
                                }
                            }
                            finally
                            {
                                try
                                {
                                    if (File.Exists(tmpAnnPath)) File.Delete(tmpAnnPath);
                                }
                                catch { }
                            }
                        }
                        WriteJsonResponse(stream, 200, allowedOrigin, "{\"ok\":true}");
                        return;
                    }

                    if (method == "POST" && path == "/open-gemini-split")
                    {
                        string extUrl = query.ContainsKey("url") ? query["url"] : "https://gemini.google.com/app";
                        if (!IsAllowedExternalOpenUrl(extUrl))
                        {
                            WriteJsonResponse(stream, 403, allowedOrigin, "{\"error\":\"External host not allowed\"}");
                            return;
                        }
                        if (TryOpenGeminiSplitWindow(extUrl))
                        {
                            WriteJsonResponse(stream, 200, allowedOrigin, "{\"ok\":true,\"split\":true}");
                        }
                        else
                        {
                            WriteJsonResponse(stream, 500, allowedOrigin, "{\"error\":\"Unable to open Gemini split window\"}");
                        }
                        return;
                    }

                    if (method == "GET" && path == "/cache/fetch")
                    {
                        if (string.IsNullOrEmpty(docId))
                        {
                            WriteJsonResponse(stream, 400, allowedOrigin, "{\"error\":\"Missing docId\"}");
                            return;
                        }

                        string sourceUrl = query.ContainsKey("url") ? query["url"] : "";
                        bool cacheOnly = query.ContainsKey("cacheOnly") && query["cacheOnly"] == "1";
                        string expectedCategory = query.ContainsKey("expected") ? (query["expected"] ?? "").Trim().ToLowerInvariant() : "";

                        string binPath = Path.Combine(_cacheDir, safeId + ".bin");
                        string metaPath = Path.Combine(_cacheDir, safeId + ".meta");

                        byte[] cachedBytes = null;
                        string cachedMime = "application/octet-stream";

                        lock (CacheLock)
                        {
                            if (File.Exists(binPath))
                            {
                                var fi = new FileInfo(binPath);
                                if (fi.Length > 0)
                                {
                                    try
                                    {
                                        cachedBytes = File.ReadAllBytes(binPath);
                                        cachedMime = ReadMimeMeta(metaPath);

                                        bool corruptPdf = expectedCategory == "pdf" && !LooksLikePdf(cachedBytes);
                                        bool corruptNonHtml = (expectedCategory == "image" || expectedCategory == "text" || expectedCategory == "pptx" || expectedCategory == "excel") && LooksLikeHtml(cachedBytes, cachedMime);
                                        if (corruptPdf || corruptNonHtml)
                                        {
                                            cachedBytes = null;
                                            if (File.Exists(binPath)) File.Delete(binPath);
                                            if (File.Exists(metaPath)) File.Delete(metaPath);
                                        }
                                        else
                                        {
                                            File.SetLastWriteTimeUtc(binPath, DateTime.UtcNow);
                                            string sniffed = SniffMimeFromBytes(cachedBytes, cachedMime, expectedCategory);
                                            if (!string.Equals(sniffed, cachedMime, StringComparison.OrdinalIgnoreCase))
                                            {
                                                cachedMime = sniffed;
                                                try { File.WriteAllText(metaPath, cachedMime, Encoding.UTF8); } catch { }
                                            }
                                        }
                                    }
                                    catch
                                    {
                                        cachedBytes = null;
                                    }
                                }
                            }
                        }

                        if (cachedBytes != null && cachedBytes.Length > 0)
                        {
                            WriteBinaryResponse(stream, 200, allowedOrigin, cachedMime, cachedBytes);
                            return;
                        }

                        if (cacheOnly || string.IsNullOrEmpty(sourceUrl))
                        {
                            WriteJsonResponse(stream, 404, allowedOrigin, "{\"error\":\"Not in disk cache\"}");
                            return;
                        }

                        byte[] downloaded;
                        string resolvedMime;
                        object docLock = GetDocDownloadLock(safeId);
                        lock (docLock)
                        {
                            // Re-check disk cache once inside per-docId lock so concurrent fetches reuse the 1st download
                            lock (CacheLock)
                            {
                                if (File.Exists(binPath) && new FileInfo(binPath).Length > 0)
                                {
                                    try
                                    {
                                        byte[] already = File.ReadAllBytes(binPath);
                                        string alreadyMime = ReadMimeMeta(metaPath);
                                        bool badPdf = expectedCategory == "pdf" && !LooksLikePdf(already);
                                        if (!badPdf && already.Length > 0)
                                        {
                                            cachedBytes = already;
                                            cachedMime = SniffMimeFromBytes(already, alreadyMime, expectedCategory);
                                        }
                                    }
                                    catch { cachedBytes = null; }
                                }
                            }
                            if (cachedBytes != null && cachedBytes.Length > 0)
                            {
                                WriteBinaryResponse(stream, 200, allowedOrigin, cachedMime, cachedBytes);
                                return;
                            }

                            if (!TryDownloadAndCache(safeId, sourceUrl, expectedCategory, out downloaded, out resolvedMime))
                            {
                                WriteJsonResponse(stream, 502, allowedOrigin, "{\"error\":\"Direct Drive download failed\"}");
                                return;
                            }
                        }

                        WriteBinaryResponse(stream, 200, allowedOrigin, resolvedMime, downloaded);
                        return;
                    }

                    WriteJsonResponse(stream, 404, allowedOrigin, "{\"error\":\"Not found\"}");
                }
            }
            catch { }
        }

        private static bool IsAllowedOrigin(string origin)
        {
            if (string.IsNullOrEmpty(origin)) return false;
            string o = origin.Trim().ToLowerInvariant();
            return o == "https://notebase-sigma.vercel.app"
                || o.StartsWith("http://localhost:")
                || o.StartsWith("http://127.0.0.1:");
        }

        private static bool FixedTimeEquals(string a, string b)
        {
            if (a == null || b == null || a.Length != b.Length) return false;
            int diff = 0;
            for (int i = 0; i < a.Length; i++) diff |= a[i] ^ b[i];
            return diff == 0;
        }

        private static string SanitizeDocId(string docId)
        {
            if (string.IsNullOrEmpty(docId)) return "unknown_doc";
            return Regex.Replace(docId.Trim(), @"[^a-zA-Z0-9._-]", "_");
        }

        private static string ReadMimeMeta(string metaPath)
        {
            try
            {
                if (File.Exists(metaPath))
                {
                    string m = File.ReadAllText(metaPath, Encoding.UTF8).Trim();
                    if (!string.IsNullOrEmpty(m)) return m;
                }
            }
            catch { }
            return "application/octet-stream";
        }

        private static string[] ListCachedDocIds()
        {
            var result = new List<string>();
            lock (CacheLock)
            {
                try
                {
                    foreach (string f in Directory.GetFiles(_cacheDir, "*.bin"))
                    {
                        var fi = new FileInfo(f);
                        if (fi.Length > 0)
                        {
                            result.Add(Path.GetFileNameWithoutExtension(f));
                        }
                    }
                }
                catch { }
            }
            return result.ToArray();
        }

        private static void RemoveFromCache(string safeId)
        {
            lock (CacheLock)
            {
                try
                {
                    string binPath = Path.Combine(_cacheDir, safeId + ".bin");
                    string metaPath = Path.Combine(_cacheDir, safeId + ".meta");
                    string annPath = Path.Combine(_cacheDir, safeId + ".ann.json");
                    if (File.Exists(binPath)) File.Delete(binPath);
                    if (File.Exists(metaPath)) File.Delete(metaPath);
                    if (File.Exists(annPath)) File.Delete(annPath);
                }
                catch { }
            }
        }

        private static string ExtractDriveFileId(string rawUrl)
        {
            if (string.IsNullOrEmpty(rawUrl)) return null;
            string t = rawUrl.Trim();
            Match m = GdriveSchemeRegex.Match(t);
            if (m.Success) return m.Groups[1].Value;
            m = DriveDRegex.Match(t);
            if (m.Success) return m.Groups[1].Value;
            Uri parsed;
            if (Uri.TryCreate(t, UriKind.Absolute, out parsed))
            {
                string host = parsed.Host.ToLowerInvariant();
                if (host == "drive.google.com" || host == "drive.usercontent.google.com" || host == "docs.google.com")
                {
                    m = DriveIdRegex.Match(t);
                    if (m.Success) return m.Groups[1].Value;
                }
            }
            return null;
        }

        private static bool IsAllowedSourceUrl(string rawUrl)
        {
            Uri parsed;
            if (!Uri.TryCreate(rawUrl, UriKind.Absolute, out parsed)) return false;
            if (parsed.Scheme != Uri.UriSchemeHttps || !string.IsNullOrEmpty(parsed.UserInfo)) return false;
            string h = parsed.Host.ToLowerInvariant();
            return h == "drive.google.com"
                || h == "drive.usercontent.google.com"
                || h == "docs.google.com"
                || h == "lh3.googleusercontent.com"
                || h.EndsWith(".googleusercontent.com")
                || h.EndsWith(".supabase.co")
                || h.EndsWith(".supabase.in")
                || h == "notebase-sigma.vercel.app";
        }

        private static bool IsAllowedExternalOpenUrl(string rawUrl)
        {
            if (string.IsNullOrEmpty(rawUrl)) return false;
            string trimmed = rawUrl.Trim();
            // Prevent Chromium CLI flag/quote breakout when interpolated into ProcessStartInfo.Arguments
            if (trimmed.IndexOf('"') >= 0 || trimmed.IndexOf('\'') >= 0 || Regex.IsMatch(trimmed, @"[\s<>`\\]"))
            {
                return false;
            }
            Uri parsed;
            if (!Uri.TryCreate(trimmed, UriKind.Absolute, out parsed)) return false;
            if (parsed.Scheme != Uri.UriSchemeHttps || !string.IsNullOrEmpty(parsed.UserInfo)) return false;
            string h = parsed.Host.ToLowerInvariant();
            return h == "gemini.google.com" || h == "aistudio.google.com";
        }

        private static RECT GetPrimaryWorkArea()
        {
            var r = new RECT { Left = 0, Top = 0, Right = 1280, Bottom = 800 };
            try
            {
                SystemParametersInfo(0x0030, 0, ref r, 0);
            }
            catch { }
            if (r.Right - r.Left < 400 || r.Bottom - r.Top < 300)
            {
                r = new RECT { Left = 0, Top = 0, Right = 1280, Bottom = 800 };
            }
            return r;
        }

        private static bool IsChromiumTopLevelWindow(IntPtr hWnd)
        {
            try
            {
                var cls = new StringBuilder(64);
                int n = GetClassName(hWnd, cls, cls.Capacity);
                if (n <= 0) return false;
                string className = cls.ToString();
                return className.StartsWith("Chrome_WidgetWin", StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return false;
            }
        }

        private static IntPtr FindVisibleWindowByTitleContains(IntPtr excludeHwnd, bool chromiumOnly, params string[] keywords)
        {
            IntPtr found = IntPtr.Zero;
            try
            {
                EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
                {
                    if (hWnd == excludeHwnd || !IsWindowVisible(hWnd)) return true;
                    if (chromiumOnly && !IsChromiumTopLevelWindow(hWnd)) return true;
                    int len = GetWindowTextLength(hWnd);
                    if (len <= 0) return true;
                    var sb = new StringBuilder(len + 1);
                    GetWindowText(hWnd, sb, sb.Capacity);
                    string title = sb.ToString();
                    foreach (string kw in keywords)
                    {
                        if (!string.IsNullOrEmpty(kw) && title.IndexOf(kw, StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            found = hWnd;
                            return false;
                        }
                    }
                    return true;
                }, IntPtr.Zero);
            }
            catch { }
            return found;
        }

        private static void SnapWindowToRect(IntPtr hWnd, int x, int y, int width, int height)
        {
            if (hWnd == IntPtr.Zero) return;
            try
            {
                ShowWindow(hWnd, 9);
                MoveWindow(hWnd, x, y, width, height, true);
                SetForegroundWindow(hWnd);
            }
            catch { }
        }

        private static bool TryOpenGeminiSplitWindow(string extUrl)
        {
            try
            {
                Uri safeUri;
                if (!IsAllowedExternalOpenUrl(extUrl) || !Uri.TryCreate(extUrl.Trim(), UriKind.Absolute, out safeUri))
                {
                    return false;
                }
                string canonicalUrl = safeUri.AbsoluteUri;
                if (canonicalUrl.IndexOf('"') >= 0 || Regex.IsMatch(canonicalUrl, @"\s"))
                {
                    return false;
                }

                RECT work = GetPrimaryWorkArea();
                int workW = work.Right - work.Left;
                int workH = work.Bottom - work.Top;
                int leftW = workW / 2;
                int rightX = work.Left + leftW;
                int rightW = workW - leftW;

                IntPtr noteBaseHwnd = FindVisibleWindowByTitleContains(IntPtr.Zero, true, PortalConfig.AppTitle, "NoteBase");
                if (noteBaseHwnd != IntPtr.Zero)
                {
                    SnapWindowToRect(noteBaseHwnd, work.Left, work.Top, leftW, workH);
                }

                IntPtr existingGemini = FindVisibleWindowByTitleContains(noteBaseHwnd, true, "Gemini", "Google Gemini");
                if (existingGemini != IntPtr.Zero)
                {
                    SnapWindowToRect(existingGemini, rightX, work.Top, rightW, workH);
                    return true;
                }

                if (!string.IsNullOrEmpty(_browserPath) && File.Exists(_browserPath) && !string.IsNullOrEmpty(_profileDir))
                {
                    string extraEdgeFlags = _browserIsEdge ? " --disable-features=msEdgeSidebarV2" : "";
                    string args = string.Format(
                        CultureInfo.InvariantCulture,
                        "--app=\"{0}\" --user-data-dir=\"{1}\" --window-position={2},{3} --window-size={4},{5} --no-first-run --no-default-browser-check{6}",
                        canonicalUrl,
                        _profileDir,
                        rightX,
                        work.Top,
                        rightW,
                        workH,
                        extraEdgeFlags
                    );
                    var psi = new ProcessStartInfo
                    {
                        FileName = _browserPath,
                        Arguments = args,
                        UseShellExecute = false,
                        WorkingDirectory = Path.GetDirectoryName(_browserPath) ?? Environment.CurrentDirectory
                    };
                    Process.Start(psi);

                    ThreadPool.QueueUserWorkItem(_ =>
                    {
                        for (int attempt = 0; attempt < 20; attempt++)
                        {
                            Thread.Sleep(220);
                            IntPtr gHwnd = FindVisibleWindowByTitleContains(noteBaseHwnd, true, "Gemini", "Google Gemini", "Sign in - Google");
                            if (gHwnd != IntPtr.Zero)
                            {
                                SnapWindowToRect(gHwnd, rightX, work.Top, rightW, workH);
                                break;
                            }
                        }
                    });
                    return true;
                }

                Process.Start(new ProcessStartInfo(canonicalUrl) { UseShellExecute = true });
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static bool LooksLikePdf(byte[] bytes)
        {
            if (bytes == null || bytes.Length < 5) return false;
            int len = Math.Min(bytes.Length, 1024);
            string head = Encoding.ASCII.GetString(bytes, 0, len);
            return head.Contains("%PDF-");
        }

        private static bool LooksLikeHtml(byte[] bytes, string mime)
        {
            string lowerCt = (mime ?? "").ToLowerInvariant();
            if (lowerCt.Contains("html")) return true;
            if (bytes == null || bytes.Length == 0) return false;
            int len = Math.Min(bytes.Length, 512);
            string lowerPreview = Encoding.UTF8.GetString(bytes, 0, len).TrimStart().ToLowerInvariant();
            return lowerPreview.StartsWith("<!doctype html") || lowerPreview.StartsWith("<html");
        }

        private static string SniffMimeFromBytes(byte[] bytes, string reportedMime, string expectedCategory)
        {
            if (LooksLikePdf(bytes)) return "application/pdf";
            if (bytes != null && bytes.Length >= 8)
            {
                if (bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47) return "image/png";
                if (bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF) return "image/jpeg";
                if (bytes[0] == 0x47 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x38) return "image/gif";
                if (bytes.Length >= 12 &&
                    bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F' &&
                    bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P')
                {
                    return "image/webp";
                }
            }

            string clean = (reportedMime ?? "").Split(';')[0].Trim().ToLowerInvariant();
            if (!string.IsNullOrEmpty(clean) && clean != "application/octet-stream" && clean != "binary/octet-stream")
            {
                return clean;
            }
            if (expectedCategory == "pdf") return "application/pdf";
            if (expectedCategory == "html") return "text/html";
            if (expectedCategory == "text") return "text/plain";
            return "application/octet-stream";
        }

        private static string ExtractDriveConfirmUrl(string html, string driveId)
        {
            if (string.IsNullOrEmpty(html) || string.IsNullOrEmpty(driveId)) return null;
            string confirm = null;
            string uuid = null;
            foreach (Match im in InputTagRegex.Matches(html))
            {
                string attrs = im.Groups[1].Value;
                Match nm = NameAttrRegex.Match(attrs);
                Match vm = ValueAttrRegex.Match(attrs);
                if (!nm.Success || !vm.Success) continue;
                string name = (nm.Groups[1].Success ? nm.Groups[1].Value : nm.Groups[2].Value).Trim();
                string val = (vm.Groups[1].Success ? vm.Groups[1].Value : vm.Groups[2].Value).Trim();
                if (string.Equals(name, "confirm", StringComparison.OrdinalIgnoreCase)) confirm = val;
                else if (string.Equals(name, "uuid", StringComparison.OrdinalIgnoreCase)) uuid = val;
            }
            if (!string.IsNullOrEmpty(confirm))
            {
                var sb = new StringBuilder();
                sb.Append("https://drive.usercontent.google.com/download?id=").Append(Uri.EscapeDataString(driveId));
                sb.Append("&export=download&confirm=").Append(Uri.EscapeDataString(confirm));
                if (!string.IsNullOrEmpty(uuid))
                {
                    sb.Append("&uuid=").Append(Uri.EscapeDataString(uuid));
                }
                return sb.ToString();
            }
            return null;
        }

        private static bool TryDownloadAndCache(string safeId, string rawUrl, string expectedCategory, out byte[] fileBytes, out string mimeType)
        {
            fileBytes = null;
            mimeType = "application/octet-stream";

            string driveId = ExtractDriveFileId(rawUrl);
            var candidates = new List<string>();
            if (!string.IsNullOrEmpty(driveId))
            {
                candidates.Add("https://drive.usercontent.google.com/download?id=" + driveId + "&export=download&confirm=t");
                candidates.Add("https://drive.google.com/uc?export=download&id=" + driveId + "&confirm=t");
            }
            else if (IsAllowedSourceUrl(rawUrl))
            {
                candidates.Add(rawUrl);
            }

            foreach (string startUrl in candidates)
            {
                string currentUrl = startUrl;
                for (int redirect = 0; redirect < MAX_REDIRECTS; redirect++)
                {
                    if (!IsAllowedSourceUrl(currentUrl)) break;
                    try
                    {
                        var req = (HttpWebRequest)WebRequest.Create(currentUrl);
                        req.Method = "GET";
                        req.AllowAutoRedirect = false;
                        req.Timeout = 25000;
                        req.ReadWriteTimeout = 30000;
                        req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36";

                        using (var res = (HttpWebResponse)req.GetResponse())
                        {
                            int code = (int)res.StatusCode;
                            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308)
                            {
                                string loc = res.Headers["Location"];
                                if (string.IsNullOrEmpty(loc)) break;
                                Uri baseUri = new Uri(currentUrl);
                                Uri nextUri = new Uri(baseUri, loc);
                                if (!IsAllowedSourceUrl(nextUri.ToString())) break;
                                currentUrl = nextUri.ToString();
                                continue;
                            }

                            if (code < 200 || code >= 300) break;

                            string rawCt = (res.ContentType ?? "application/octet-stream").Split(';')[0].Trim();
                            using (Stream respStream = res.GetResponseStream())
                            using (var ms = new MemoryStream())
                            {
                                if (respStream == null) break;
                                respStream.CopyTo(ms);
                                byte[] bytes = ms.ToArray();
                                if (bytes.Length == 0) break;
                                if (res.ContentLength > 0 && bytes.Length < res.ContentLength)
                                {
                                    // Upstream stream ended before full Content-Length; never cache truncated PDFs
                                    break;
                                }

                                bool looksHtml = LooksLikeHtml(bytes, rawCt);
                                if (looksHtml && !string.IsNullOrEmpty(driveId))
                                {
                                    string fullHtml = Encoding.UTF8.GetString(bytes);
                                    string confirmUrl = ExtractDriveConfirmUrl(fullHtml, driveId);
                                    if (!string.IsNullOrEmpty(confirmUrl) &&
                                        confirmUrl != currentUrl &&
                                        IsAllowedSourceUrl(confirmUrl))
                                    {
                                        currentUrl = confirmUrl;
                                        continue;
                                    }

                                    string lowerHtml = fullHtml.ToLowerInvariant();
                                    bool isDriveError = lowerHtml.Contains("virus scan warning")
                                        || lowerHtml.Contains("servicelogin")
                                        || lowerHtml.Contains("sign in - google accounts")
                                        || lowerHtml.Contains("accounts.google.com")
                                        || lowerHtml.Contains("quota exceeded")
                                        || lowerHtml.Contains("you need access")
                                        || lowerHtml.Contains("request access")
                                        || lowerHtml.Contains("file you have requested does not exist");
                                    if (isDriveError || expectedCategory != "html") break;
                                }

                                if (looksHtml && !string.IsNullOrEmpty(expectedCategory) && expectedCategory != "html")
                                {
                                    break;
                                }
                                if (expectedCategory == "pdf" && !LooksLikePdf(bytes))
                                {
                                    break;
                                }

                                string ct = SniffMimeFromBytes(bytes, rawCt, expectedCategory);

                                string binPath = Path.Combine(_cacheDir, safeId + ".bin");
                                string metaPath = Path.Combine(_cacheDir, safeId + ".meta");
                                string tmpPath = Path.Combine(_cacheDir, safeId + "." + Guid.NewGuid().ToString("N") + ".tmp");

                                try
                                {
                                    File.WriteAllBytes(tmpPath, bytes);
                                    lock (CacheLock)
                                    {
                                        if (File.Exists(binPath)) File.Delete(binPath);
                                        File.Move(tmpPath, binPath);
                                        File.WriteAllText(metaPath, ct, Encoding.UTF8);
                                    }
                                }
                                finally
                                {
                                    try
                                    {
                                        if (File.Exists(tmpPath)) File.Delete(tmpPath);
                                    }
                                    catch { }
                                }

                                fileBytes = bytes;
                                mimeType = ct;
                                return true;
                            }
                        }
                    }
                    catch
                    {
                        break;
                    }
                }
            }

            return false;
        }

        private static Dictionary<string, string> ParseQueryString(string query)
        {
            var dict = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (string.IsNullOrEmpty(query)) return dict;
            string q = query.StartsWith("?") ? query.Substring(1) : query;
            foreach (string pair in q.Split('&'))
            {
                if (string.IsNullOrEmpty(pair)) continue;
                int eq = pair.IndexOf('=');
                if (eq < 0) continue;
                string k = SafeUnescapeQueryComponent(pair.Substring(0, eq).Replace('+', ' '));
                string v = SafeUnescapeQueryComponent(pair.Substring(eq + 1).Replace('+', ' '));
                dict[k] = v;
            }
            return dict;
        }

        private static string SafeUnescapeQueryComponent(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return "";
            try
            {
                return Uri.UnescapeDataString(raw);
            }
            catch (UriFormatException)
            {
                return "";
            }
        }

        private static void WriteOptionsResponse(NetworkStream stream, string origin)
        {
            string head = string.Format(
                CultureInfo.InvariantCulture,
                "HTTP/1.1 204 No Content\r\n" +
                "Access-Control-Allow-Origin: {0}\r\n" +
                "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
                "Access-Control-Allow-Headers: X-NoteBase-Token, Content-Type\r\n" +
                "Access-Control-Allow-Private-Network: true\r\n" +
                "Access-Control-Max-Age: 600\r\n" +
                "Connection: close\r\n\r\n",
                origin
            );
            byte[] hb = Encoding.ASCII.GetBytes(head);
            stream.Write(hb, 0, hb.Length);
        }

        private static void WriteJsonResponse(NetworkStream stream, int statusCode, string origin, string json)
        {
            byte[] body = Encoding.UTF8.GetBytes(json ?? "{}");
            WriteBinaryResponse(stream, statusCode, origin, "application/json; charset=utf-8", body);
        }

        private static void WriteBinaryResponse(NetworkStream stream, int statusCode, string origin, string contentType, byte[] body)
        {
            string reason = statusCode == 200 ? "OK" : statusCode == 401 ? "Unauthorized" : statusCode == 403 ? "Forbidden" : statusCode == 404 ? "Not Found" : "Error";
            string dispositionLine = "";
            if (statusCode == 200 && !string.IsNullOrEmpty(contentType) && !contentType.StartsWith("application/json", StringComparison.OrdinalIgnoreCase))
            {
                string ext = contentType == "application/pdf" ? ".pdf"
                    : contentType == "image/png" ? ".png"
                    : contentType == "image/jpeg" ? ".jpg"
                    : contentType == "image/webp" ? ".webp"
                    : contentType == "image/gif" ? ".gif"
                    : "";
                dispositionLine = string.Format(CultureInfo.InvariantCulture, "Content-Disposition: inline; filename=\"document{0}\"\r\n", ext);
            }
            string head = string.Format(
                CultureInfo.InvariantCulture,
                "HTTP/1.1 {0} {1}\r\n" +
                "Content-Type: {2}\r\n" +
                "Content-Length: {3}\r\n" +
                "{4}" +
                "X-Content-Type-Options: nosniff\r\n" +
                "Access-Control-Allow-Origin: {5}\r\n" +
                "Access-Control-Allow-Private-Network: true\r\n" +
                "Cache-Control: no-store\r\n" +
                "Connection: close\r\n\r\n",
                statusCode,
                reason,
                contentType,
                body.Length,
                dispositionLine,
                origin
            );
            byte[] hb = Encoding.ASCII.GetBytes(head);
            stream.Write(hb, 0, hb.Length);
            if (body.Length > 0) stream.Write(body, 0, body.Length);
        }
    }

    internal static class Program
    {
        [STAThread]
        private static int Main()
        {
            bool createdNew;
            using (var singleInstanceMutex = new Mutex(true, "Local\\NoteBaseDesktop_" + PortalConfig.PortalKey, out createdNew))
            {
                try
                {
                    string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                    string appBaseDir = Path.Combine(localAppData, "NoteBase", PortalConfig.PortalKey);
                    string profileDir = Path.Combine(appBaseDir, "WebProfile");
                    string cacheDir = Path.Combine(appBaseDir, "FileCache");
                    string bridgeMetaPath = Path.Combine(appBaseDir, "cache-bridge.json");

                    Directory.CreateDirectory(profileDir);
                    Directory.CreateDirectory(cacheDir);

                    int cachePort = 0;
                    string sessionToken = "";

                    if (createdNew)
                    {
                        cachePort = DesktopCacheServer.Start(cacheDir, out sessionToken);
                        try
                        {
                            string metaJson = new JavaScriptSerializer().Serialize(new { port = cachePort, token = sessionToken });
                            File.WriteAllText(bridgeMetaPath, metaJson, Encoding.UTF8);
                        }
                        catch { }
                    }
                    else
                    {
                        try
                        {
                            if (File.Exists(bridgeMetaPath))
                            {
                                var parsed = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(bridgeMetaPath, Encoding.UTF8));
                                if (parsed != null && parsed.ContainsKey("port") && parsed.ContainsKey("token"))
                                {
                                    cachePort = Convert.ToInt32(parsed["port"]);
                                    sessionToken = Convert.ToString(parsed["token"]);
                                }
                            }
                        }
                        catch { }
                    }

                    string launchUrl = PortalConfig.PortalUrl;
                    if (cachePort > 0 && !string.IsNullOrEmpty(sessionToken))
                    {
                        launchUrl = PortalConfig.PortalUrl + "#nbDesktopPort=" + cachePort + "&nbDesktopToken=" + Uri.EscapeDataString(sessionToken);
                    }

                    bool isEdge;
                    string browserPath = FindChromiumBrowser(out isEdge);
                    DesktopCacheServer.ConfigureDesktopBrowser(browserPath, isEdge, profileDir);
                    Process browserProc = null;
                    if (!string.IsNullOrEmpty(browserPath))
                    {
                        string extraEdgeFlags = isEdge ? " --disable-features=msEdgeSidebarV2" : "";
                        string args = string.Format(
                            "--app=\"{0}\" --user-data-dir=\"{1}\" --class=\"{2}\" --window-size=1280,840 --no-first-run --no-default-browser-check{3}",
                            launchUrl,
                            profileDir,
                            PortalConfig.WindowClass,
                            extraEdgeFlags
                        );

                        var psi = new ProcessStartInfo
                        {
                            FileName = browserPath,
                            Arguments = args,
                            UseShellExecute = false,
                            WorkingDirectory = Path.GetDirectoryName(browserPath) ?? Environment.CurrentDirectory
                        };
                        browserProc = Process.Start(psi);
                    }
                    else
                    {
                        Process.Start(new ProcessStartInfo(launchUrl) { UseShellExecute = true });
                    }

                    // Keep the native disk cache server alive while the desktop app window is open
                    if (createdNew && cachePort > 0)
                    {
                        bool usedChromiumApp = !string.IsNullOrEmpty(browserPath);
                        string profileLock = Path.Combine(profileDir, "lockfile");
                        Thread.Sleep(4000);
                        while (true)
                        {
                            if (usedChromiumApp)
                            {
                                bool procAlive = browserProc != null && !browserProc.HasExited;
                                bool lockExists = File.Exists(profileLock);
                                if (!procAlive && !lockExists)
                                {
                                    break;
                                }
                            }
                            else
                            {
                                // Non-Chromium default browser fallback: stay alive until 20 minutes of inactivity
                                DateTime lastAct = new DateTime(DesktopCacheServer.LastActivityUtcTicks, DateTimeKind.Utc);
                                if ((DateTime.UtcNow - lastAct).TotalMinutes >= 20.0)
                                {
                                    break;
                                }
                            }
                            Thread.Sleep(2500);
                        }
                        DesktopCacheServer.Stop();
                        try
                        {
                            if (File.Exists(bridgeMetaPath)) File.Delete(bridgeMetaPath);
                        }
                        catch { }
                    }

                    return 0;
                }
                catch (Exception ex)
                {
                    MessageBox.Show(
                        "Unable to launch " + PortalConfig.AppTitle + ".\n\n" + ex.Message,
                        PortalConfig.AppTitle,
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }
            }
        }

        private static string FindChromiumBrowser(out bool isEdge)
        {
            isEdge = false;
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string[] edgeCandidates =
            {
                Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(local, "Microsoft", "Edge", "Application", "msedge.exe"),
            };
            foreach (string path in edgeCandidates)
            {
                if (!string.IsNullOrEmpty(path) && File.Exists(path))
                {
                    isEdge = true;
                    return path;
                }
            }

            string[] chromiumCandidates =
            {
                Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(local, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                Path.Combine(pf86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                Path.Combine(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
            };
            foreach (string path in chromiumCandidates)
            {
                if (!string.IsNullOrEmpty(path) && File.Exists(path))
                {
                    return path;
                }
            }

            return null;
        }
    }
}

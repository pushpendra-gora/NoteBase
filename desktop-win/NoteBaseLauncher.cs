using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Management;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

#if PORTAL_COORDINATOR
[assembly: AssemblyTitle("NoteBase Coordinator")]
[assembly: AssemblyDescription("NoteBase Coordinator Desktop Portal")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
#elif PORTAL_ADMIN
[assembly: AssemblyTitle("NoteBase Admin")]
[assembly: AssemblyDescription("NoteBase Administrator Desktop Portal")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
#else
[assembly: AssemblyTitle("NoteBase")]
[assembly: AssemblyDescription("NoteBase Student Study Notes & PDF Reader")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]
#endif
[assembly: AssemblyCompany("NoteBase")]
[assembly: AssemblyProduct("NoteBase Desktop")]
[assembly: AssemblyCopyright("Copyright (c) NoteBase")]
[assembly: ComVisible(false)]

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
        private const long MAX_DOWNLOAD_BYTES = 500L * 1024 * 1024;
        private const long MAX_DISK_CACHE_BYTES = 6L * 1024 * 1024 * 1024;
        private const int MAX_CONCURRENT_CLIENTS = 48;
        private static readonly object CacheLock = new object();
        private static readonly object ExchangeCodeLock = new object();
        private static readonly Dictionary<string, long> PendingExchangeCodes = new Dictionary<string, long>(StringComparer.Ordinal);
        private static readonly object[] DocLockStripes = CreateDocLockStripes();

        private static object[] CreateDocLockStripes()
        {
            var stripes = new object[64];
            for (int i = 0; i < stripes.Length; i++) stripes[i] = new object();
            return stripes;
        }
        private static readonly SemaphoreSlim ClientConcurrency = new SemaphoreSlim(MAX_CONCURRENT_CLIENTS, MAX_CONCURRENT_CLIENTS);

        private static string _cacheDir;
        private static string _sessionToken;
        private static string _browserPath;
        private static bool _browserIsEdge;
        private static string _profileDir;
        private static int _mainBrowserPid;
        private static int _lastGeminiPid;
        private static TcpListener _listener;

        public static void SetMainBrowserPid(int pid)
        {
            _mainBrowserPid = pid;
        }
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
            int idx = (StringComparer.OrdinalIgnoreCase.GetHashCode(safeId ?? "") & 0x7FFFFFFF) % DocLockStripes.Length;
            return DocLockStripes[idx];
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MONITORINFO
        {
            public int cbSize;
            public RECT rcMonitor;
            public RECT rcWork;
            public uint dwFlags;
        }

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);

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

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        public static void ConfigureDesktopBrowser(string browserPath, bool isEdge, string profileDir)
        {
            _browserPath = browserPath;
            _browserIsEdge = isEdge;
            _profileDir = profileDir;
        }

        private static readonly Regex DriveDRegex = new Regex(@"/file/d/([a-zA-Z0-9_-]+)", RegexOptions.Compiled);
        private static readonly Regex WorkspaceSheetRegex = new Regex(@"/spreadsheets/d/([a-zA-Z0-9_-]+)", RegexOptions.Compiled);
        private static readonly Regex WorkspaceSlideRegex = new Regex(@"/presentation/d/([a-zA-Z0-9_-]+)", RegexOptions.Compiled);
        private static readonly Regex WorkspaceDocRegex = new Regex(@"/document/d/([a-zA-Z0-9_-]+)", RegexOptions.Compiled);
        private static readonly Regex DriveIdRegex = new Regex(@"[?&]id=([a-zA-Z0-9_-]+)", RegexOptions.Compiled);
        private static readonly Regex GdriveSchemeRegex = new Regex(@"^gdrive://([a-zA-Z0-9_-]+)", RegexOptions.Compiled);
        private static readonly Regex InputTagRegex = new Regex(@"<input\b([^>]*)>", RegexOptions.IgnoreCase | RegexOptions.Compiled);
        private static readonly Regex NameAttrRegex = new Regex(@"\bname\s*=\s*(?:[""']([^""']+)[""']|([^\s>]+))", RegexOptions.IgnoreCase | RegexOptions.Compiled);
        private static readonly Regex ValueAttrRegex = new Regex(@"\bvalue\s*=\s*(?:[""']([^""']+)[""']|([^\s>]+))", RegexOptions.IgnoreCase | RegexOptions.Compiled);

        private static int _listenPort = 0;

        public static string IssueExchangeCode()
        {
            byte[] rnd = new byte[24];
            using (var rng = RandomNumberGenerator.Create())
            {
                rng.GetBytes(rnd);
            }
            string code = BitConverter.ToString(rnd).Replace("-", "").ToLowerInvariant();
            long nowTicks = DateTime.UtcNow.Ticks;
            long expiresTicks = nowTicks + TimeSpan.FromSeconds(30).Ticks;

            lock (ExchangeCodeLock)
            {
                var expiredKeys = new List<string>();
                foreach (var kv in PendingExchangeCodes)
                {
                    if (kv.Value <= nowTicks) expiredKeys.Add(kv.Key);
                }
                foreach (string k in expiredKeys) PendingExchangeCodes.Remove(k);
                while (PendingExchangeCodes.Count >= 16)
                {
                    string firstKey = null;
                    foreach (string k in PendingExchangeCodes.Keys) { firstKey = k; break; }
                    if (firstKey == null) break;
                    PendingExchangeCodes.Remove(firstKey);
                }
                PendingExchangeCodes[code] = expiresTicks;
            }
            return code;
        }

        private static bool TryConsumeExchangeCode(string providedCode)
        {
            if (string.IsNullOrEmpty(providedCode) || providedCode.Length != 48) return false;
            long nowTicks = DateTime.UtcNow.Ticks;
            lock (ExchangeCodeLock)
            {
                var expiredKeys = new List<string>();
                string matchedKey = null;
                foreach (var kv in PendingExchangeCodes)
                {
                    if (kv.Value <= nowTicks)
                    {
                        expiredKeys.Add(kv.Key);
                    }
                    else if (FixedTimeEquals(kv.Key, providedCode))
                    {
                        matchedKey = kv.Key;
                    }
                }
                foreach (string k in expiredKeys) PendingExchangeCodes.Remove(k);
                if (matchedKey != null)
                {
                    PendingExchangeCodes.Remove(matchedKey);
                    return true;
                }
            }
            return false;
        }

        public static string RequestExchangeCode(int port, string sessionToken)
        {
            if (port <= 0 || string.IsNullOrEmpty(sessionToken)) return "";
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(string.Format(CultureInfo.InvariantCulture, "http://127.0.0.1:{0}/bridge/mint-code", port));
                req.Method = "POST";
                req.Timeout = 2000;
                req.ContentLength = 0;
                req.Headers["X-NoteBase-Token"] = sessionToken;
                using (var res = (HttpWebResponse)req.GetResponse())
                using (var stream = res.GetResponseStream())
                using (var reader = new StreamReader(stream, Encoding.UTF8))
                {
                    string raw = reader.ReadToEnd();
                    var parsed = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(raw);
                    if (parsed != null && parsed.ContainsKey("code"))
                    {
                        return Convert.ToString(parsed["code"]) ?? "";
                    }
                }
            }
            catch { }
            return "";
        }

        public static int Start(string cacheDir, out string sessionToken)
        {
            try
            {
                // TLS 1.2 + TLS 1.3 (12288 on .NET 4.8+) without legacy TLS 1.0/1.1
                ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)12288;
            }
            catch
            {
                ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            }

            _cacheDir = cacheDir;
            Directory.CreateDirectory(_cacheDir);
            CleanupStaleTempFiles();

            byte[] rnd = new byte[24];
            using (var rng = RandomNumberGenerator.Create())
            {
                rng.GetBytes(rnd);
            }
            _sessionToken = BitConverter.ToString(rnd).Replace("-", "").ToLowerInvariant();
            sessionToken = _sessionToken;

            _listener = new TcpListener(IPAddress.Loopback, 0);
            _listener.ExclusiveAddressUse = true;
            _listener.Start();
            _running = true;

            int port = ((IPEndPoint)_listener.LocalEndpoint).Port;
            _listenPort = port;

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
                    if (!ClientConcurrency.Wait(250))
                    {
                        try { client.Close(); } catch { }
                        continue;
                    }
                    ThreadPool.QueueUserWorkItem(_ =>
                    {
                        try
                        {
                            HandleClient(client);
                        }
                        finally
                        {
                            try { ClientConcurrency.Release(); } catch { }
                        }
                    });
                }
                catch
                {
                    if (!_running) break;
                    Thread.Sleep(50);
                }
            }
        }

        private static bool HasControlChars(string s)
        {
            if (string.IsNullOrEmpty(s)) return false;
            for (int i = 0; i < s.Length; i++)
            {
                if (s[i] < 0x20 || s[i] == 0x7f) return true;
            }
            return false;
        }

        private static bool TryReadHttpRequestHeaders(
            NetworkStream stream,
            out string method,
            out string rawTarget,
            out Dictionary<string, string> headers,
            out int contentLength,
            out byte[] initialBodyBytes,
            out int errorStatus)
        {
            method = "";
            rawTarget = "";
            headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            contentLength = 0;
            initialBodyBytes = new byte[0];
            errorStatus = 400;

            var headerBuf = new MemoryStream();
            byte[] chunk = new byte[4096];
            int headerEndIndex = -1;
            var headerWatch = Stopwatch.StartNew();

            while (headerBuf.Length < MAX_HEADER_BYTES && headerWatch.ElapsedMilliseconds < 15000)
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
            if (string.IsNullOrEmpty(rawTarget) || !rawTarget.StartsWith("/") || HasControlChars(rawTarget)) return false;

            bool seenContentLength = false;
            for (int i = 1; i < lines.Length; i++)
            {
                string line = lines[i];
                if (string.IsNullOrEmpty(line)) continue;
                int colon = line.IndexOf(':');
                if (colon <= 0) return false;
                string k = line.Substring(0, colon).Trim();
                string v = line.Substring(colon + 1).Trim();
                if (string.IsNullOrEmpty(k) || HasControlChars(k) || HasControlChars(v)) return false;
                if (string.Equals(k, "Content-Length", StringComparison.OrdinalIgnoreCase))
                {
                    if (seenContentLength) return false;
                    seenContentLength = true;
                }
                headers[k] = v;
            }

            if (headers.ContainsKey("Transfer-Encoding") &&
                headers["Transfer-Encoding"].IndexOf("chunked", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                errorStatus = 501;
                return false;
            }

            if (headers.ContainsKey("Content-Length"))
            {
                long parsedLen;
                if (!long.TryParse(headers["Content-Length"], NumberStyles.Integer, CultureInfo.InvariantCulture, out parsedLen) || parsedLen < 0)
                {
                    errorStatus = 400;
                    return false;
                }
                if (parsedLen > MAX_ANNOTATION_BODY_BYTES)
                {
                    errorStatus = 413;
                    return false;
                }
                contentLength = (int)parsedLen;
            }

            int bodyStart = headerEndIndex + 4;
            int leftover = Math.Max(0, fullBuf.Length - bodyStart);
            if (leftover > 0)
            {
                initialBodyBytes = new byte[leftover];
                Buffer.BlockCopy(fullBuf, bodyStart, initialBodyBytes, 0, leftover);
            }

            return true;
        }

        private static bool TryReadRequestBody(
            NetworkStream stream,
            int contentLength,
            int maxAllowedBytes,
            byte[] initialBodyBytes,
            out byte[] bodyBytes,
            out int errorStatus)
        {
            bodyBytes = new byte[0];
            errorStatus = 400;
            if (contentLength <= 0) return true;
            if (contentLength > maxAllowedBytes)
            {
                errorStatus = 413;
                return false;
            }

            bodyBytes = new byte[contentLength];
            int copied = initialBodyBytes != null ? Math.Min(initialBodyBytes.Length, contentLength) : 0;
            if (copied > 0)
            {
                Buffer.BlockCopy(initialBodyBytes, 0, bodyBytes, 0, copied);
            }
            int offset = copied;
            var bodyWatch = Stopwatch.StartNew();
            while (offset < contentLength && bodyWatch.ElapsedMilliseconds < 45000)
            {
                int r = stream.Read(bodyBytes, offset, contentLength - offset);
                if (r <= 0) break;
                offset += r;
            }
            return offset == contentLength;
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
                    int contentLength;
                    byte[] initialBodyBytes;
                    int reqErrorStatus;
                    if (!TryReadHttpRequestHeaders(stream, out method, out rawTarget, out headers, out contentLength, out initialBodyBytes, out reqErrorStatus))
                    {
                        try { WriteJsonResponse(stream, reqErrorStatus, "", "{\"error\":\"Invalid request\"}"); } catch { }
                        return;
                    }
                    TouchActivity();

                    string hostHeader = headers.ContainsKey("Host") ? headers["Host"].Trim() : "";
                    if (!IsAllowedHostHeader(hostHeader))
                    {
                        WriteJsonResponse(stream, 403, "", "{\"error\":\"Forbidden host\"}");
                        return;
                    }

                    string origin = headers.ContainsKey("Origin") ? headers["Origin"].Trim() : "";
                    bool originAllowed = string.IsNullOrEmpty(origin) || IsAllowedOrigin(origin);
                    string responseOrigin = !string.IsNullOrEmpty(origin) && originAllowed
                        ? origin
                        : (string.IsNullOrEmpty(origin) ? "https://notebase-sigma.vercel.app" : "");

                    if (!originAllowed)
                    {
                        WriteJsonResponse(stream, 403, "", "{\"error\":\"Forbidden origin\"}");
                        return;
                    }

                    if (method == "OPTIONS")
                    {
                        WriteOptionsResponse(stream, responseOrigin);
                        return;
                    }

                    string allowedOrigin = responseOrigin;

                    Uri targetUri;
                    if (!Uri.TryCreate("http://127.0.0.1" + rawTarget, UriKind.Absolute, out targetUri))
                    {
                        WriteJsonResponse(stream, 400, allowedOrigin, "{\"error\":\"Bad request\"}");
                        return;
                    }

                    string path = targetUri.AbsolutePath;
                    var query = ParseQueryString(targetUri.Query);

                    if (method == "POST" && path == "/bridge/exchange")
                    {
                        if (string.IsNullOrEmpty(origin) || !IsAllowedOrigin(origin))
                        {
                            WriteJsonResponse(stream, 403, "", "{\"error\":\"Forbidden origin\"}");
                            return;
                        }
                        byte[] exchangeBody;
                        int exBodyErr;
                        if (!TryReadRequestBody(stream, contentLength, 4096, initialBodyBytes, out exchangeBody, out exBodyErr))
                        {
                            WriteJsonResponse(stream, exBodyErr, allowedOrigin, "{\"error\":\"Invalid request body\"}");
                            return;
                        }
                        string code = "";
                        try
                        {
                            string rawJson = Encoding.UTF8.GetString(exchangeBody ?? new byte[0]).Trim();
                            if (!string.IsNullOrEmpty(rawJson))
                            {
                                var parsed = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(rawJson);
                                if (parsed != null && parsed.ContainsKey("code"))
                                {
                                    code = Convert.ToString(parsed["code"]) ?? "";
                                }
                            }
                        }
                        catch { }
                        if (string.IsNullOrEmpty(code) && query.ContainsKey("code"))
                        {
                            code = (query["code"] ?? "").Trim();
                        }

                        if (!TryConsumeExchangeCode(code))
                        {
                            WriteJsonResponse(stream, 401, allowedOrigin, "{\"error\":\"Invalid or expired code\"}");
                            return;
                        }

                        var json = new JavaScriptSerializer().Serialize(new
                        {
                            ok = true,
                            app = "NoteBaseDesktop",
                            portal = PortalConfig.PortalKey.ToLowerInvariant(),
                            token = _sessionToken
                        });
                        WriteJsonResponse(stream, 200, allowedOrigin, json);
                        return;
                    }

                    string reqToken = headers.ContainsKey("X-NoteBase-Token") ? headers["X-NoteBase-Token"] : "";

                    if (!FixedTimeEquals(reqToken, _sessionToken))
                    {
                        WriteJsonResponse(stream, 401, allowedOrigin, "{\"error\":\"Unauthorized\"}");
                        return;
                    }

                    if (method != "POST" && contentLength > 0)
                    {
                        WriteJsonResponse(stream, 400, allowedOrigin, "{\"error\":\"Unexpected request body\"}");
                        return;
                    }

                    if (method == "POST" && path == "/bridge/mint-code")
                    {
                        string minted = IssueExchangeCode();
                        var json = new JavaScriptSerializer().Serialize(new { ok = true, code = minted });
                        WriteJsonResponse(stream, 200, allowedOrigin, json);
                        return;
                    }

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
                        if (string.IsNullOrEmpty(docId))
                        {
                            WriteJsonResponse(stream, 400, allowedOrigin, "{\"error\":\"Missing docId\"}");
                            return;
                        }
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
                        if (string.IsNullOrEmpty(docId))
                        {
                            WriteJsonResponse(stream, 400, allowedOrigin, "{\"error\":\"Missing docId\"}");
                            return;
                        }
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
                        byte[] annBodyBytes;
                        int annBodyErr;
                        if (!TryReadRequestBody(stream, contentLength, MAX_ANNOTATION_BODY_BYTES, initialBodyBytes, out annBodyBytes, out annBodyErr))
                        {
                            WriteJsonResponse(stream, annBodyErr, allowedOrigin, "{\"error\":\"Invalid annotation body\"}");
                            return;
                        }
                        string rawJson = Encoding.UTF8.GetString(annBodyBytes ?? new byte[0]).Trim();
                        if (string.IsNullOrEmpty(rawJson) || !rawJson.StartsWith("{") || !rawJson.EndsWith("}"))
                        {
                            WriteJsonResponse(stream, 400, allowedOrigin, "{\"error\":\"Invalid annotation payload\"}");
                            return;
                        }

                        bool shouldClear = false;
                        try
                        {
                            var serializer = new JavaScriptSerializer { MaxJsonLength = MAX_ANNOTATION_BODY_BYTES };
                            var parsedPayload = serializer.Deserialize<Dictionary<string, object>>(rawJson);
                            if (parsedPayload == null)
                            {
                                WriteJsonResponse(stream, 400, allowedOrigin, "{\"error\":\"Invalid JSON payload\"}");
                                return;
                            }
                            if (parsedPayload.ContainsKey("clear") && parsedPayload["clear"] is bool && (bool)parsedPayload["clear"])
                            {
                                shouldClear = true;
                            }
                        }
                        catch
                        {
                            WriteJsonResponse(stream, 400, allowedOrigin, "{\"error\":\"Invalid JSON payload\"}");
                            return;
                        }

                        string annPath = Path.Combine(_cacheDir, safeId + ".ann.json");
                        string tmpAnnPath = annPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
                        lock (CacheLock)
                        {
                            try
                            {
                                if (shouldClear)
                                {
                                    long nowMs = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
                                    string clearedJson = string.Format(CultureInfo.InvariantCulture, "{{\"ok\":true,\"strokes\":[],\"updatedAt\":{0}}}", nowMs);
                                    File.WriteAllText(tmpAnnPath, clearedJson, Encoding.UTF8);
                                    AtomicReplaceFile(tmpAnnPath, annPath);
                                }
                                else
                                {
                                    File.WriteAllText(tmpAnnPath, rawJson, Encoding.UTF8);
                                    AtomicReplaceFile(tmpAnnPath, annPath);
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

                        FileStream readyStream = null;
                        string cachedMime = "application/octet-stream";

                        if (TryOpenCachedFile(binPath, metaPath, expectedCategory, true, out readyStream, out cachedMime))
                        {
                            using (readyStream)
                            {
                                WriteFileStreamResponse(stream, 200, allowedOrigin, cachedMime, readyStream);
                            }
                            return;
                        }

                        if (cacheOnly || string.IsNullOrEmpty(sourceUrl))
                        {
                            WriteJsonResponse(stream, 404, allowedOrigin, "{\"error\":\"Not in disk cache\"}");
                            return;
                        }

                        object docLock = GetDocDownloadLock(safeId);
                        lock (docLock)
                        {
                            // Re-check disk cache once inside per-docId lock so concurrent fetches reuse the 1st download
                            if (!TryOpenCachedFile(binPath, metaPath, expectedCategory, false, out readyStream, out cachedMime))
                            {
                                string downloadedBinPath;
                                if (!TryDownloadAndCache(safeId, sourceUrl, expectedCategory, out downloadedBinPath, out cachedMime))
                                {
                                    WriteJsonResponse(stream, 502, allowedOrigin, "{\"error\":\"Direct Drive download failed\"}");
                                    return;
                                }
                                if (!TryOpenCachedFile(downloadedBinPath, metaPath, expectedCategory, false, out readyStream, out cachedMime))
                                {
                                    WriteJsonResponse(stream, 502, allowedOrigin, "{\"error\":\"Cached file unavailable\"}");
                                    return;
                                }
                            }
                        }

                        using (readyStream)
                        {
                            WriteFileStreamResponse(stream, 200, allowedOrigin, cachedMime, readyStream);
                        }
                        return;
                    }

                    WriteJsonResponse(stream, 404, allowedOrigin, "{\"error\":\"Not found\"}");
                }
            }
            catch { }
        }

        private static bool IsAllowedHostHeader(string hostHeader)
        {
            if (string.IsNullOrEmpty(hostHeader) || HasControlChars(hostHeader) || _listenPort <= 0) return false;
            string portStr = _listenPort.ToString(CultureInfo.InvariantCulture);
            return string.Equals(hostHeader, "127.0.0.1:" + portStr, StringComparison.OrdinalIgnoreCase)
                || string.Equals(hostHeader, "localhost:" + portStr, StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsAllowedOrigin(string origin)
        {
            if (string.IsNullOrEmpty(origin) || HasControlChars(origin)) return false;
            Uri uri;
            if (!Uri.TryCreate(origin.Trim(), UriKind.Absolute, out uri)) return false;
            if (!string.IsNullOrEmpty(uri.UserInfo)) return false;
            string host = uri.Host.ToLowerInvariant();
            if (uri.Scheme == Uri.UriSchemeHttps && host == "notebase-sigma.vercel.app" && uri.IsDefaultPort && uri.PathAndQuery == "/")
            {
                return true;
            }
            return false;
        }

        private static bool FixedTimeEquals(string a, string b)
        {
            if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b) || a.Length != b.Length) return false;
            int diff = 0;
            for (int i = 0; i < a.Length; i++) diff |= a[i] ^ b[i];
            return diff == 0;
        }

        private static readonly HashSet<string> ReservedDosNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "CON", "PRN", "AUX", "NUL",
            "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
            "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
        };

        private static string SanitizeDocId(string docId)
        {
            if (string.IsNullOrEmpty(docId)) return "unknown_doc";
            string clean = Regex.Replace(docId.Trim(), @"[^a-zA-Z0-9._-]", "_");
            clean = clean.Trim('.');
            if (string.IsNullOrEmpty(clean)) return "unknown_doc";
            if (clean.Length > 120) clean = clean.Substring(0, 120);
            int dotIdx = clean.IndexOf('.');
            string baseName = dotIdx >= 0 ? clean.Substring(0, dotIdx) : clean;
            if (ReservedDosNames.Contains(baseName))
            {
                clean = "nb_" + clean;
            }
            return clean;
        }

        private static void AtomicReplaceFile(string tmpPath, string targetPath)
        {
            for (int attempt = 0; attempt < 5; attempt++)
            {
                try
                {
                    if (File.Exists(targetPath))
                    {
                        try
                        {
                            File.Replace(tmpPath, targetPath, null, true);
                            return;
                        }
                        catch (IOException)
                        {
                            if (attempt < 4) { Thread.Sleep(120); continue; }
                            throw;
                        }
                        catch (UnauthorizedAccessException)
                        {
                            if (attempt < 4) { Thread.Sleep(120); continue; }
                            throw;
                        }
                    }
                    File.Move(tmpPath, targetPath);
                    return;
                }
                catch (UnauthorizedAccessException)
                {
                    if (attempt < 4) { Thread.Sleep(120); continue; }
                    throw;
                }
                catch (IOException)
                {
                    if (attempt < 4) { Thread.Sleep(120); continue; }
                    throw;
                }
            }
        }

        private static void CleanupStaleTempFiles()
        {
            try
            {
                foreach (string f in Directory.GetFiles(_cacheDir, "*.tmp"))
                {
                    try { File.Delete(f); } catch { }
                }
            }
            catch { }
        }

        private static void TrimCacheIfNeeded()
        {
            lock (CacheLock)
            {
                try
                {
                    var files = new List<FileInfo>();
                    long total = 0;
                    foreach (string f in Directory.GetFiles(_cacheDir, "*.bin"))
                    {
                        var fi = new FileInfo(f);
                        total += fi.Length;
                        files.Add(fi);
                    }
                    if (total <= MAX_DISK_CACHE_BYTES) return;
                    files.Sort(delegate(FileInfo a, FileInfo b) { return a.LastWriteTimeUtc.CompareTo(b.LastWriteTimeUtc); });
                    foreach (var fi in files)
                    {
                        if (total <= MAX_DISK_CACHE_BYTES) break;
                        long len = fi.Length;
                        string id = Path.GetFileNameWithoutExtension(fi.Name);
                        try
                        {
                            fi.Delete();
                            string meta = Path.Combine(_cacheDir, id + ".meta");
                            if (File.Exists(meta)) File.Delete(meta);
                            total -= len;
                        }
                        catch { }
                    }
                }
                catch { }
            }
        }

        private static string ReadMimeMeta(string metaPath)
        {
            try
            {
                if (File.Exists(metaPath))
                {
                    string m = File.ReadAllText(metaPath, Encoding.UTF8).Trim();
                    m = Regex.Replace(m, @"[\r\n\x00-\x1f\x7f]", "");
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

        private static string TryResolveWorkspaceExportUrl(string rawUrl)
        {
            if (string.IsNullOrEmpty(rawUrl)) return null;
            Uri parsed;
            if (!Uri.TryCreate(rawUrl.Trim(), UriKind.Absolute, out parsed) || parsed.Scheme != Uri.UriSchemeHttps || !parsed.IsDefaultPort)
            {
                return null;
            }
            string host = parsed.Host.ToLowerInvariant();
            if (host != "docs.google.com") return null;
            string path = parsed.AbsolutePath ?? "";
            Match sm = WorkspaceSheetRegex.Match(path);
            if (sm.Success) return "https://docs.google.com/spreadsheets/d/" + sm.Groups[1].Value + "/export?format=xlsx";
            Match pm = WorkspaceSlideRegex.Match(path);
            if (pm.Success) return "https://docs.google.com/presentation/d/" + pm.Groups[1].Value + "/export?format=pptx";
            Match dm = WorkspaceDocRegex.Match(path);
            if (dm.Success) return "https://docs.google.com/document/d/" + dm.Groups[1].Value + "/export?format=pdf";
            return null;
        }

        private static string ExtractDriveFileId(string rawUrl)
        {
            if (string.IsNullOrEmpty(rawUrl)) return null;
            string t = rawUrl.Trim();
            if (!string.IsNullOrEmpty(TryResolveWorkspaceExportUrl(t))) return null;
            Match m = GdriveSchemeRegex.Match(t);
            if (m.Success) return m.Groups[1].Value;
            Uri parsed;
            if (Uri.TryCreate(t, UriKind.Absolute, out parsed) && parsed.Scheme == Uri.UriSchemeHttps && parsed.IsDefaultPort)
            {
                string host = parsed.Host.ToLowerInvariant();
                if (host == "drive.google.com" || host == "drive.usercontent.google.com" || host == "docs.google.com" || host == "lh3.googleusercontent.com")
                {
                    m = DriveDRegex.Match(parsed.AbsolutePath);
                    if (m.Success) return m.Groups[1].Value;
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
            if (parsed.Scheme != Uri.UriSchemeHttps || !parsed.IsDefaultPort || !string.IsNullOrEmpty(parsed.UserInfo)) return false;
            string h = parsed.Host.ToLowerInvariant();
            return h == "drive.google.com"
                || h == "drive.usercontent.google.com"
                || h == "docs.google.com"
                || h == "docs.googleusercontent.com"
                || Regex.IsMatch(h, @"^lh\d+\.googleusercontent\.com$")
                || Regex.IsMatch(h, @"^doc-[a-z0-9-]+\.googleusercontent\.com$")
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
            if (parsed.Scheme != Uri.UriSchemeHttps || !parsed.IsDefaultPort || !string.IsNullOrEmpty(parsed.UserInfo)) return false;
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

        private static RECT GetWorkAreaForWindow(IntPtr hwnd)
        {
            if (hwnd != IntPtr.Zero)
            {
                try
                {
                    IntPtr hMon = MonitorFromWindow(hwnd, 2);
                    if (hMon != IntPtr.Zero)
                    {
                        var mi = new MONITORINFO { cbSize = Marshal.SizeOf(typeof(MONITORINFO)) };
                        if (GetMonitorInfo(hMon, ref mi)
                            && mi.rcWork.Right - mi.rcWork.Left >= 400
                            && mi.rcWork.Bottom - mi.rcWork.Top >= 300)
                        {
                            return mi.rcWork;
                        }
                    }
                }
                catch { }
            }
            return GetPrimaryWorkArea();
        }

        private static HashSet<uint> FindProfileBrowserPids(string profileDir)
        {
            var pids = new HashSet<uint>();
            if (string.IsNullOrEmpty(profileDir)) return pids;
            string normalizedProfile = Path.GetFullPath(profileDir).TrimEnd(Path.DirectorySeparatorChar);
            try
            {
                using (var searcher = new ManagementObjectSearcher(
                    "SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name='msedge.exe' OR Name='chrome.exe' OR Name='brave.exe'"))
                using (ManagementObjectCollection results = searcher.Get())
                {
                    foreach (ManagementObject obj in results)
                    {
                        try
                        {
                            string cmd = obj["CommandLine"] as string;
                            if (!string.IsNullOrEmpty(cmd)
                                && cmd.IndexOf(normalizedProfile, StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                object pidObj = obj["ProcessId"];
                                if (pidObj != null)
                                {
                                    pids.Add(Convert.ToUInt32(pidObj));
                                }
                            }
                        }
                        catch { }
                        finally { try { obj.Dispose(); } catch { } }
                    }
                }
            }
            catch { }
            return pids;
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

        private static IntPtr FindVisibleWindowByTitleContains(
            IntPtr excludeHwnd,
            bool chromiumOnly,
            uint requiredPidA,
            uint requiredPidB,
            HashSet<uint> allowedPids,
            string[] excludeKeywords,
            params string[] keywords)
        {
            IntPtr found = IntPtr.Zero;
            try
            {
                EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
                {
                    if (hWnd == excludeHwnd || !IsWindowVisible(hWnd)) return true;
                    if (chromiumOnly && !IsChromiumTopLevelWindow(hWnd)) return true;
                    if (requiredPidA > 0 || requiredPidB > 0 || allowedPids != null)
                    {
                        uint wPid = 0;
                        GetWindowThreadProcessId(hWnd, out wPid);
                        bool matchesSingle = (requiredPidA > 0 && wPid == requiredPidA) || (requiredPidB > 0 && wPid == requiredPidB);
                        bool matchesSet = allowedPids != null && allowedPids.Contains(wPid);
                        if (wPid == 0 || (!matchesSingle && !matchesSet)) return true;
                    }
                    int len = GetWindowTextLength(hWnd);
                    if (len <= 0) return true;
                    var sb = new StringBuilder(len + 1);
                    GetWindowText(hWnd, sb, sb.Capacity);
                    string title = sb.ToString();
                    if (excludeKeywords != null)
                    {
                        foreach (string ex in excludeKeywords)
                        {
                            if (!string.IsNullOrEmpty(ex) && title.IndexOf(ex, StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                return true;
                            }
                        }
                    }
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

                uint preferredMainPid = _mainBrowserPid > 0 ? (uint)_mainBrowserPid : 0;
                string[] geminiTitles = { "Gemini", "Google Gemini", "Google AI Studio", "AI Studio", "Sign in - Google" };
                HashSet<uint> profilePids = FindProfileBrowserPids(_profileDir);
                IntPtr noteBaseHwnd = preferredMainPid > 0
                    ? FindVisibleWindowByTitleContains(IntPtr.Zero, true, preferredMainPid, 0, null, geminiTitles, PortalConfig.AppTitle, "NoteBase")
                    : IntPtr.Zero;
                if (noteBaseHwnd == IntPtr.Zero && profilePids.Count > 0)
                {
                    noteBaseHwnd = FindVisibleWindowByTitleContains(IntPtr.Zero, true, 0, 0, profilePids, geminiTitles, PortalConfig.AppTitle, "NoteBase");
                }
                RECT work = GetWorkAreaForWindow(noteBaseHwnd);
                int workW = work.Right - work.Left;
                int workH = work.Bottom - work.Top;
                int leftW = workW / 2;
                int rightX = work.Left + leftW;
                int rightW = workW - leftW;

                uint noteBasePid = 0;
                if (noteBaseHwnd != IntPtr.Zero)
                {
                    GetWindowThreadProcessId(noteBaseHwnd, out noteBasePid);
                    SnapWindowToRect(noteBaseHwnd, work.Left, work.Top, leftW, workH);
                }

                uint geminiPid = _lastGeminiPid > 0 ? (uint)_lastGeminiPid : 0;
                if (noteBasePid > 0 || geminiPid > 0 || profilePids.Count > 0)
                {
                    IntPtr existingGemini = FindVisibleWindowByTitleContains(noteBaseHwnd, true, noteBasePid, geminiPid, profilePids, null, geminiTitles);
                    if (existingGemini != IntPtr.Zero)
                    {
                        SnapWindowToRect(existingGemini, rightX, work.Top, rightW, workH);
                        return true;
                    }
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
                    uint spawnedPid = 0;
                    using (Process spawned = Process.Start(psi))
                    {
                        spawnedPid = (spawned != null && !spawned.HasExited) ? (uint)spawned.Id : 0;
                    }
                    if (spawnedPid > 0) _lastGeminiPid = (int)spawnedPid;

                    ThreadPool.QueueUserWorkItem(_ =>
                    {
                        for (int attempt = 0; attempt < 20; attempt++)
                        {
                            Thread.Sleep(220);
                            HashSet<uint> liveProfilePids = FindProfileBrowserPids(_profileDir);
                            IntPtr gHwnd = FindVisibleWindowByTitleContains(noteBaseHwnd, true, noteBasePid, spawnedPid, liveProfilePids, null, geminiTitles);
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

        private static bool HasBlockedExecutableMagic(byte[] bytes, string expectedCategory = "")
        {
            if (bytes == null || bytes.Length < 2) return false;
            bool isTextExpectation = expectedCategory == "text";
            if (!isTextExpectation && bytes[0] == 0x4D && bytes[1] == 0x5A) return true; // MZ PE/EXE
            if (bytes[0] == 0x4D && bytes[1] == 0x5A && bytes.Length >= 64)
            {
                int peOffset = BitConverter.ToInt32(bytes, 0x3C);
                if (peOffset >= 0 && peOffset <= bytes.Length - 4
                    && bytes[peOffset] == 'P' && bytes[peOffset + 1] == 'E'
                    && bytes[peOffset + 2] == 0 && bytes[peOffset + 3] == 0)
                {
                    return true;
                }
            }
            if (bytes.Length >= 4 && bytes[0] == 0x7F && bytes[1] == 0x45 && bytes[2] == 0x4C && bytes[3] == 0x46) return true; // ELF
            if (bytes.Length >= 4 && bytes[0] == 0x52 && bytes[1] == 0x61 && bytes[2] == 0x72 && bytes[3] == 0x21) return true; // Rar!
            if (bytes.Length >= 6 && bytes[0] == 0x37 && bytes[1] == 0x7A && bytes[2] == 0xBC && bytes[3] == 0xAF && bytes[4] == 0x27 && bytes[5] == 0x1C) return true; // 7z
            if (bytes.Length >= 4 && ((bytes[0] == 0xFE && bytes[1] == 0xED && bytes[2] == 0xFA && (bytes[3] == 0xCE || bytes[3] == 0xCF))
                || ((bytes[0] == 0xCE || bytes[0] == 0xCF) && bytes[1] == 0xFA && bytes[2] == 0xED && bytes[3] == 0xFE))) return true; // Mach-O
            if (!isTextExpectation && bytes.Length >= 3 && bytes[0] == '#' && bytes[1] == '!' && bytes[2] == '/') return true;
            return false;
        }

        private static bool IsDangerousZipEntryName(string rawName)
        {
            if (string.IsNullOrEmpty(rawName)) return false;
            string entry = rawName.Replace('\\', '/').ToLowerInvariant();
            if (entry.Contains("vbaproject.bin")
                || entry.Contains("vbadata.xml")
                || entry.Contains("activex/")
                || entry == "classes.dex"
                || entry.EndsWith("/classes.dex")
                || entry == "androidmanifest.xml"
                || entry.StartsWith("meta-inf/"))
            {
                return true;
            }
            return Regex.IsMatch(entry, @"\.(?:exe|dll|msi|msp|apk|jar|bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|scr|com|sh|bash|elf|lnk|hta|reg|pif|cpl)$");
        }

        private static bool HasDangerousOle2File(string filePath)
        {
            try
            {
                using (var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    if (fs.Length < 512) return true;
                    byte[] hdr = new byte[512];
                    int rHdr = 0;
                    while (rHdr < 512)
                    {
                        int n = fs.Read(hdr, rHdr, 512 - rHdr);
                        if (n <= 0) return true;
                        rHdr += n;
                    }
                    int sectorShift = BitConverter.ToUInt16(hdr, 30);
                    if (sectorShift < 9 || sectorShift > 12) return true;
                    int sectorSize = 1 << sectorShift;
                    int numFatSectors = (int)BitConverter.ToUInt32(hdr, 44);
                    uint firstDirSector = BitConverter.ToUInt32(hdr, 48);
                    if (numFatSectors <= 0 || numFatSectors > 4096) return true;

                    int entriesPerFat = sectorSize / 4;
                    int maxFatInts = Math.Min(numFatSectors, 256) * entriesPerFat;
                    uint[] fat = new uint[maxFatInts];
                    int fatIdx = 0;
                    byte[] secBuf = new byte[sectorSize];
                    int difatInHdr = Math.Min(numFatSectors, 109);
                    for (int i = 0; i < difatInHdr && fatIdx < fat.Length; i++)
                    {
                        uint fatSec = BitConverter.ToUInt32(hdr, 76 + i * 4);
                        long off = ((long)fatSec + 1L) * sectorSize;
                        if (off < 512 || off + sectorSize > fs.Length) break;
                        fs.Seek(off, SeekOrigin.Begin);
                        if (fs.Read(secBuf, 0, sectorSize) != sectorSize) break;
                        for (int k = 0; k + 4 <= sectorSize && fatIdx < fat.Length; k += 4)
                        {
                            fat[fatIdx++] = BitConverter.ToUInt32(secBuf, k);
                        }
                    }

                    uint curSec = firstDirSector;
                    int visited = 0;
                    while (curSec < 0xFFFFFFFAU && visited < 64)
                    {
                        visited++;
                        long secOff = ((long)curSec + 1L) * sectorSize;
                        if (secOff < 512 || secOff + sectorSize > fs.Length) break;
                        fs.Seek(secOff, SeekOrigin.Begin);
                        if (fs.Read(secBuf, 0, sectorSize) != sectorSize) break;
                        for (int eOff = 0; eOff + 128 <= sectorSize; eOff += 128)
                        {
                            byte typeFlag = secBuf[eOff + 66];
                            if (typeFlag == 0) continue;
                            int nameByteLen = BitConverter.ToUInt16(secBuf, eOff + 64);
                            if (nameByteLen >= 2 && nameByteLen <= 64)
                            {
                                string name = Encoding.Unicode.GetString(secBuf, eOff, Math.Max(0, nameByteLen - 2))
                                    .Replace("\0", "")
                                    .ToLowerInvariant();
                                if (name == "_vba_project_cur"
                                    || name == "vba"
                                    || name == "macros"
                                    || name.Contains("installexecutesequence")
                                    || name.Contains("adminexecutesequence")
                                    || name.Contains("windows installer"))
                                {
                                    return true;
                                }
                            }
                        }
                        if (curSec >= (uint)fatIdx) break;
                        curSec = fat[curSec];
                    }
                    return false;
                }
            }
            catch
            {
                return true;
            }
        }

        private static bool HasDangerousZipOrOle2File(string filePath, byte[] headBytes, long fileLength)
        {
            if (string.IsNullOrEmpty(filePath) || headBytes == null || headBytes.Length < 4 || fileLength < 22) return false;
            if (headBytes[0] == 0x50 && headBytes[1] == 0x4B && headBytes[2] == 0x03 && headBytes[3] == 0x04)
            {
                try
                {
                    using (var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read))
                    {
                        int tailLen = (int)Math.Min(65536L + 22L, fileLength);
                        byte[] tail = new byte[tailLen];
                        fs.Seek(fileLength - tailLen, SeekOrigin.Begin);
                        int readTail = fs.Read(tail, 0, tailLen);
                        int eocdOffset = -1;
                        for (int i = readTail - 22; i >= 0; i--)
                        {
                            if (tail[i] == 0x50 && tail[i + 1] == 0x4B && tail[i + 2] == 0x05 && tail[i + 3] == 0x06)
                            {
                                int commentLen = BitConverter.ToUInt16(tail, i + 20);
                                if (i + 22 + commentLen == readTail)
                                {
                                    eocdOffset = i;
                                    break;
                                }
                            }
                        }
                        if (eocdOffset < 0) return true;
                        uint cdSize = BitConverter.ToUInt32(tail, eocdOffset + 12);
                        uint cdOffset = BitConverter.ToUInt32(tail, eocdOffset + 16);
                        if (cdSize == 0xFFFFFFFFU || cdOffset == 0xFFFFFFFFU || cdSize == 0 || cdSize > 16U * 1024U * 1024U || cdOffset + (long)cdSize > fileLength)
                        {
                            return true;
                        }
                        byte[] cd = new byte[cdSize];
                        fs.Seek(cdOffset, SeekOrigin.Begin);
                        int got = 0;
                        while (got < (int)cdSize)
                        {
                            int n = fs.Read(cd, got, (int)cdSize - got);
                            if (n <= 0) break;
                            got += n;
                        }
                        if (got < (int)cdSize) return true;
                        int pos = 0;
                        while (pos + 46 <= got)
                        {
                            if (cd[pos] != 0x50 || cd[pos + 1] != 0x4B || cd[pos + 2] != 0x01 || cd[pos + 3] != 0x02) return true;
                            int nameLen = BitConverter.ToUInt16(cd, pos + 28);
                            int extraLen = BitConverter.ToUInt16(cd, pos + 30);
                            int commentLen = BitConverter.ToUInt16(cd, pos + 32);
                            int next = pos + 46 + nameLen + extraLen + commentLen;
                            if (next > got) return true;
                            string entryName = Encoding.UTF8.GetString(cd, pos + 46, nameLen);
                            if (IsDangerousZipEntryName(entryName)) return true;
                            pos = next;
                        }
                        if (pos != got) return true;
                    }
                }
                catch
                {
                    return true;
                }
            }
            if (headBytes.Length >= 8
                && headBytes[0] == 0xD0 && headBytes[1] == 0xCF && headBytes[2] == 0x11 && headBytes[3] == 0xE0)
            {
                return HasDangerousOle2File(filePath);
            }
            return false;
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
            int start = (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF) ? 3 : 0;
            int len = Math.Min(bytes.Length - start, 512);
            if (len <= 0) return false;
            string lowerPreview = Encoding.UTF8.GetString(bytes, start, len).TrimStart().ToLowerInvariant();
            return lowerPreview.StartsWith("<!doctype html") || lowerPreview.StartsWith("<html");
        }

        private static bool LooksLikeDriveInterstitialHtml(byte[] bytes, string mime)
        {
            if (bytes == null || bytes.Length == 0) return false;
            int len = Math.Min(bytes.Length, 4096);
            string preview = Encoding.UTF8.GetString(bytes, 0, len).ToLowerInvariant();
            return preview.Contains("accounts.google.com")
                || preview.Contains("servicelogin")
                || preview.Contains("sign in - google accounts")
                || preview.Contains("virus scan warning")
                || preview.Contains("quota exceeded")
                || preview.Contains("too many users have viewed or downloaded")
                || preview.Contains("you need access")
                || preview.Contains("request access")
                || preview.Contains("file you have requested does not exist")
                || preview.Contains("drive.usercontent.google.com/download");
        }

        private static string SniffMimeFromBytes(byte[] bytes, string reportedMime, string expectedCategory)
        {
            if (expectedCategory != "text" && expectedCategory != "html" && LooksLikePdf(bytes)) return "application/pdf";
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
                if (bytes[0] == 0x50 && bytes[1] == 0x4B && bytes[2] == 0x03 && bytes[3] == 0x04)
                {
                    if (expectedCategory == "excel") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
                    if (expectedCategory == "pptx") return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
                    if (expectedCategory == "word") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
                }
                if (bytes[0] == 0xD0 && bytes[1] == 0xCF && bytes[2] == 0x11 && bytes[3] == 0xE0 &&
                    bytes[4] == 0xA1 && bytes[5] == 0xB1 && bytes[6] == 0x1A && bytes[7] == 0xE1)
                {
                    if (expectedCategory == "excel") return "application/vnd.ms-excel";
                    if (expectedCategory == "pptx") return "application/vnd.ms-powerpoint";
                    if (expectedCategory == "word") return "application/msword";
                }
            }

            string clean = (reportedMime ?? "").Split(';')[0].Trim().ToLowerInvariant();
            if (clean == "text/csv" || clean == "application/csv") return "text/csv";
            if (!string.IsNullOrEmpty(clean) && clean != "application/octet-stream" && clean != "binary/octet-stream")
            {
                return clean;
            }
            if (expectedCategory == "pdf") return "application/pdf";
            if (expectedCategory == "html") return "text/html";
            if (expectedCategory == "text") return "text/plain";
            if (expectedCategory == "excel") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
            if (expectedCategory == "pptx") return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
            if (expectedCategory == "word") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            return "application/octet-stream";
        }

        private static string ExtractDriveConfirmUrl(string html, string driveId)
        {
            if (string.IsNullOrEmpty(html) || string.IsNullOrEmpty(driveId)) return null;
            string confirm = null;
            string uuid = null;
            string authToken = null;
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
                else if (string.Equals(name, "at", StringComparison.OrdinalIgnoreCase)) authToken = val;
            }
            if (string.IsNullOrEmpty(confirm))
            {
                Match hrefMatch = Regex.Match(
                    html,
                    @"confirm=([0-9A-Za-z_\-]+)(?:&amp;|&)uuid=([0-9A-Za-z_\-]+)",
                    RegexOptions.IgnoreCase
                );
                if (hrefMatch.Success)
                {
                    confirm = hrefMatch.Groups[1].Value;
                    if (string.IsNullOrEmpty(uuid)) uuid = hrefMatch.Groups[2].Value;
                }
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
                if (!string.IsNullOrEmpty(authToken))
                {
                    sb.Append("&at=").Append(Uri.EscapeDataString(authToken));
                }
                return sb.ToString();
            }
            return null;
        }

        private static bool TryOpenCachedFile(
            string binPath,
            string metaPath,
            string expectedCategory,
            bool deleteCorrupt,
            out FileStream fileStream,
            out string mimeType)
        {
            fileStream = null;
            mimeType = "application/octet-stream";

            lock (CacheLock)
            {
                if (!File.Exists(binPath)) return false;
                try
                {
                    var fi = new FileInfo(binPath);
                    if (fi.Length <= 0) return false;

                    var fs = new FileStream(binPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 65536);
                    try
                    {
                        int headCap = (int)Math.Min(4096L, fs.Length);
                        byte[] head = new byte[headCap];
                        int headRead = 0;
                        while (headRead < headCap)
                        {
                            int n = fs.Read(head, headRead, headCap - headRead);
                            if (n <= 0) break;
                            headRead += n;
                        }
                        if (headRead < headCap)
                        {
                            byte[] trimmed = new byte[headRead];
                            Buffer.BlockCopy(head, 0, trimmed, 0, headRead);
                            head = trimmed;
                        }
                        fs.Position = 0;

                        string storedMime = ReadMimeMeta(metaPath);
                        bool hasExeHeader = HasBlockedExecutableMagic(head, expectedCategory);
                        bool corruptPdf = expectedCategory == "pdf" && !LooksLikePdf(head);
                        bool corruptNonHtml = (expectedCategory == "image" || expectedCategory == "pptx" || expectedCategory == "excel" || expectedCategory == "word")
                            ? LooksLikeHtml(head, storedMime)
                            : ((expectedCategory == "text" || expectedCategory == "html") && LooksLikeDriveInterstitialHtml(head, storedMime) && LooksLikeHtml(head, storedMime));

                        if (hasExeHeader || corruptPdf || corruptNonHtml)
                        {
                            fs.Dispose();
                            if (deleteCorrupt)
                            {
                                try { if (File.Exists(binPath)) File.Delete(binPath); } catch { }
                                try { if (File.Exists(metaPath)) File.Delete(metaPath); } catch { }
                            }
                            return false;
                        }

                        try { File.SetLastWriteTimeUtc(binPath, DateTime.UtcNow); } catch { }
                        string sniffed = SniffMimeFromBytes(head, storedMime, expectedCategory);
                        if (!string.Equals(sniffed, storedMime, StringComparison.OrdinalIgnoreCase))
                        {
                            try { File.WriteAllText(metaPath, sniffed, Encoding.UTF8); } catch { }
                        }

                        fileStream = fs;
                        mimeType = sniffed;
                        return true;
                    }
                    catch
                    {
                        fs.Dispose();
                        return false;
                    }
                }
                catch
                {
                    return false;
                }
            }
        }

        private static bool TryDownloadAndCache(string safeId, string rawUrl, string expectedCategory, out string cachedBinPath, out string mimeType)
        {
            cachedBinPath = null;
            mimeType = "application/octet-stream";

            string workspaceExportUrl = TryResolveWorkspaceExportUrl(rawUrl);
            string driveId = !string.IsNullOrEmpty(workspaceExportUrl) ? null : ExtractDriveFileId(rawUrl);
            var candidates = new List<string>();
            if (!string.IsNullOrEmpty(workspaceExportUrl))
            {
                candidates.Add(workspaceExportUrl);
            }
            else if (!string.IsNullOrEmpty(driveId))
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
                    string tmpPath = Path.Combine(_cacheDir, safeId + "." + Guid.NewGuid().ToString("N") + ".tmp");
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

                            if (res.ContentLength > MAX_DOWNLOAD_BYTES) break;
                            string rawCt = Regex.Replace((res.ContentType ?? "application/octet-stream").Split(';')[0].Trim(), @"[\r\n\x00-\x1f\x7f]", "");
                            byte[] headBuf = new byte[4096];
                            int headLen = 0;
                            long totalRead = 0;
                            bool overflow = false;

                            using (Stream respStream = res.GetResponseStream())
                            {
                                if (respStream == null) break;
                                using (var fs = new FileStream(tmpPath, FileMode.Create, FileAccess.Write, FileShare.None, 65536))
                                {
                                    byte[] buf = new byte[65536];
                                    int bytesRead;
                                    while ((bytesRead = respStream.Read(buf, 0, buf.Length)) > 0)
                                    {
                                        if (totalRead + bytesRead > MAX_DOWNLOAD_BYTES)
                                        {
                                            overflow = true;
                                            break;
                                        }
                                        if (headLen < headBuf.Length)
                                        {
                                            int copyHead = Math.Min(headBuf.Length - headLen, bytesRead);
                                            Buffer.BlockCopy(buf, 0, headBuf, headLen, copyHead);
                                            headLen += copyHead;
                                        }
                                        fs.Write(buf, 0, bytesRead);
                                        totalRead += bytesRead;
                                    }
                                }
                            }

                            if (overflow || totalRead == 0) break;
                            if (res.ContentLength > 0 && totalRead < res.ContentLength)
                            {
                                // Upstream stream ended before full Content-Length; never cache truncated PDFs
                                break;
                            }

                            byte[] headBytes = new byte[headLen];
                            if (headLen > 0) Buffer.BlockCopy(headBuf, 0, headBytes, 0, headLen);

                            bool looksHtml = LooksLikeHtml(headBytes, rawCt);
                            if (looksHtml && !string.IsNullOrEmpty(driveId))
                            {
                                if (totalRead <= 4 * 1024 * 1024)
                                {
                                    string fullHtml = File.ReadAllText(tmpPath, Encoding.UTF8);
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
                                        || lowerHtml.Contains("too many users have viewed or downloaded")
                                        || lowerHtml.Contains("you need access")
                                        || lowerHtml.Contains("request access")
                                        || lowerHtml.Contains("file you have requested does not exist");
                                    if (isDriveError || (expectedCategory != "html" && expectedCategory != "text")) break;
                                }
                                else if (expectedCategory != "html" && expectedCategory != "text")
                                {
                                    break;
                                }
                            }

                            if (HasBlockedExecutableMagic(headBytes, expectedCategory)
                                || HasDangerousZipOrOle2File(tmpPath, headBytes, totalRead))
                            {
                                break;
                            }
                            if (looksHtml && !string.IsNullOrEmpty(expectedCategory) && expectedCategory != "html" && expectedCategory != "text")
                            {
                                break;
                            }
                            if ((expectedCategory == "text" || expectedCategory == "html") && LooksLikeDriveInterstitialHtml(headBytes, rawCt) && looksHtml)
                            {
                                break;
                            }
                            if (expectedCategory == "pdf" && !LooksLikePdf(headBytes))
                            {
                                break;
                            }

                            string ct = SniffMimeFromBytes(headBytes, rawCt, expectedCategory);

                            string binPath = Path.Combine(_cacheDir, safeId + ".bin");
                            string metaPath = Path.Combine(_cacheDir, safeId + ".meta");

                            lock (CacheLock)
                            {
                                AtomicReplaceFile(tmpPath, binPath);
                                File.WriteAllText(metaPath, ct, Encoding.UTF8);
                            }
                            TrimCacheIfNeeded();

                            cachedBinPath = binPath;
                            mimeType = ct;
                            return true;
                        }
                    }
                    catch
                    {
                        break;
                    }
                    finally
                    {
                        try
                        {
                            if (File.Exists(tmpPath)) File.Delete(tmpPath);
                        }
                        catch { }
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
            string corsLine = !string.IsNullOrEmpty(origin)
                ? string.Format(
                    CultureInfo.InvariantCulture,
                    "Access-Control-Allow-Origin: {0}\r\n" +
                    "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
                    "Access-Control-Allow-Headers: X-NoteBase-Token, Content-Type\r\n" +
                    "Access-Control-Allow-Private-Network: true\r\n" +
                    "Access-Control-Max-Age: 600\r\n",
                    origin
                  )
                : "";
            string head =
                "HTTP/1.1 204 No Content\r\n" +
                corsLine +
                "Connection: close\r\n\r\n";
            byte[] hb = Encoding.ASCII.GetBytes(head);
            stream.Write(hb, 0, hb.Length);
        }

        private static void WriteJsonResponse(NetworkStream stream, int statusCode, string origin, string json)
        {
            byte[] body = Encoding.UTF8.GetBytes(json ?? "{}");
            WriteBinaryResponse(stream, statusCode, origin, "application/json; charset=utf-8", body);
        }

        private static byte[] BuildBinaryResponseHeader(int statusCode, string origin, string contentType, long contentLength)
        {
            string reason = statusCode == 200 ? "OK" : statusCode == 400 ? "Bad Request" : statusCode == 401 ? "Unauthorized" : statusCode == 403 ? "Forbidden" : statusCode == 404 ? "Not Found" : statusCode == 413 ? "Payload Too Large" : statusCode == 501 ? "Not Implemented" : "Error";
            string safeCt = Regex.Replace(contentType ?? "application/octet-stream", @"[\r\n\x00-\x1f\x7f]", "");
            if (string.IsNullOrEmpty(safeCt)) safeCt = "application/octet-stream";
            string dispositionLine = "";
            if (statusCode == 200 && !safeCt.StartsWith("application/json", StringComparison.OrdinalIgnoreCase))
            {
                string ext = safeCt == "application/pdf" ? ".pdf"
                    : safeCt == "image/png" ? ".png"
                    : safeCt == "image/jpeg" ? ".jpg"
                    : safeCt == "image/webp" ? ".webp"
                    : safeCt == "image/gif" ? ".gif"
                    : safeCt == "text/html" ? ".html"
                    : safeCt == "text/plain" ? ".txt"
                    : safeCt == "text/csv" ? ".csv"
                    : safeCt == "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ? ".docx"
                    : safeCt == "application/msword" ? ".doc"
                    : safeCt == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ? ".xlsx"
                    : safeCt == "application/vnd.ms-excel" ? ".xls"
                    : safeCt == "application/vnd.openxmlformats-officedocument.presentationml.presentation" ? ".pptx"
                    : safeCt == "application/vnd.ms-powerpoint" ? ".ppt"
                    : "";
                dispositionLine = string.Format(CultureInfo.InvariantCulture, "Content-Disposition: inline; filename=\"document{0}\"\r\n", ext);
            }
            string corsLines = !string.IsNullOrEmpty(origin)
                ? string.Format(
                    CultureInfo.InvariantCulture,
                    "Access-Control-Allow-Origin: {0}\r\nAccess-Control-Allow-Private-Network: true\r\n",
                    origin
                  )
                : "";
            string head = string.Format(
                CultureInfo.InvariantCulture,
                "HTTP/1.1 {0} {1}\r\n" +
                "Content-Type: {2}\r\n" +
                "Content-Length: {3}\r\n" +
                "{4}" +
                "X-Content-Type-Options: nosniff\r\n" +
                "Content-Security-Policy: sandbox; default-src 'none'; script-src 'none'\r\n" +
                "{5}" +
                "Cache-Control: no-store\r\n" +
                "Connection: close\r\n\r\n",
                statusCode,
                reason,
                safeCt,
                contentLength,
                dispositionLine,
                corsLines
            );
            return Encoding.ASCII.GetBytes(head);
        }

        private static void WriteBinaryResponse(NetworkStream stream, int statusCode, string origin, string contentType, byte[] body)
        {
            byte[] hb = BuildBinaryResponseHeader(statusCode, origin, contentType, body.Length);
            stream.Write(hb, 0, hb.Length);
            if (body.Length > 0) stream.Write(body, 0, body.Length);
        }

        private static void WriteFileStreamResponse(NetworkStream stream, int statusCode, string origin, string contentType, FileStream fileStream)
        {
            byte[] hb = BuildBinaryResponseHeader(statusCode, origin, contentType, fileStream.Length);
            stream.Write(hb, 0, hb.Length);
            byte[] buf = new byte[65536];
            int n;
            while ((n = fileStream.Read(buf, 0, buf.Length)) > 0)
            {
                stream.Write(buf, 0, n);
            }
        }

        public static bool ProbeHealth(int port, string token)
        {
            if (port <= 0 || string.IsNullOrEmpty(token)) return false;
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(string.Format(CultureInfo.InvariantCulture, "http://127.0.0.1:{0}/health", port));
                req.Method = "GET";
                req.Timeout = 1500;
                req.Headers["X-NoteBase-Token"] = token;
                using (var res = (HttpWebResponse)req.GetResponse())
                {
                    return (int)res.StatusCode == 200;
                }
            }
            catch
            {
                return false;
            }
        }
    }

    internal static class Program
    {
        private static bool IsProfileBrowserProcessAlive(string profileDir)
        {
            if (string.IsNullOrEmpty(profileDir)) return false;
            string normalizedProfile = Path.GetFullPath(profileDir).TrimEnd(Path.DirectorySeparatorChar);
            try
            {
                using (var searcher = new ManagementObjectSearcher(
                    "SELECT CommandLine FROM Win32_Process WHERE Name='msedge.exe' OR Name='chrome.exe' OR Name='brave.exe'"))
                using (ManagementObjectCollection results = searcher.Get())
                {
                    int seenProcesses = 0;
                    int accessibleCommands = 0;
                    foreach (ManagementObject obj in results)
                    {
                        seenProcesses++;
                        try
                        {
                            string cmd = obj["CommandLine"] as string;
                            if (!string.IsNullOrEmpty(cmd))
                            {
                                accessibleCommands++;
                                if (cmd.IndexOf(normalizedProfile, StringComparison.OrdinalIgnoreCase) >= 0)
                                {
                                    return true;
                                }
                            }
                        }
                        catch { }
                        finally { try { obj.Dispose(); } catch { } }
                    }
                    if (seenProcesses > 0 && accessibleCommands == 0)
                    {
                        return File.Exists(Path.Combine(profileDir, "lockfile"));
                    }
                    return false;
                }
            }
            catch
            {
                return File.Exists(Path.Combine(profileDir, "lockfile"));
            }
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetDefaultDllDirectories(uint DirectoryFlags);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool SetDllDirectory(string lpPathName);

        [STAThread]
        private static int Main()
        {
            try
            {
                SetDefaultDllDirectories(0x00000800);
                SetDllDirectory("");
            }
            catch { }

            bool createdNew;
            bool ownsMutex = false;
            using (var singleInstanceMutex = new Mutex(true, "Local\\NoteBaseDesktop_" + PortalConfig.PortalKey, out createdNew))
            {
                ownsMutex = createdNew;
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

                    if (!createdNew)
                    {
                        for (int waitAttempt = 0; waitAttempt < 14; waitAttempt++)
                        {
                            try
                            {
                                if (File.Exists(bridgeMetaPath))
                                {
                                    var parsed = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(bridgeMetaPath, Encoding.UTF8));
                                    if (parsed != null && parsed.ContainsKey("port") && parsed.ContainsKey("token"))
                                    {
                                        int candidatePort = Convert.ToInt32(parsed["port"]);
                                        string candidateToken = Convert.ToString(parsed["token"]);
                                        if (DesktopCacheServer.ProbeHealth(candidatePort, candidateToken))
                                        {
                                            cachePort = candidatePort;
                                            sessionToken = candidateToken;
                                            break;
                                        }
                                    }
                                }
                            }
                            catch { }
                            Thread.Sleep(250);
                        }
                        if (cachePort <= 0)
                        {
                            try
                            {
                                if (singleInstanceMutex.WaitOne(3500))
                                {
                                    ownsMutex = true;
                                    createdNew = true;
                                }
                            }
                            catch (AbandonedMutexException)
                            {
                                ownsMutex = true;
                                createdNew = true;
                            }
                            catch { }
                        }
                    }

                    bool isEdge;
                    string browserPath = FindChromiumBrowser(out isEdge);
                    DesktopCacheServer.ConfigureDesktopBrowser(browserPath, isEdge, profileDir);
                    Process browserProc = null;
                    if (!string.IsNullOrEmpty(browserPath))
                    {
                        string launchUrl = PortalConfig.PortalUrl;
                        string exchangeCode = "";
                        if (!createdNew && cachePort > 0 && !string.IsNullOrEmpty(sessionToken))
                        {
                            exchangeCode = DesktopCacheServer.RequestExchangeCode(cachePort, sessionToken);
                            if (string.IsNullOrEmpty(exchangeCode))
                            {
                                try
                                {
                                    if (singleInstanceMutex.WaitOne(3500))
                                    {
                                        ownsMutex = true;
                                        createdNew = true;
                                    }
                                }
                                catch (AbandonedMutexException)
                                {
                                    ownsMutex = true;
                                    createdNew = true;
                                }
                                catch { }
                            }
                        }

                        if (createdNew)
                        {
                            cachePort = DesktopCacheServer.Start(cacheDir, out sessionToken);
                            try
                            {
                                string metaJson = new JavaScriptSerializer().Serialize(new { port = cachePort, token = sessionToken });
                                string tmpBridge = bridgeMetaPath + ".tmp";
                                File.WriteAllText(tmpBridge, metaJson, Encoding.UTF8);
                                if (File.Exists(bridgeMetaPath))
                                {
                                    try { File.Replace(tmpBridge, bridgeMetaPath, null); } catch { File.Delete(bridgeMetaPath); File.Move(tmpBridge, bridgeMetaPath); }
                                }
                                else
                                {
                                    File.Move(tmpBridge, bridgeMetaPath);
                                }
                            }
                            catch { }
                            exchangeCode = DesktopCacheServer.IssueExchangeCode();
                        }

                        if (cachePort > 0 && !string.IsNullOrEmpty(sessionToken) && !string.IsNullOrEmpty(exchangeCode))
                        {
                            launchUrl = PortalConfig.PortalUrl
                                + "#nbDesktopPort=" + cachePort
                                + "&nbDesktopCode=" + Uri.EscapeDataString(exchangeCode)
                                + "&nbDesktopPortal=" + Uri.EscapeDataString(PortalConfig.PortalKey.ToLowerInvariant());
                        }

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
                        if (browserProc != null && !browserProc.HasExited)
                        {
                            DesktopCacheServer.SetMainBrowserPid(browserProc.Id);
                        }
                    }
                    else
                    {
                        // Do not expose desktop bridge code/token in a shared external browser session
                        Process.Start(new ProcessStartInfo(PortalConfig.PortalUrl) { UseShellExecute = true });
                    }

                    using (browserProc)
                    {
                        // Keep the native disk cache server alive while the desktop app window is open
                        if (createdNew && cachePort > 0)
                        {
                            bool usedChromiumApp = !string.IsNullOrEmpty(browserPath);
                            string profileLock = Path.Combine(profileDir, "lockfile");
                            Thread.Sleep(4000);
                            int staleLockChecks = 0;
                            while (true)
                            {
                                if (usedChromiumApp)
                                {
                                    bool procAlive = browserProc != null && !browserProc.HasExited;
                                    bool lockExists = File.Exists(profileLock);
                                    if (!procAlive)
                                    {
                                        bool profileBrowserAlive = IsProfileBrowserProcessAlive(profileDir);
                                        bool recentBridgeActivity = (DateTime.UtcNow - new DateTime(DesktopCacheServer.LastActivityUtcTicks, DateTimeKind.Utc)).TotalSeconds < 4.0;
                                        if (!profileBrowserAlive && !recentBridgeActivity && (!lockExists || staleLockChecks >= 2))
                                        {
                                            break;
                                        }
                                        staleLockChecks = (profileBrowserAlive || recentBridgeActivity) ? 0 : (staleLockChecks + 1);
                                    }
                                    else
                                    {
                                        staleLockChecks = 0;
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
                            try
                            {
                                if (File.Exists(bridgeMetaPath)) File.Delete(bridgeMetaPath);
                            }
                            catch { }
                            DesktopCacheServer.Stop();
                        }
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
                finally
                {
                    if (ownsMutex)
                    {
                        try { singleInstanceMutex.ReleaseMutex(); } catch { }
                    }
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

package com.notebase.student;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipInputStream;

/**
 * Thread-safe native disk cache for NoteBase PDFs.
 * Downloads verified PDF bytes to app-private storage so repeated opens work
 * instantaneously and 100% offline, with automatic LRU size management and server-sync deletion.
 */
public class PdfCacheManager {

    public interface LoadCallback {
        void onProgress(int percent);
        void onSuccess(File pdfFile, boolean fromCache);
        void onFallbackToWeb(String reason);
    }

    public interface DirectAssetCallback {
        void onSuccess(byte[] data, String contentType);
        void onError(String reason);
    }

    public interface EvictionListener {
        void onEvicted(String docId);
    }

    private static final int CONNECT_TIMEOUT_MS = 12_000;
    private static final int READ_TIMEOUT_MS = 25_000;
    private static final int MAX_REDIRECTS = 6;

    private static final Pattern DRIVE_FILE_D_PATTERN = Pattern.compile("/file/d/([a-zA-Z0-9_-]+)");
    private static final Pattern WORKSPACE_SHEET_PATTERN = Pattern.compile("/spreadsheets/d/([a-zA-Z0-9_-]+)");
    private static final Pattern WORKSPACE_SLIDE_PATTERN = Pattern.compile("/presentation/d/([a-zA-Z0-9_-]+)");
    private static final Pattern WORKSPACE_DOC_PATTERN = Pattern.compile("/document/d/([a-zA-Z0-9_-]+)");
    private static final Pattern DRIVE_ID_QUERY_PATTERN = Pattern.compile("[?&]id=([a-zA-Z0-9_-]+)");
    private static final Pattern GDRIVE_SCHEME_PATTERN = Pattern.compile("^gdrive://([a-zA-Z0-9_-]+)");
    private static final Pattern CONFIRM_PARAM_PATTERN = Pattern.compile("confirm=([a-zA-Z0-9_-]+)");
    private static final Pattern INPUT_TAG_PATTERN = Pattern.compile("<input\\b([^>]*)>", Pattern.CASE_INSENSITIVE);
    private static final Pattern NAME_ATTR_PATTERN = Pattern.compile("\\bname\\s*=\\s*(?:[\"']([^\"']+)[\"']|([^\\s>]+))", Pattern.CASE_INSENSITIVE);
    private static final Pattern VALUE_ATTR_PATTERN = Pattern.compile("\\bvalue\\s*=\\s*(?:[\"']([^\"']+)[\"']|([^\\s>]+))", Pattern.CASE_INSENSITIVE);

    private final Context appContext;
    private final File cacheDir;
    private final Object cacheLock = new Object();
    private final ExecutorService downloadExecutor;
    private final Handler mainHandler;
    private final ConcurrentHashMap<String, List<LoadCallback>> pendingDownloads = new ConcurrentHashMap<>();
    private volatile EvictionListener evictionListener;

    public void setEvictionListener(EvictionListener listener) {
        this.evictionListener = listener;
    }

    private static final long MAX_PDF_DOWNLOAD_BYTES = 250L * 1024L * 1024L;
    private static final long MAX_DISK_CACHE_BYTES = 2L * 1024L * 1024L * 1024L;

    public PdfCacheManager(Context context) {
        this.appContext = context.getApplicationContext();
        this.cacheDir = new File(appContext.getFilesDir(), "pdf_cache");
        if (!this.cacheDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            this.cacheDir.mkdirs();
        }
        cleanupStaleTempFiles();
        this.downloadExecutor = Executors.newFixedThreadPool(4);
        this.mainHandler = new Handler(Looper.getMainLooper());
    }

    private void cleanupStaleTempFiles() {
        synchronized (cacheLock) {
            File[] temps = cacheDir.listFiles((dir, name) -> name != null && name.endsWith(".tmp"));
            if (temps == null) return;
            for (File f : temps) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    private void trimCacheIfNeeded() {
        java.util.ArrayList<String> evictedIds = null;
        synchronized (cacheLock) {
            File[] pdfs = cacheDir.listFiles((dir, name) -> name != null && name.endsWith(".pdf"));
            if (pdfs == null || pdfs.length == 0) return;
            long total = 0L;
            for (File f : pdfs) {
                total += f.length();
            }
            if (total <= MAX_DISK_CACHE_BYTES) return;
            Arrays.sort(pdfs, Comparator.comparingLong(File::lastModified));
            for (File f : pdfs) {
                if (total <= MAX_DISK_CACHE_BYTES) break;
                long len = f.length();
                String name = f.getName();
                String base = name.endsWith(".pdf") ? name.substring(0, name.length() - 4) : name;
                //noinspection ResultOfMethodCallIgnored
                if (f.delete()) {
                    if (evictedIds == null) evictedIds = new java.util.ArrayList<>();
                    evictedIds.add(base);
                }
                File meta = new File(cacheDir, base + ".meta");
                if (meta.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    meta.delete();
                }
                total -= len;
            }
        }
        final EvictionListener listener = this.evictionListener;
        if (listener != null && evictedIds != null && !evictedIds.isEmpty()) {
            final java.util.ArrayList<String> notifyIds = evictedIds;
            mainHandler.post(() -> {
                for (String id : notifyIds) {
                    listener.onEvicted(id);
                }
            });
        }
    }

    public static String sanitizeDocId(String docId) {
        if (docId == null || docId.trim().isEmpty()) {
            return "unknown_doc";
        }
        String clean = docId.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
        clean = clean.replaceAll("^\\.+|\\.+$", "");
        if (clean.isEmpty()) {
            return "unknown_doc";
        }
        if (clean.length() > 120) {
            clean = clean.substring(0, 120);
        }
        return clean;
    }

    public static String resolveWorkspaceExportUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return null;
        try {
            URI parsed = URI.create(rawUrl.trim());
            String host = parsed.getHost() != null ? parsed.getHost().toLowerCase(Locale.US) : "";
            if (!"docs.google.com".equals(host)) return null;
            String path = parsed.getPath() != null ? parsed.getPath() : "";
            Matcher sheetMatcher = WORKSPACE_SHEET_PATTERN.matcher(path);
            if (sheetMatcher.find()) {
                return "https://docs.google.com/spreadsheets/d/" + sheetMatcher.group(1) + "/export?format=xlsx";
            }
            Matcher slideMatcher = WORKSPACE_SLIDE_PATTERN.matcher(path);
            if (slideMatcher.find()) {
                return "https://docs.google.com/presentation/d/" + slideMatcher.group(1) + "/export?format=pptx";
            }
            Matcher docMatcher = WORKSPACE_DOC_PATTERN.matcher(path);
            if (docMatcher.find()) {
                return "https://docs.google.com/document/d/" + docMatcher.group(1) + "/export?format=pdf";
            }
        } catch (Exception ignored) {}
        return null;
    }

    public static String extractGoogleDriveFileId(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return null;
        String trimmed = rawUrl.trim();
        if (resolveWorkspaceExportUrl(trimmed) != null) return null;

        Matcher gdriveMatcher = GDRIVE_SCHEME_PATTERN.matcher(trimmed);
        if (gdriveMatcher.find()) {
            return gdriveMatcher.group(1);
        }

        Matcher fileMatcher = DRIVE_FILE_D_PATTERN.matcher(trimmed);
        if (fileMatcher.find()) {
            return fileMatcher.group(1);
        }

        try {
            URI parsed = URI.create(trimmed);
            String host = parsed.getHost() != null ? parsed.getHost().toLowerCase(Locale.US) : "";
            if ("drive.google.com".equals(host)
                    || "drive.usercontent.google.com".equals(host)
                    || "docs.google.com".equals(host)) {
                Matcher idMatcher = DRIVE_ID_QUERY_PATTERN.matcher(trimmed);
                if (idMatcher.find()) {
                    return idMatcher.group(1);
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    public static boolean isAllowedDownloadSourceUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            URI parsed = URI.create(rawUrl.trim());
            String scheme = parsed.getScheme();
            String host = parsed.getHost();
            if (scheme == null || !"https".equalsIgnoreCase(scheme) || parsed.getUserInfo() != null || host == null) {
                return false;
            }
            String lower = host.toLowerCase(Locale.US);
            return "drive.google.com".equals(lower)
                    || "drive.usercontent.google.com".equals(lower)
                    || "docs.google.com".equals(lower)
                    || "docs.googleusercontent.com".equals(lower)
                    || lower.matches("^lh\\d+\\.googleusercontent\\.com$")
                    || lower.matches("^doc-[a-z0-9-]+\\.googleusercontent\\.com$")
                    || "notebase-sigma.vercel.app".equals(lower);
        } catch (Exception ignored) {
            return false;
        }
    }

    public static String resolveDirectDownloadUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return null;
        String trimmed = rawUrl.trim();
        String workspaceUrl = resolveWorkspaceExportUrl(trimmed);
        if (workspaceUrl != null) {
            return workspaceUrl;
        }
        String driveId = extractGoogleDriveFileId(trimmed);
        if (driveId != null) {
            return "https://drive.usercontent.google.com/download?id=" + driveId + "&export=download&confirm=t";
        }
        try {
            URI parsed = URI.create(trimmed);
            if ("https".equalsIgnoreCase(parsed.getScheme()) && parsed.getUserInfo() == null && parsed.getHost() != null) {
                return trimmed;
            }
        } catch (Exception ignored) {}
        return null;
    }

    public File getCachedFile(String docId) {
        return new File(cacheDir, sanitizeDocId(docId) + ".pdf");
    }

    public boolean isCached(String docId) {
        synchronized (cacheLock) {
            File file = getCachedFile(docId);
            return file.exists() && file.length() > 100 && hasPdfHeader(file);
        }
    }

    public boolean removePdf(String docId) {
        if (docId == null || docId.isEmpty()) return false;
        String safeId = sanitizeDocId(docId);
        synchronized (pendingDownloads) {
            pendingDownloads.remove(safeId);
        }
        synchronized (cacheLock) {
            Integer existingEpoch = cacheEpochs.get(safeId);
            cacheEpochs.put(safeId, (existingEpoch != null ? existingEpoch : 0) + 1);
            File file = getCachedFile(docId);
            File tmpFile = new File(cacheDir, sanitizeDocId(docId) + ".tmp");
            File metaFile = new File(cacheDir, sanitizeDocId(docId) + ".meta");
            if (tmpFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
            }
            if (metaFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                metaFile.delete();
            }
            if (file.exists()) {
                return file.delete();
            }
            return false;
        }
    }

    public void savePdfMeta(String docId, int pageCount, long sizeBytes) {
        if (docId == null || docId.trim().isEmpty() || pageCount <= 0) return;
        synchronized (cacheLock) {
            File metaFile = new File(cacheDir, sanitizeDocId(docId) + ".meta");
            String content = pageCount + ":" + Math.max(0L, sizeBytes);
            try (FileOutputStream out = new FileOutputStream(metaFile)) {
                out.write(content.getBytes(StandardCharsets.UTF_8));
            } catch (IOException ignored) {}
        }
    }

    public String getCachedPdfMetaJson(String docId) {
        if (docId == null || docId.trim().isEmpty()) return null;
        synchronized (cacheLock) {
            File pdfFile = getCachedFile(docId);
            if (!pdfFile.exists() || pdfFile.length() <= 100) return null;

            long sizeBytes = pdfFile.length();
            int pages = 0;
            File metaFile = new File(cacheDir, sanitizeDocId(docId) + ".meta");
            if (metaFile.exists()) {
                try (FileInputStream in = new FileInputStream(metaFile)) {
                    byte[] buf = new byte[64];
                    int n = in.read(buf);
                    if (n > 0) {
                        String raw = new String(buf, 0, n, StandardCharsets.UTF_8).trim();
                        String[] parts = raw.split(":");
                        if (parts.length >= 1) {
                            pages = Integer.parseInt(parts[0].trim());
                        }
                    }
                } catch (Exception ignored) {}
            }
            return "{\"pages\":" + pages + ",\"sizeBytes\":" + sizeBytes + "}";
        }
    }

    public void getOrDownloadPdf(String docId, String rawUrl, LoadCallback callback) {
        if (docId == null || docId.trim().isEmpty()) {
            postFallback(callback, "Missing document ID");
            return;
        }

        String cacheKey = sanitizeDocId(docId);
        File cached;
        boolean cacheValid;
        synchronized (cacheLock) {
            cached = getCachedFile(docId);
            cacheValid = cached.exists() && cached.length() > 100 && hasPdfHeader(cached);
            if (cacheValid) {
                // Update LRU timestamp cleanly on access
                //noinspection ResultOfMethodCallIgnored
                cached.setLastModified(System.currentTimeMillis());
            } else if (cached.exists()) {
                // Clean up any invalid/partial file
                //noinspection ResultOfMethodCallIgnored
                cached.delete();
            }
        }
        if (cacheValid) {
            postSuccess(callback, cached, true);
            return;
        }

        String resolvedUrl = resolveDirectDownloadUrl(rawUrl);
        if (resolvedUrl == null || resolvedUrl.isEmpty()) {
            postFallback(callback, "No downloadable PDF URL available");
            return;
        }

        List<LoadCallback> listeners;
        boolean shouldStart = false;
        synchronized (pendingDownloads) {
            listeners = pendingDownloads.get(cacheKey);
            if (listeners == null) {
                listeners = new CopyOnWriteArrayList<>();
                pendingDownloads.put(cacheKey, listeners);
                shouldStart = true;
            }
            if (callback != null) {
                listeners.add(callback);
            }
        }
        if (!shouldStart) {
            return;
        }

        final List<LoadCallback> docListeners = listeners;
        LoadCallback fanoutCallback = new LoadCallback() {
            @Override
            public void onProgress(int percent) {
                for (LoadCallback cb : docListeners) {
                    cb.onProgress(percent);
                }
            }

            @Override
            public void onSuccess(File pdfFile, boolean fromCache) {
                for (LoadCallback cb : docListeners) {
                    cb.onSuccess(pdfFile, fromCache);
                }
            }

            @Override
            public void onFallbackToWeb(String reason) {
                for (LoadCallback cb : docListeners) {
                    cb.onFallbackToWeb(reason);
                }
            }
        };

        if (downloadExecutor.isShutdown()) {
            synchronized (pendingDownloads) {
                pendingDownloads.remove(cacheKey);
            }
            postFallback(fanoutCallback, "Downloader shut down");
            return;
        }

        try {
            downloadExecutor.execute(() -> {
                try {
                    File result = downloadToCacheBlocking(docId, rawUrl, resolvedUrl, fanoutCallback);
                    if (result != null && result.exists() && hasPdfHeader(result)) {
                        synchronized (pendingDownloads) {
                            pendingDownloads.remove(cacheKey, docListeners);
                        }
                        postSuccess(fanoutCallback, result, false);
                    } else {
                        synchronized (pendingDownloads) {
                            pendingDownloads.remove(cacheKey, docListeners);
                        }
                        postFallback(fanoutCallback, "Remote response was not a direct PDF binary");
                    }
                } catch (Exception e) {
                    synchronized (pendingDownloads) {
                        pendingDownloads.remove(cacheKey, docListeners);
                    }
                    postFallback(fanoutCallback, e.getMessage() != null ? e.getMessage() : "Download error");
                } finally {
                    synchronized (pendingDownloads) {
                        pendingDownloads.remove(cacheKey, docListeners);
                    }
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException e) {
            synchronized (pendingDownloads) {
                pendingDownloads.remove(cacheKey);
            }
            postFallback(fanoutCallback, "Download executor unavailable");
        }
    }

    private final ConcurrentHashMap<String, Integer> cacheEpochs = new ConcurrentHashMap<>();

    private File downloadToCacheBlocking(String docId, String originalUrl, String primaryUrl, LoadCallback callback) {
        String safeId = sanitizeDocId(docId);
        int startEpoch;
        synchronized (cacheLock) {
            Integer existingEpoch = cacheEpochs.get(safeId);
            startEpoch = existingEpoch != null ? existingEpoch : 0;
        }
        File targetFile = new File(cacheDir, safeId + ".pdf");
        File tempFile;
        try {
            tempFile = File.createTempFile("nb_" + safeId + ".", ".tmp", cacheDir);
        } catch (IOException ignored) {
            tempFile = new File(cacheDir, "nb_" + safeId + "." + System.nanoTime() + ".tmp");
        }

        String driveId = extractGoogleDriveFileId(originalUrl);
        String[] candidates = driveId != null
                ? new String[]{
                        primaryUrl,
                        "https://drive.google.com/uc?export=download&id=" + driveId + "&confirm=t"
                }
                : new String[]{primaryUrl};

        try {
            for (String candidateUrl : candidates) {
                if (tryDownloadUrl(safeId, startEpoch, candidateUrl, tempFile, targetFile, driveId, callback)) {
                    return targetFile;
                }
            }
            return null;
        } finally {
            if (tempFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tempFile.delete();
            }
        }
    }

    private boolean tryDownloadUrl(
            String safeId,
            int expectedEpoch,
            String startUrl,
            File tempFile,
            File targetFile,
            String driveId,
            LoadCallback callback
    ) {
        HttpURLConnection conn = null;
        try {
            String currentUrl = startUrl;
            for (int redirectCount = 0; redirectCount < MAX_REDIRECTS; redirectCount++) {
                if (!isAllowedDownloadSourceUrl(currentUrl)) {
                    return false;
                }
                URL url = new URL(currentUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                conn.setReadTimeout(READ_TIMEOUT_MS);
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36");

                int status = conn.getResponseCode();
                if (status == HttpURLConnection.HTTP_MOVED_PERM
                        || status == HttpURLConnection.HTTP_MOVED_TEMP
                        || status == 303
                        || status == 307
                        || status == 308) {
                    String location = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (location == null || location.isEmpty()) return false;
                    String nextUrl = new URL(url, location).toString();
                    if (!isAllowedDownloadSourceUrl(nextUrl)) return false;
                    currentUrl = nextUrl;
                    continue;
                }

                if (status < 200 || status >= 300) {
                    conn.disconnect();
                    conn = null;
                    return false;
                }

                String contentType = conn.getContentType();
                long contentLength = conn.getContentLengthLong();

                // Read enough initial bytes to inspect PDF header reliably even if TLS fragments small reads
                try (InputStream rawIn = new BufferedInputStream(conn.getInputStream())) {
                    byte[] headerBuf = new byte[4096];
                    int firstRead = 0;
                    while (firstRead < 64) {
                        int nRead = rawIn.read(headerBuf, firstRead, headerBuf.length - firstRead);
                        if (nRead == -1) break;
                        firstRead += nRead;
                    }
                    if (firstRead <= 0) {
                        return false;
                    }

                    if (!containsPdfSignature(headerBuf, firstRead)) {
                        // Might be Google Drive confirmation HTML page
                        if (driveId != null && (contentType == null || contentType.toLowerCase(Locale.US).contains("html"))) {
                            ByteArrayOutputStream htmlOut = new ByteArrayOutputStream();
                            htmlOut.write(headerBuf, 0, firstRead);
                            byte[] restBuf = new byte[4096];
                            int r;
                            int totalHtml = firstRead;
                            while (totalHtml < 128 * 1024 && (r = rawIn.read(restBuf)) != -1) {
                                htmlOut.write(restBuf, 0, r);
                                totalHtml += r;
                            }
                            String html = htmlOut.toString(StandardCharsets.UTF_8.name());
                            String confirmUrl = extractDriveConfirmUrl(html, driveId);
                            if (confirmUrl != null && !confirmUrl.equals(currentUrl) && isAllowedDownloadSourceUrl(confirmUrl)) {
                                conn.disconnect();
                                conn = null;
                                currentUrl = confirmUrl;
                                continue;
                            }
                        }
                        return false;
                    }

                    // Verified PDF stream: write atomically to tempFile
                    if (tempFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        tempFile.delete();
                    }

                    try (FileOutputStream out = new FileOutputStream(tempFile)) {
                        out.write(headerBuf, 0, firstRead);
                        long totalWritten = firstRead;
                        int lastReportedPct = 0;

                        byte[] buf = new byte[16 * 1024];
                        int n;
                        long lastIndeterminateBytes = 0L;
                        while ((n = rawIn.read(buf)) != -1) {
                            totalWritten += n;
                            if (totalWritten > MAX_PDF_DOWNLOAD_BYTES) {
                                return false;
                            }
                            out.write(buf, 0, n);
                            if (contentLength > 0) {
                                int pct = (int) Math.min(99, (totalWritten * 100L) / contentLength);
                                if (pct - lastReportedPct >= 5) {
                                    lastReportedPct = pct;
                                    postProgress(callback, pct);
                                }
                            } else if (totalWritten - lastIndeterminateBytes >= 512L * 1024L) {
                                lastIndeterminateBytes = totalWritten;
                                int approxPct = Math.min(90, lastReportedPct + 5);
                                lastReportedPct = approxPct;
                                postProgress(callback, approxPct);
                            }
                        }
                        out.getFD().sync();
                        if (contentLength > 0 && totalWritten < contentLength) {
                            return false;
                        }
                    }

                    boolean stored = false;
                    synchronized (cacheLock) {
                        Integer curEpochObj = cacheEpochs.get(safeId);
                        int curEpoch = curEpochObj != null ? curEpochObj : 0;
                        if (curEpoch != expectedEpoch) {
                            return false;
                        }
                        if (tempFile.renameTo(targetFile)) {
                            //noinspection ResultOfMethodCallIgnored
                            targetFile.setLastModified(System.currentTimeMillis());
                            stored = true;
                        } else if (targetFile.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            targetFile.delete();
                            if (tempFile.renameTo(targetFile)) {
                                //noinspection ResultOfMethodCallIgnored
                                targetFile.setLastModified(System.currentTimeMillis());
                                stored = true;
                            }
                        }
                    }
                    if (stored) {
                        trimCacheIfNeeded();
                        postProgress(callback, 100);
                        return true;
                    }
                    return false;
                }
            }
            return false;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private String extractDriveConfirmUrl(String html, String driveId) {
        if (html == null || html.isEmpty()) return null;

        String confirm = null;
        String uuid = null;
        String authToken = null;

        Matcher inputMatcher = INPUT_TAG_PATTERN.matcher(html);
        while (inputMatcher.find()) {
            String attrs = inputMatcher.group(1);
            if (attrs == null) continue;
            Matcher nm = NAME_ATTR_PATTERN.matcher(attrs);
            Matcher vm = VALUE_ATTR_PATTERN.matcher(attrs);
            if (nm.find() && vm.find()) {
                String name = nm.group(1) != null ? nm.group(1) : nm.group(2);
                String val = vm.group(1) != null ? vm.group(1) : vm.group(2);
                if (name == null || val == null) continue;
                if ("confirm".equalsIgnoreCase(name)) {
                    confirm = val;
                } else if ("uuid".equalsIgnoreCase(name)) {
                    uuid = val;
                } else if ("at".equalsIgnoreCase(name)) {
                    authToken = val;
                }
            }
        }

        if (confirm == null) {
            Matcher cpm = CONFIRM_PARAM_PATTERN.matcher(html);
            if (cpm.find()) {
                confirm = cpm.group(1);
            }
        }

        boolean hasDownloadFormAction = html.contains("drive.usercontent.google.com/download")
                || html.contains("drive.google.com/uc");
        if ((uuid != null && !uuid.isEmpty()) || (confirm != null && !confirm.isEmpty()) || hasDownloadFormAction) {
            String resolvedConfirm = (confirm != null && !confirm.isEmpty()) ? confirm : "t";
            String url = "https://drive.usercontent.google.com/download?id=" + driveId
                    + "&export=download&confirm=" + Uri.encode(resolvedConfirm);
            if (uuid != null && !uuid.isEmpty()) {
                url += "&uuid=" + Uri.encode(uuid);
            }
            if (authToken != null && !authToken.isEmpty()) {
                url += "&at=" + Uri.encode(authToken);
            }
            return url;
        }
        return null;
    }

    public static boolean containsPdfSignature(byte[] buffer, int length) {
        if (buffer == null || length < 5 || startsWithHtmlTag(buffer)) return false;
        int limit = Math.min(length, 64) - 5;
        for (int i = 0; i <= limit; i++) {
            if (buffer[i] == 0x25 && buffer[i + 1] == 0x50 && buffer[i + 2] == 0x44
                    && buffer[i + 3] == 0x46 && buffer[i + 4] == 0x2D) {
                return true;
            }
        }
        return false;
    }

    private static boolean startsWithHtmlTag(byte[] buffer) {
        if (buffer == null || buffer.length == 0) return false;
        int idx = 0;
        if (buffer.length >= 3 && (buffer[0] & 0xFF) == 0xEF && (buffer[1] & 0xFF) == 0xBB && (buffer[2] & 0xFF) == 0xBF) {
            idx = 3;
        }
        int maxScan = Math.min(buffer.length, 64);
        while (idx < maxScan && (buffer[idx] == ' ' || buffer[idx] == '\t' || buffer[idx] == '\r' || buffer[idx] == '\n')) {
            idx++;
        }
        if (idx >= maxScan) return false;
        String head = new String(buffer, idx, Math.min(buffer.length - idx, 16), StandardCharsets.US_ASCII).toLowerCase(Locale.US);
        return head.startsWith("<!doctype") || head.startsWith("<html") || head.startsWith("<head") || head.startsWith("<title");
    }

    public static boolean hasPdfHeader(File file) {
        if (file == null || !file.exists() || file.length() < 5) return false;
        byte[] buf = new byte[1024];
        try (FileInputStream in = new FileInputStream(file)) {
            int read = in.read(buf);
            return read >= 4 && containsPdfSignature(buf, read);
        } catch (IOException e) {
            return false;
        }
    }

    /**
     * Exports an offline-cached PDF directly into the device's Downloads folder without any network request.
     */
    public boolean copyCachedToDownloads(String docId, String desiredFileName) {
        final InputStream cachedIn;
        synchronized (cacheLock) {
            File cached = getCachedFile(docId);
            if (!cached.exists() || !hasPdfHeader(cached)) {
                return false;
            }
            try {
                cachedIn = new FileInputStream(cached);
            } catch (IOException e) {
                return false;
            }
        }

        String safeName = sanitizeDownloadFilename(desiredFileName);

        try (InputStream in = cachedIn) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = appContext.getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                values.put(MediaStore.Downloads.MIME_TYPE, "application/pdf");
                values.put(MediaStore.Downloads.IS_PENDING, 1);

                Uri itemUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (itemUri == null) return false;

                try (OutputStream out = resolver.openOutputStream(itemUri)) {
                    if (out == null) {
                        resolver.delete(itemUri, null, null);
                        return false;
                    }
                    byte[] buf = new byte[16 * 1024];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        out.write(buf, 0, n);
                    }
                    out.flush();
                    values.clear();
                    values.put(MediaStore.Downloads.IS_PENDING, 0);
                    resolver.update(itemUri, values, null, null);
                    return true;
                } catch (Exception e) {
                    try {
                        resolver.delete(itemUri, null, null);
                    } catch (Exception ignored) {}
                    return false;
                }
            } else {
                File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (!downloadsDir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    downloadsDir.mkdirs();
                }
                File dest = resolveUniqueDownloadsFile(downloadsDir, safeName);
                try (OutputStream out = new FileOutputStream(dest)) {
                    byte[] buf = new byte[16 * 1024];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        out.write(buf, 0, n);
                    }
                    out.flush();
                    MediaScannerConnection.scanFile(appContext, new String[]{dest.getAbsolutePath()}, new String[]{"application/pdf"}, null);
                    return true;
                } catch (Exception e) {
                    if (dest.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        dest.delete();
                    }
                    return false;
                }
            }
        } catch (IOException e) {
            return false;
        }
    }

    public interface DownloadToDownloadsCallback {
        void onComplete(boolean success, String savedFilename, String error);
    }

    private static String extractHeaderFilename(String contentDisposition) {
        if (contentDisposition == null || contentDisposition.trim().isEmpty()) return null;
        try {
            Matcher star = Pattern.compile("filename\\*\\s*=\\s*(?:UTF-8''|[^']*')([^;\\r\\n]+)", Pattern.CASE_INSENSITIVE)
                    .matcher(contentDisposition);
            if (star.find()) {
                String decoded = java.net.URLDecoder.decode(star.group(1).trim(), "UTF-8");
                if (!decoded.isEmpty()) return decoded;
            }
            Matcher quoted = Pattern.compile("filename\\s*=\\s*\"([^\"]+)\"", Pattern.CASE_INSENSITIVE)
                    .matcher(contentDisposition);
            if (quoted.find()) {
                String val = quoted.group(1).trim();
                if (!val.isEmpty()) return val;
            }
            Matcher unquoted = Pattern.compile("filename\\s*=\\s*([^;\\r\\n]+)", Pattern.CASE_INSENSITIVE)
                    .matcher(contentDisposition);
            if (unquoted.find()) {
                String val = unquoted.group(1).trim();
                if (!val.isEmpty()) return val;
            }
        } catch (Exception ignored) {}
        return null;
    }

    /**
     * Streams a Google Drive file directly into Downloads, resolving virus-scan interstitial confirmation forms
     * so large files (>100 MB) never download as broken HTML warning pages.
     */
    public void downloadVerifiedDriveFileToDownloadsAsync(
            String rawUrl,
            String desiredFileName,
            String mimeType,
            DownloadToDownloadsCallback callback
    ) {
        String resolvedUrl = resolveDirectDownloadUrl(rawUrl);
        if (resolvedUrl == null || !isAllowedDownloadSourceUrl(resolvedUrl)) {
            if (callback != null) mainHandler.post(() -> callback.onComplete(false, null, "Blocked untrusted download URL"));
            return;
        }
        String driveId = extractGoogleDriveFileId(rawUrl);
        if (downloadExecutor.isShutdown()) {
            if (callback != null) mainHandler.post(() -> callback.onComplete(false, null, "Downloader unavailable"));
            return;
        }

        try {
            downloadExecutor.execute(() -> {
                File tempDl = null;
                boolean ok = false;
                String initialDesiredName = desiredFileName;
                if ((initialDesiredName == null || !initialDesiredName.contains("."))
                        && resolvedUrl != null) {
                    if (resolvedUrl.contains("export?format=xlsx")) {
                        initialDesiredName = (initialDesiredName != null && !initialDesiredName.isEmpty() ? initialDesiredName : "Spreadsheet") + ".xlsx";
                    } else if (resolvedUrl.contains("export?format=pptx")) {
                        initialDesiredName = (initialDesiredName != null && !initialDesiredName.isEmpty() ? initialDesiredName : "Presentation") + ".pptx";
                    } else if (resolvedUrl.contains("export?format=pdf")) {
                        initialDesiredName = (initialDesiredName != null && !initialDesiredName.isEmpty() ? initialDesiredName : "Document") + ".pdf";
                    }
                }
                String savedName = sanitizeDownloadFilename(initialDesiredName, mimeType);
                try {
                    tempDl = File.createTempFile("dl_", ".tmp", cacheDir);
                    String[] candidates = driveId != null
                            ? new String[]{
                                    resolvedUrl,
                                    "https://drive.google.com/uc?export=download&id=" + driveId + "&confirm=t"
                            }
                            : new String[]{resolvedUrl};

                    outerLoop:
                    for (String startUrl : candidates) {
                        String currentUrl = startUrl;
                        HttpURLConnection conn = null;
                        for (int redirectCount = 0; redirectCount < MAX_REDIRECTS; redirectCount++) {
                            if (!isAllowedDownloadSourceUrl(currentUrl)) break;
                            try {
                                URL url = new URL(currentUrl);
                                conn = (HttpURLConnection) url.openConnection();
                                conn.setInstanceFollowRedirects(false);
                                conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                                conn.setReadTimeout(READ_TIMEOUT_MS);
                                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36");

                                int status = conn.getResponseCode();
                                if (status == HttpURLConnection.HTTP_MOVED_PERM
                                        || status == HttpURLConnection.HTTP_MOVED_TEMP
                                        || status == 303 || status == 307 || status == 308) {
                                    String location = conn.getHeaderField("Location");
                                    conn.disconnect();
                                    conn = null;
                                    if (location == null || location.isEmpty()) break;
                                    String nextUrl = new URL(url, location).toString();
                                    if (!isAllowedDownloadSourceUrl(nextUrl)) break;
                                    currentUrl = nextUrl;
                                    continue;
                                }
                                if (status < 200 || status >= 300) {
                                    conn.disconnect();
                                    conn = null;
                                    break;
                                }

                                String contentType = conn.getContentType();
                                String headerFileName = extractHeaderFilename(conn.getHeaderField("Content-Disposition"));
                                String effectiveDesiredName = (headerFileName != null && !headerFileName.isEmpty())
                                        ? headerFileName
                                        : initialDesiredName;
                                boolean isPlaceholderDesiredName = effectiveDesiredName == null
                                        || effectiveDesiredName.equalsIgnoreCase("uc.pdf")
                                        || effectiveDesiredName.equalsIgnoreCase("uc.html")
                                        || effectiveDesiredName.equalsIgnoreCase("uc.bin")
                                        || effectiveDesiredName.equalsIgnoreCase("downloadfile.bin")
                                        || effectiveDesiredName.equalsIgnoreCase("NoteBase_Document.pdf");
                                long contentLength = conn.getContentLengthLong();
                                String fallbackMimeForFile = inferMimeFromFilename(effectiveDesiredName, mimeType);
                                String resolvedMime = (contentType != null && !contentType.trim().isEmpty())
                                        ? contentType.split(";")[0].trim()
                                        : fallbackMimeForFile;
                                if ("application/octet-stream".equalsIgnoreCase(resolvedMime)) {
                                    resolvedMime = fallbackMimeForFile;
                                }
                                String lowerResolvedInit = resolvedMime.toLowerCase(Locale.US);
                                String lowerEffName = effectiveDesiredName != null ? effectiveDesiredName.toLowerCase(Locale.US) : "";
                                boolean allowTextPrefixes = lowerResolvedInit.startsWith("text/")
                                        || lowerEffName.endsWith(".txt")
                                        || lowerEffName.endsWith(".csv");

                                try (InputStream rawIn = new BufferedInputStream(conn.getInputStream())) {
                                    byte[] headerBuf = new byte[4096];
                                    int firstRead = 0;
                                    while (firstRead < 64) {
                                        int nRead = rawIn.read(headerBuf, firstRead, headerBuf.length - firstRead);
                                        if (nRead == -1) break;
                                        firstRead += nRead;
                                    }
                                    if (firstRead <= 0) break;
                                    byte[] headerSlice = Arrays.copyOf(headerBuf, firstRead);
                                    if (hasBlockedExecutableMagic(headerSlice, allowTextPrefixes)) {
                                        break;
                                    }

                                    boolean looksHtml = (contentType != null && contentType.toLowerCase(Locale.US).contains("html"))
                                            || startsWithHtmlTag(headerSlice);
                                    if (looksHtml) {
                                        ByteArrayOutputStream htmlOut = new ByteArrayOutputStream();
                                        htmlOut.write(headerBuf, 0, firstRead);
                                        byte[] restBuf = new byte[8192];
                                        int r;
                                        int totalHtml = firstRead;
                                        boolean truncatedAtProbeCap = false;
                                        while ((r = rawIn.read(restBuf)) != -1) {
                                            htmlOut.write(restBuf, 0, r);
                                            totalHtml += r;
                                            if (totalHtml >= 256 * 1024) {
                                                truncatedAtProbeCap = true;
                                                break;
                                            }
                                        }
                                        String html = htmlOut.toString(StandardCharsets.UTF_8.name());
                                        if (driveId != null) {
                                            String confirmUrl = extractDriveConfirmUrl(html, driveId);
                                            if (confirmUrl != null && !confirmUrl.equals(currentUrl) && isAllowedDownloadSourceUrl(confirmUrl)) {
                                                conn.disconnect();
                                                conn = null;
                                                currentUrl = confirmUrl;
                                                continue;
                                            }
                                        }
                                        String lowerHtml = html.toLowerCase(Locale.US);
                                        boolean isDriveInterstitial = lowerHtml.contains("virus scan warning")
                                                || lowerHtml.contains("servicelogin")
                                                || lowerHtml.contains("sign in - google accounts")
                                                || lowerHtml.contains("accounts.google.com")
                                                || lowerHtml.contains("drive.google.com/uc")
                                                || lowerHtml.contains("quota exceeded")
                                                || lowerHtml.contains("too many users have viewed or downloaded")
                                                || lowerHtml.contains("you need access")
                                                || lowerHtml.contains("request access")
                                                || lowerHtml.contains("file you have requested does not exist")
                                                || lowerHtml.contains("google drive - ")
                                                || lowerHtml.contains("drive.usercontent.google.com/download");
                                        String headerLower = headerFileName != null ? headerFileName.toLowerCase(Locale.US) : "";
                                        String desiredLower = effectiveDesiredName != null ? effectiveDesiredName.toLowerCase(Locale.US) : "";
                                        String origMimeLower = mimeType != null ? mimeType.toLowerCase(Locale.US) : "";
                                        boolean headerExplicitHtml = headerLower.endsWith(".html") || headerLower.endsWith(".htm");
                                        boolean headerExplicitNonHtml = !headerExplicitHtml && (
                                                headerLower.endsWith(".pdf")
                                                        || headerLower.endsWith(".png")
                                                        || headerLower.endsWith(".jpg")
                                                        || headerLower.endsWith(".jpeg")
                                                        || headerLower.endsWith(".webp")
                                                        || headerLower.endsWith(".gif")
                                                        || headerLower.endsWith(".pptx")
                                                        || headerLower.endsWith(".ppt")
                                                        || headerLower.endsWith(".docx")
                                                        || headerLower.endsWith(".doc")
                                                        || headerLower.endsWith(".xlsx")
                                                        || headerLower.endsWith(".xls")
                                                        || headerLower.endsWith(".csv")
                                                        || headerLower.endsWith(".txt")
                                        );
                                        boolean expectsStructuredOrImage = origMimeLower.startsWith("image/")
                                                || origMimeLower.contains("presentation")
                                                || origMimeLower.contains("powerpoint")
                                                || origMimeLower.contains("wordprocessingml")
                                                || origMimeLower.contains("msword")
                                                || origMimeLower.contains("spreadsheet")
                                                || origMimeLower.contains("excel")
                                                || origMimeLower.contains("csv")
                                                || origMimeLower.equals("text/plain")
                                                || (!isPlaceholderDesiredName && (
                                                        desiredLower.endsWith(".png")
                                                        || desiredLower.endsWith(".jpg")
                                                        || desiredLower.endsWith(".jpeg")
                                                        || desiredLower.endsWith(".webp")
                                                        || desiredLower.endsWith(".gif")
                                                        || desiredLower.endsWith(".pptx")
                                                        || desiredLower.endsWith(".ppt")
                                                        || desiredLower.endsWith(".docx")
                                                        || desiredLower.endsWith(".doc")
                                                        || desiredLower.endsWith(".xlsx")
                                                        || desiredLower.endsWith(".xls")
                                                        || desiredLower.endsWith(".csv")
                                                        || desiredLower.endsWith(".txt")
                                                ));
                                        boolean expectsNonHtml = headerExplicitNonHtml || expectsStructuredOrImage;
                                        if (isDriveInterstitial || expectsNonHtml) {
                                            break;
                                        }

                                        String htmlBaseName = isPlaceholderDesiredName
                                                ? "NoteBase_Document.html"
                                                : (desiredLower.endsWith(".pdf") ? effectiveDesiredName.substring(0, effectiveDesiredName.length() - 4) + ".html" : effectiveDesiredName);
                                        savedName = sanitizeDownloadFilename(htmlBaseName, "text/html");
                                        if (!truncatedAtProbeCap) {
                                            if (contentLength > 0 && totalHtml < contentLength) {
                                                break;
                                            }
                                            ok = saveBytesToDownloads(htmlOut.toByteArray(), savedName, "text/html");
                                        } else {
                                            long totalHtmlWritten = totalHtml;
                                            try (FileOutputStream out = new FileOutputStream(tempDl)) {
                                                out.write(htmlOut.toByteArray());
                                                byte[] streamBuf = new byte[16 * 1024];
                                                int sr;
                                                while ((sr = rawIn.read(streamBuf)) != -1) {
                                                    out.write(streamBuf, 0, sr);
                                                    totalHtmlWritten += sr;
                                                }
                                                out.flush();
                                            }
                                            if (contentLength > 0 && totalHtmlWritten < contentLength) {
                                                break;
                                            }
                                            ok = exportTempFileToDownloads(tempDl, savedName, "text/html");
                                        }
                                        if (ok) break outerLoop;
                                        break;
                                    }

                                    long totalWritten = firstRead;
                                    try (FileOutputStream out = new FileOutputStream(tempDl)) {
                                        out.write(headerBuf, 0, firstRead);
                                        byte[] buf = new byte[16 * 1024];
                                        int n;
                                        while ((n = rawIn.read(buf)) != -1) {
                                            out.write(buf, 0, n);
                                            totalWritten += n;
                                        }
                                        out.flush();
                                    }
                                    if (contentLength > 0 && totalWritten < contentLength) {
                                        break;
                                    }
                                    if (hasDangerousPackageInFile(tempDl, headerSlice)) {
                                        break;
                                    }
                                    String targetNameForMime = effectiveDesiredName;
                                    String lowerResolved = resolvedMime.toLowerCase(Locale.US);
                                    if (targetNameForMime != null && !lowerResolved.contains("html")) {
                                        String lowerDesired = targetNameForMime.toLowerCase(Locale.US);
                                        if (lowerDesired.endsWith(".html")) {
                                            targetNameForMime = targetNameForMime.substring(0, targetNameForMime.length() - 5);
                                        } else if (lowerDesired.endsWith(".htm")) {
                                            targetNameForMime = targetNameForMime.substring(0, targetNameForMime.length() - 4);
                                        } else if (lowerDesired.endsWith(".pdf")
                                                && !lowerResolved.contains("pdf")
                                                && !"application/octet-stream".equals(lowerResolved)
                                                && !".pdf".equals(inferExtensionFromMime(resolvedMime))) {
                                            targetNameForMime = targetNameForMime.substring(0, targetNameForMime.length() - 4);
                                        }
                                    }
                                    savedName = sanitizeDownloadFilename(targetNameForMime, resolvedMime);
                                    ok = exportTempFileToDownloads(tempDl, savedName, resolvedMime);
                                }
                                if (ok) break outerLoop;
                                break;
                            } finally {
                                if (conn != null) conn.disconnect();
                            }
                        }
                    }
                } catch (Exception ignored) {
                } finally {
                    if (tempDl != null && tempDl.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        tempDl.delete();
                    }
                }
                final boolean finalOk = ok;
                final String finalName = savedName;
                if (callback != null) {
                    mainHandler.post(() -> callback.onComplete(finalOk, finalName, finalOk ? null : "Download failed"));
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException e) {
            if (callback != null) mainHandler.post(() -> callback.onComplete(false, null, "Downloader busy"));
        }
    }

    private boolean exportTempFileToDownloads(File srcFile, String safeName, String resolvedMime) {
        if (!srcFile.exists() || srcFile.length() == 0) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = appContext.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
            values.put(MediaStore.Downloads.MIME_TYPE, resolvedMime);
            values.put(MediaStore.Downloads.IS_PENDING, 1);

            Uri itemUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (itemUri == null) return false;

            try (InputStream in = new FileInputStream(srcFile);
                 OutputStream out = resolver.openOutputStream(itemUri)) {
                if (out == null) {
                    resolver.delete(itemUri, null, null);
                    return false;
                }
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
                out.flush();
                values.clear();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                resolver.update(itemUri, values, null, null);
                return true;
            } catch (Exception e) {
                try {
                    resolver.delete(itemUri, null, null);
                } catch (Exception ignored) {}
                return false;
            }
        } else {
            File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            if (!downloadsDir.exists()) {
                //noinspection ResultOfMethodCallIgnored
                downloadsDir.mkdirs();
            }
            File dest = resolveUniqueDownloadsFile(downloadsDir, safeName);
            try (InputStream in = new FileInputStream(srcFile);
                 OutputStream out = new FileOutputStream(dest)) {
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
                out.flush();
                MediaScannerConnection.scanFile(appContext, new String[]{dest.getAbsolutePath()}, new String[]{resolvedMime}, null);
                return true;
            } catch (Exception e) {
                if (dest.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    dest.delete();
                }
                return false;
            }
        }
    }

    /**
     * Exports arbitrary offline-cached bytes (Image/HTML/PDF) directly into the device's Downloads folder.
     */
    public boolean saveBytesToDownloads(byte[] data, String desiredFileName, String mimeType) {
        if (data == null || data.length == 0) {
            return false;
        }

        String safeName = sanitizeDownloadFilename(desiredFileName, mimeType);
        String resolvedMime = (mimeType != null && !mimeType.trim().isEmpty())
                ? mimeType.split(";")[0].trim()
                : "application/octet-stream";
        String lowerMime = resolvedMime.toLowerCase(Locale.US);
        boolean isPlainText = "text/plain".equals(lowerMime) || "text/csv".equals(lowerMime);
        if (!isSafeBytesForDownload(data, isPlainText)) {
            return false;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = appContext.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
            values.put(MediaStore.Downloads.MIME_TYPE, resolvedMime);
            values.put(MediaStore.Downloads.IS_PENDING, 1);

            Uri itemUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (itemUri == null) return false;

            try (OutputStream out = resolver.openOutputStream(itemUri)) {
                if (out == null) {
                    resolver.delete(itemUri, null, null);
                    return false;
                }
                out.write(data);
                out.flush();
                values.clear();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                resolver.update(itemUri, values, null, null);
                return true;
            } catch (Exception e) {
                try {
                    resolver.delete(itemUri, null, null);
                } catch (Exception ignored) {}
                return false;
            }
        } else {
            File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            if (!downloadsDir.exists()) {
                //noinspection ResultOfMethodCallIgnored
                downloadsDir.mkdirs();
            }
            File dest = resolveUniqueDownloadsFile(downloadsDir, safeName);
            try (OutputStream out = new FileOutputStream(dest)) {
                out.write(data);
                out.flush();
                MediaScannerConnection.scanFile(appContext, new String[]{dest.getAbsolutePath()}, new String[]{resolvedMime}, null);
                return true;
            } catch (Exception e) {
                if (dest.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    dest.delete();
                }
                return false;
            }
        }
    }

    private static File resolveUniqueDownloadsFile(File downloadsDir, String safeName) {
        File candidate = new File(downloadsDir, safeName);
        if (!candidate.exists()) return candidate;
        int dot = safeName.lastIndexOf('.');
        String base = dot > 0 ? safeName.substring(0, dot) : safeName;
        String ext = dot > 0 ? safeName.substring(dot) : "";
        for (int i = 1; i <= 999; i++) {
            File next = new File(downloadsDir, base + " (" + i + ")" + ext);
            if (!next.exists()) return next;
        }
        return new File(downloadsDir, base + "_" + System.currentTimeMillis() + ext);
    }

    public static String sanitizeDownloadFilename(String rawName) {
        return sanitizeDownloadFilename(rawName, null);
    }

    public static String sanitizeDownloadFilename(String rawName, String mimeType) {
        String name = (rawName == null || rawName.trim().isEmpty()) ? "NoteBase_Document" : rawName.trim();
        name = name.replaceAll("[\\x00-\\x1F\\x7F]", "");
        name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
        name = name.replaceFirst("^\\.+", "");
        if (name.trim().isEmpty()) {
            name = "NoteBase_Document";
        }
        if (name.length() > 120) {
            int dot = name.lastIndexOf('.');
            String extPart = (dot > 0 && dot >= name.length() - 6) ? name.substring(dot) : "";
            String basePart = !extPart.isEmpty() ? name.substring(0, dot) : name;
            int maxBaseLen = Math.min(basePart.length(), Math.max(1, 120 - extPart.length()));
            name = basePart.substring(0, maxBaseLen) + extPart;
        }
        String lower = name.toLowerCase(Locale.US);
        if (lower.endsWith(".apk")) {
            name = name.substring(0, name.length() - 4);
            lower = name.toLowerCase(Locale.US);
        }
        boolean hasKnownExt = lower.endsWith(".pdf")
                || lower.endsWith(".png")
                || lower.endsWith(".jpg")
                || lower.endsWith(".jpeg")
                || lower.endsWith(".webp")
                || lower.endsWith(".gif")
                || lower.endsWith(".html")
                || lower.endsWith(".htm")
                || lower.endsWith(".pptx")
                || lower.endsWith(".ppt")
                || lower.endsWith(".docx")
                || lower.endsWith(".doc")
                || lower.endsWith(".xlsx")
                || lower.endsWith(".xls")
                || lower.endsWith(".csv")
                || lower.endsWith(".txt")
                || lower.endsWith(".zip");
        if (!hasKnownExt) {
            String ext = inferExtensionFromMime(mimeType);
            if (lower.endsWith(".bin") && name.length() > 4) {
                name = name.substring(0, name.length() - 4);
            }
            name = name + ext;
        }
        return name;
    }

    private static String inferExtensionFromMime(String mimeType) {
        if (mimeType == null) return ".pdf";
        String m = mimeType.split(";")[0].trim().toLowerCase(Locale.US);
        if ("image/png".equals(m)) return ".png";
        if ("image/jpeg".equals(m) || "image/jpg".equals(m)) return ".jpg";
        if ("image/webp".equals(m)) return ".webp";
        if ("image/gif".equals(m)) return ".gif";
        if ("text/html".equals(m) || "application/xhtml+xml".equals(m)) return ".html";
        if ("application/vnd.openxmlformats-officedocument.presentationml.presentation".equals(m)) return ".pptx";
        if ("application/vnd.ms-powerpoint".equals(m)) return ".ppt";
        if ("application/vnd.openxmlformats-officedocument.wordprocessingml.document".equals(m)) return ".docx";
        if ("application/msword".equals(m)) return ".doc";
        if ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet".equals(m)) return ".xlsx";
        if ("application/vnd.ms-excel".equals(m)) return ".xls";
        if ("text/csv".equals(m) || "application/csv".equals(m) || "text/x-csv".equals(m)) return ".csv";
        if ("text/plain".equals(m)) return ".txt";
        if ("application/zip".equals(m) || "application/x-zip-compressed".equals(m)) return ".zip";
        return ".pdf";
    }

    private static String inferMimeFromFilename(String filename, String explicitFallback) {
        if (filename != null) {
            String lower = filename.trim().toLowerCase(Locale.US);
            if (lower.endsWith(".png")) return "image/png";
            if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
            if (lower.endsWith(".webp")) return "image/webp";
            if (lower.endsWith(".gif")) return "image/gif";
            if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
            if (lower.endsWith(".pptx")) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
            if (lower.endsWith(".ppt")) return "application/vnd.ms-powerpoint";
            if (lower.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            if (lower.endsWith(".doc")) return "application/msword";
            if (lower.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
            if (lower.endsWith(".xls")) return "application/vnd.ms-excel";
            if (lower.endsWith(".csv")) return "text/csv";
            if (lower.endsWith(".txt")) return "text/plain";
            if (lower.endsWith(".zip")) return "application/zip";
            if (lower.endsWith(".pdf")) return "application/pdf";
        }
        if (explicitFallback != null && !explicitFallback.trim().isEmpty()) {
            return explicitFallback.split(";")[0].trim();
        }
        return "application/pdf";
    }

    public static boolean isSafeBytesForDownload(byte[] bytes, boolean allowTextPrefixes) {
        if (bytes == null || bytes.length == 0) return false;
        return !hasBlockedExecutableMagic(bytes, allowTextPrefixes) && !hasDangerousPackageInBytes(bytes);
    }

    private static boolean hasBlockedExecutableMagic(byte[] bytes) {
        return hasBlockedExecutableMagic(bytes, false);
    }

    private static boolean hasBlockedExecutableMagic(byte[] bytes, boolean allowTextPrefixes) {
        if (bytes == null || bytes.length < 2) return false;
        if (!allowTextPrefixes && bytes[0] == 0x4D && bytes[1] == 0x5A) return true; // MZ PE/EXE
        if (bytes[0] == 0x4D && bytes[1] == 0x5A && bytes.length >= 64) {
            int peOffset = (bytes[0x3C] & 0xFF)
                    | ((bytes[0x3D] & 0xFF) << 8)
                    | ((bytes[0x3E] & 0xFF) << 16)
                    | ((bytes[0x3F] & 0xFF) << 24);
            if (peOffset >= 0 && peOffset <= bytes.length - 4
                    && bytes[peOffset] == 'P' && bytes[peOffset + 1] == 'E'
                    && bytes[peOffset + 2] == 0 && bytes[peOffset + 3] == 0) {
                return true;
            }
        }
        if (bytes.length >= 4 && bytes[0] == 0x7F && bytes[1] == 0x45 && bytes[2] == 0x4C && bytes[3] == 0x46) return true; // ELF
        if (bytes.length >= 4 && bytes[0] == 0x52 && bytes[1] == 0x61 && bytes[2] == 0x72 && bytes[3] == 0x21) return true; // Rar!
        if (bytes.length >= 6 && bytes[0] == 0x37 && bytes[1] == 0x7A && bytes[2] == (byte) 0xBC
                && bytes[3] == (byte) 0xAF && bytes[4] == 0x27 && bytes[5] == 0x1C) return true; // 7z
        if (bytes.length >= 4 && (((bytes[0] & 0xFF) == 0xFE && (bytes[1] & 0xFF) == 0xED && (bytes[2] & 0xFF) == 0xFA
                && ((bytes[3] & 0xFF) == 0xCE || (bytes[3] & 0xFF) == 0xCF))
                || (((bytes[0] & 0xFF) == 0xCE || (bytes[0] & 0xFF) == 0xCF) && (bytes[1] & 0xFF) == 0xFA
                && (bytes[2] & 0xFF) == 0xED && (bytes[3] & 0xFF) == 0xFE))) return true; // Mach-O
        if (!allowTextPrefixes && bytes.length >= 3 && bytes[0] == '#' && bytes[1] == '!' && bytes[2] == '/') return true;
        return false;
    }

    private static boolean isDangerousZipEntryName(String rawName) {
        if (rawName == null) return false;
        String entry = rawName.replace('\\', '/').toLowerCase(Locale.US);
        return entry.contains("vbaproject.bin")
                || entry.contains("vbadata.xml")
                || entry.contains("activex/")
                || "classes.dex".equals(entry)
                || entry.endsWith("/classes.dex")
                || "androidmanifest.xml".equals(entry)
                || entry.startsWith("meta-inf/")
                || entry.matches(".*\\.(?:exe|dll|msi|msp|apk|jar|bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|scr|com|sh|bash|elf|lnk|hta|reg|pif|cpl)$");
    }

    private static boolean hasDangerousZipStream(InputStream stream) {
        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(stream))) {
            ZipEntry entry;
            int count = 0;
            while ((entry = zis.getNextEntry()) != null) {
                count++;
                if (count > 3000) {
                    return true;
                }
                if (isDangerousZipEntryName(entry.getName())) {
                    return true;
                }
            }
            return false;
        } catch (Exception ignored) {
            return true;
        }
    }

    private static int readLe16(byte[] buf, int off) {
        return (buf[off] & 0xFF) | ((buf[off + 1] & 0xFF) << 8);
    }

    private static long readLe32Unsigned(byte[] buf, int off) {
        return ((long) (buf[off] & 0xFF))
                | (((long) (buf[off + 1] & 0xFF)) << 8)
                | (((long) (buf[off + 2] & 0xFF)) << 16)
                | (((long) (buf[off + 3] & 0xFF)) << 24);
    }

    private static boolean hasDangerousOle2File(File file) {
        try (java.io.RandomAccessFile raf = new java.io.RandomAccessFile(file, "r")) {
            long fileLen = raf.length();
            if (fileLen < 512) return true;
            byte[] hdr = new byte[512];
            raf.readFully(hdr);
            int sectorShift = readLe16(hdr, 30);
            if (sectorShift < 9 || sectorShift > 12) return true;
            int sectorSize = 1 << sectorShift;
            int numFatSectors = (int) readLe32Unsigned(hdr, 44);
            long firstDirSector = readLe32Unsigned(hdr, 48);
            if (numFatSectors <= 0 || numFatSectors > 4096) return true;

            int entriesPerFatSector = sectorSize / 4;
            int maxFatInts = Math.min(numFatSectors, 256) * entriesPerFatSector;
            long[] fat = new long[maxFatInts];
            int fatIdx = 0;
            byte[] secBuf = new byte[sectorSize];
            int difatInHdr = Math.min(numFatSectors, 109);
            for (int i = 0; i < difatInHdr && fatIdx < fat.length; i++) {
                long fatSec = readLe32Unsigned(hdr, 76 + i * 4);
                long off = (fatSec + 1L) * sectorSize;
                if (off < 512 || off + sectorSize > fileLen) break;
                raf.seek(off);
                raf.readFully(secBuf);
                for (int k = 0; k + 4 <= sectorSize && fatIdx < fat.length; k += 4) {
                    fat[fatIdx++] = readLe32Unsigned(secBuf, k);
                }
            }

            long curSec = firstDirSector;
            int visited = 0;
            byte[] dirEntryBuf = new byte[128];
            while (curSec < 0xFFFFFFFAL && visited < 64) {
                visited++;
                long secOff = (curSec + 1L) * sectorSize;
                if (secOff < 512 || secOff + sectorSize > fileLen) break;
                raf.seek(secOff);
                raf.readFully(secBuf);
                for (int eOff = 0; eOff + 128 <= sectorSize; eOff += 128) {
                    byte typeFlag = secBuf[eOff + 66];
                    if (typeFlag == 0) continue;
                    int nameByteLen = readLe16(secBuf, eOff + 64);
                    if (nameByteLen >= 2 && nameByteLen <= 64) {
                        System.arraycopy(secBuf, eOff, dirEntryBuf, 0, Math.min(64, nameByteLen));
                        String name = new String(dirEntryBuf, 0, Math.max(0, nameByteLen - 2), StandardCharsets.UTF_16LE)
                                .replace("\0", "")
                                .toLowerCase(Locale.US);
                        if ("_vba_project_cur".equals(name)
                                || "vba".equals(name)
                                || "macros".equals(name)
                                || name.contains("installexecutesequence")
                                || name.contains("adminexecutesequence")
                                || name.contains("windows installer")) {
                            return true;
                        }
                    }
                }
                if (curSec >= fatIdx) break;
                curSec = fat[(int) curSec];
            }
            return false;
        } catch (Exception ignored) {
            return true;
        }
    }

    private static boolean containsUtf16LeAscii(byte[] bytes, String tokenLower) {
        if (bytes == null || tokenLower == null || bytes.length < tokenLower.length() * 2) return false;
        String decoded = new String(bytes, StandardCharsets.UTF_16LE).toLowerCase(Locale.US);
        return decoded.contains(tokenLower);
    }

    private static boolean hasDangerousOle2Bytes(byte[] bytes) {
        return containsUtf16LeAscii(bytes, "_vba_project_cur")
                || containsUtf16LeAscii(bytes, "installexecutesequence")
                || containsUtf16LeAscii(bytes, "adminexecutesequence")
                || containsUtf16LeAscii(bytes, "windows installer");
    }

    private static boolean hasDangerousPackageInBytes(byte[] bytes) {
        if (bytes == null || bytes.length < 8) return false;
        if (bytes[0] == 0x50 && bytes[1] == 0x4B && bytes[2] == 0x03 && bytes[3] == 0x04) {
            return hasDangerousZipStream(new ByteArrayInputStream(bytes));
        }
        if ((bytes[0] & 0xFF) == 0xD0 && (bytes[1] & 0xFF) == 0xCF && bytes[2] == 0x11 && (bytes[3] & 0xFF) == 0xE0) {
            return hasDangerousOle2Bytes(bytes);
        }
        return false;
    }

    private static boolean hasDangerousPackageInFile(File file, byte[] headBytes) {
        if (file == null || !file.exists() || headBytes == null || headBytes.length < 4) return false;
        if (headBytes[0] == 0x50 && headBytes[1] == 0x4B && headBytes[2] == 0x03 && headBytes[3] == 0x04) {
            // ZipFile reads only the Central Directory in milliseconds regardless of archive size
            try (ZipFile zf = new ZipFile(file)) {
                Enumeration<? extends ZipEntry> entries = zf.entries();
                int count = 0;
                while (entries.hasMoreElements()) {
                    count++;
                    if (count > 10000) {
                        return true;
                    }
                    ZipEntry entry = entries.nextElement();
                    if (isDangerousZipEntryName(entry.getName())) {
                        return true;
                    }
                }
                return false;
            } catch (Exception ignored) {
                try (FileInputStream fis = new FileInputStream(file)) {
                    return hasDangerousZipStream(fis);
                } catch (Exception ignored2) {
                    return true;
                }
            }
        }
        if ((headBytes[0] & 0xFF) == 0xD0 && (headBytes[1] & 0xFF) == 0xCF
                && headBytes[2] == 0x11 && (headBytes[3] & 0xFF) == 0xE0) {
            return hasDangerousOle2File(file);
        }
        return false;
    }

    /**
     * Fetches an image/HTML asset directly from Google Drive (never via Vercel) for in-app rendering & offline cache.
     */
    public void fetchDirectAssetAsync(String rawUrl, int maxBytes, DirectAssetCallback callback) {
        if (callback == null) return;
        String resolvedUrl = resolveDirectDownloadUrl(rawUrl);
        if (resolvedUrl == null || resolvedUrl.isEmpty()) {
            mainHandler.post(() -> callback.onError("Invalid source URL"));
            return;
        }
        String driveId = extractGoogleDriveFileId(rawUrl);
        if (driveId == null && !isAllowedDownloadSourceUrl(resolvedUrl)) {
            mainHandler.post(() -> callback.onError("Blocked untrusted source host"));
            return;
        }

        if (downloadExecutor.isShutdown()) {
            mainHandler.post(() -> callback.onError("Download executor unavailable"));
            return;
        }

        try {
            downloadExecutor.execute(() -> {
            String[] candidates = driveId != null
                    ? new String[]{
                            resolvedUrl,
                            "https://drive.google.com/uc?export=download&id=" + driveId + "&confirm=t"
                    }
                    : new String[]{resolvedUrl};

            for (String candidateUrl : candidates) {
                HttpURLConnection conn = null;
                try {
                    String currentUrl = candidateUrl;
                    for (int redirectCount = 0; redirectCount < MAX_REDIRECTS; redirectCount++) {
                        if (!isAllowedDownloadSourceUrl(currentUrl)) {
                            break;
                        }
                        URL url = new URL(currentUrl);
                        conn = (HttpURLConnection) url.openConnection();
                        conn.setInstanceFollowRedirects(false);
                        conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                        conn.setReadTimeout(READ_TIMEOUT_MS);
                        conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36");

                        int status = conn.getResponseCode();
                        if (status == HttpURLConnection.HTTP_MOVED_PERM
                                || status == HttpURLConnection.HTTP_MOVED_TEMP
                                || status == 303
                                || status == 307
                                || status == 308) {
                            String location = conn.getHeaderField("Location");
                            conn.disconnect();
                            conn = null;
                            if (location == null || location.isEmpty()) break;
                            String nextUrl = new URL(url, location).toString();
                            if (!isAllowedDownloadSourceUrl(nextUrl)) break;
                            currentUrl = nextUrl;
                            continue;
                        }

                        if (status < 200 || status >= 300) {
                            conn.disconnect();
                            conn = null;
                            break;
                        }

                        long contentLen = conn.getContentLengthLong();
                        if (contentLen > maxBytes) {
                            conn.disconnect();
                            conn = null;
                            mainHandler.post(() -> callback.onError("Asset exceeds direct cache size limit"));
                            return;
                        }

                        String contentType = conn.getContentType();
                        String headerFileName = extractHeaderFilename(conn.getHeaderField("Content-Disposition"));
                        try (InputStream in = new BufferedInputStream(conn.getInputStream());
                             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                            byte[] buf = new byte[16 * 1024];
                            int n;
                            int total = 0;
                            boolean tooLarge = false;
                            while ((n = in.read(buf)) != -1) {
                                total += n;
                                if (total > maxBytes) {
                                    tooLarge = true;
                                    break;
                                }
                                out.write(buf, 0, n);
                            }
                            if (tooLarge) {
                                mainHandler.post(() -> callback.onError("Asset exceeds direct cache size limit"));
                                return;
                            }
                            byte[] bytes = out.toByteArray();
                            final String finalMime = contentType != null ? contentType.split(";")[0].trim() : "application/octet-stream";
                            String lowerMime = finalMime.toLowerCase(Locale.US);
                            String lowerRaw = rawUrl.toLowerCase(Locale.US);
                            String lowerHeaderFile = headerFileName != null ? headerFileName.toLowerCase(Locale.US) : "";
                            boolean isPlainTextOrCsv = "text/plain".equals(lowerMime)
                                    || "text/csv".equals(lowerMime)
                                    || "application/csv".equals(lowerMime)
                                    || lowerRaw.contains(".txt")
                                    || lowerRaw.contains(".csv")
                                    || lowerHeaderFile.endsWith(".txt")
                                    || lowerHeaderFile.endsWith(".csv");
                            if (hasBlockedExecutableMagic(bytes, isPlainTextOrCsv) || hasDangerousPackageInBytes(bytes)) {
                                break;
                            }
                            boolean explicitHtmlAsset = lowerRaw.contains(".html")
                                    || lowerRaw.contains(".htm")
                                    || lowerHeaderFile.endsWith(".html")
                                    || lowerHeaderFile.endsWith(".htm");
                            boolean expectsNonHtmlAsset = !explicitHtmlAsset && (
                                    driveId != null
                                    || resolveWorkspaceExportUrl(rawUrl) != null
                                    || lowerRaw.contains(".png")
                                    || lowerRaw.contains(".jpg")
                                    || lowerRaw.contains(".jpeg")
                                    || lowerRaw.contains(".webp")
                                    || lowerRaw.contains(".gif")
                                    || lowerRaw.contains(".pptx")
                                    || lowerRaw.contains(".ppt")
                                    || lowerRaw.contains(".docx")
                                    || lowerRaw.contains(".doc")
                                    || lowerRaw.contains(".xlsx")
                                    || lowerRaw.contains(".xls")
                                    || lowerRaw.contains(".csv")
                                    || lowerRaw.contains(".txt")
                                    || lowerHeaderFile.endsWith(".png")
                                    || lowerHeaderFile.endsWith(".jpg")
                                    || lowerHeaderFile.endsWith(".jpeg")
                                    || lowerHeaderFile.endsWith(".webp")
                                    || lowerHeaderFile.endsWith(".gif")
                                    || lowerHeaderFile.endsWith(".pptx")
                                    || lowerHeaderFile.endsWith(".ppt")
                                    || lowerHeaderFile.endsWith(".docx")
                                    || lowerHeaderFile.endsWith(".doc")
                                    || lowerHeaderFile.endsWith(".xlsx")
                                    || lowerHeaderFile.endsWith(".xls")
                                    || lowerHeaderFile.endsWith(".csv")
                                    || lowerHeaderFile.endsWith(".txt")
                                    || lowerHeaderFile.endsWith(".pdf"));
                            boolean looksLikeHtml = lowerMime.contains("html") || startsWithHtmlTag(bytes);

                            if (looksLikeHtml) {
                                String htmlPreview = new String(bytes, StandardCharsets.UTF_8);
                                if (driveId != null) {
                                    String confirmUrl = extractDriveConfirmUrl(htmlPreview, driveId);
                                    if (confirmUrl != null && !confirmUrl.equals(currentUrl) && isAllowedDownloadSourceUrl(confirmUrl)) {
                                        conn.disconnect();
                                        conn = null;
                                        currentUrl = confirmUrl;
                                        continue;
                                    }
                                }
                                String lowerHtml = htmlPreview.toLowerCase(Locale.US);
                                boolean hasDriveInterstitialMarkers = lowerHtml.contains("accounts.google.com")
                                        || lowerHtml.contains("servicelogin")
                                        || lowerHtml.contains("sign in - google accounts")
                                        || lowerHtml.contains("virus scan warning")
                                        || lowerHtml.contains("drive.google.com/uc")
                                        || lowerHtml.contains("drive.usercontent.google.com/download")
                                        || lowerHtml.contains("quota exceeded")
                                        || lowerHtml.contains("too many users have viewed or downloaded")
                                        || lowerHtml.contains("you need access")
                                        || lowerHtml.contains("request access")
                                        || lowerHtml.contains("file you have requested does not exist")
                                        || lowerHtml.contains("google drive - ");
                                boolean isDriveInterstitialOrAuth = hasDriveInterstitialMarkers
                                        || (expectsNonHtmlAsset && (!isPlainTextOrCsv || lowerMime.contains("html")));
                                if (isDriveInterstitialOrAuth) {
                                    break;
                                }
                            }
                            if (bytes.length > 0) {
                                mainHandler.post(() -> callback.onSuccess(bytes, finalMime));
                                return;
                            }
                        }
                        break;
                    }
                } catch (Exception ignored) {
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
            mainHandler.post(() -> callback.onError("Direct Google Drive asset fetch failed"));
        });
        } catch (java.util.concurrent.RejectedExecutionException e) {
            mainHandler.post(() -> callback.onError("Download executor unavailable"));
        }
    }

    public void shutdown() {
        downloadExecutor.shutdownNow();
    }

    private void postProgress(LoadCallback callback, int pct) {
        if (callback == null) return;
        mainHandler.post(() -> callback.onProgress(pct));
    }

    private void postSuccess(LoadCallback callback, File file, boolean fromCache) {
        if (callback == null) return;
        mainHandler.post(() -> callback.onSuccess(file, fromCache));
    }

    private void postFallback(LoadCallback callback, String reason) {
        if (callback == null) return;
        mainHandler.post(() -> callback.onFallbackToWeb(reason));
    }
}

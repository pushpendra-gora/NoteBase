package com.notebase.student;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.google.android.material.button.MaterialButton;

import org.json.JSONObject;

import java.io.File;
import java.net.URI;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends AppCompatActivity {

    private static final String BASE_ORIGIN = "https://notebase-sigma.vercel.app";
    private static final String APP_URL = BuildConfig.START_URL;
    private static final boolean IS_ADMIN_APP = BuildConfig.IS_ADMIN;

    private FrameLayout contentContainer;
    private WebView webView;
    private ProgressBar progressBar;
    private FrameLayout customViewContainer;
    private FrameLayout pdfNativeContainer;
    private LinearLayout offlineErrorLayout;
    private LinearLayout splashOverlay;
    private TextView offlineTitleText;
    private TextView offlineMessageText;
    private TextView splashTitleText;
    private TextView splashSubtitleText;
    private NativePdfViewerView nativePdfViewerView;
    private PdfCacheManager pdfCacheManager;

    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private ValueCallback<Uri[]> fileUploadCallback;
    private long lastBackPressTime = 0L;
    private long pdfSessionToken = 0L;
    private volatile String lastMainFrameUrl = APP_URL;
    private final String bridgeSecret = generateBridgeSecret();
    private boolean hasRetriedOfflineCache = false;
    private boolean hasMainFrameError = false;
    private boolean wasPdfOverlayVisibleBeforeFullscreen = false;
    private boolean networkCallbackRegistered = false;
    private volatile boolean isAppDarkMode = false;
    private volatile boolean hasExplicitPdfDarkMode = false;
    private volatile boolean explicitPdfDarkModeValue = false;
    private FrameLayout windowRoot;
    private boolean isActivityResumed = false;
    private volatile boolean isEvaluatingBackPress = false;
    private Boolean lastReportedOnlineState = null;
    private final Set<WebView> activeTempWebViews = Collections.synchronizedSet(new HashSet<>());
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Runnable deferredOfflineRunnable = () -> {
        if (!isActivityResumed || isFinishing() || isDestroyed() || isDeviceOnline()) return;
        updateWebViewCacheMode(false);
        if (lastReportedOnlineState == null || lastReportedOnlineState) {
            lastReportedOnlineState = false;
            if (webView != null) {
                webView.evaluateJavascript("window.dispatchEvent(new Event('offline'));", null);
            }
        }
    };
    private final List<Runnable> pendingStorageActions = new ArrayList<>();

    private static String generateBridgeSecret() {
        byte[] bytes = new byte[16];
        new SecureRandom().nextBytes(bytes);
        StringBuilder sb = new StringBuilder(32);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xFF));
        }
        return sb.toString();
    }

    private final ActivityResultLauncher<String> storagePermissionLauncher =
            registerForActivityResult(new ActivityResultContracts.RequestPermission(), isGranted -> {
                List<Runnable> queued = new ArrayList<>(pendingStorageActions);
                pendingStorageActions.clear();
                if (isGranted) {
                    for (Runnable action : queued) {
                        if (action != null) action.run();
                    }
                } else {
                    boolean askedBefore = false;
                    try {
                        askedBefore = getSharedPreferences("nb_prefs", MODE_PRIVATE)
                                .getBoolean("asked_legacy_storage", false);
                    } catch (Exception ignored) {}
                    boolean canAskAgain = ActivityCompat.shouldShowRequestPermissionRationale(
                            this,
                            Manifest.permission.WRITE_EXTERNAL_STORAGE
                    );
                    if (!canAskAgain && askedBefore) {
                        Toast.makeText(
                                this,
                                "Storage permission denied. Enable Storage in App Settings to save downloads.",
                                Toast.LENGTH_LONG
                        ).show();
                        try {
                            Intent settingsIntent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                            settingsIntent.setData(Uri.fromParts("package", getPackageName(), null));
                            startActivity(settingsIntent);
                        } catch (Exception ignored) {}
                    } else {
                        Toast.makeText(this, "Storage permission is required to save downloads on Android 9 or earlier.", Toast.LENGTH_LONG).show();
                    }
                }
            });

    private void enqueueStoragePermissionAndRun(Runnable action) {
        if (action == null || isFinishing() || isDestroyed()) return;
        boolean shouldLaunch = pendingStorageActions.isEmpty();
        pendingStorageActions.add(action);
        if (shouldLaunch) {
            try {
                getSharedPreferences("nb_prefs", MODE_PRIVATE)
                        .edit()
                        .putBoolean("asked_legacy_storage", true)
                        .apply();
            } catch (Exception ignored) {}
            storagePermissionLauncher.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE);
        }
    }

    private boolean hasLegacyWritePermission() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                || ContextCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
    }

    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;
    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private final Runnable splashTimeoutRunnable = this::dismissSplashOverlay;

    private static final Pattern YT_WATCH_PATTERN = Pattern.compile("[?&]v=([a-zA-Z0-9_-]{11})");
    private static final Pattern YT_PATH_PATTERN = Pattern.compile("(?:youtu\\.be/|embed/|shorts/|live/)([a-zA-Z0-9_-]{11})");

    private final ActivityResultLauncher<Intent> fileChooserLauncher =
            registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
                if (fileUploadCallback != null) {
                    Uri[] results = null;
                    if (result.getResultCode() == RESULT_OK && result.getData() != null) {
                        if (result.getData().getClipData() != null) {
                            int count = result.getData().getClipData().getItemCount();
                            List<Uri> validUris = new ArrayList<>(count);
                            for (int i = 0; i < count; i++) {
                                Uri itemUri = result.getData().getClipData().getItemAt(i).getUri();
                                if (itemUri != null && "content".equalsIgnoreCase(itemUri.getScheme())) {
                                    validUris.add(itemUri);
                                }
                            }
                            if (!validUris.isEmpty()) {
                                results = validUris.toArray(new Uri[0]);
                            }
                        } else if (result.getData().getData() != null) {
                            Uri singleUri = result.getData().getData();
                            if ("content".equalsIgnoreCase(singleUri.getScheme())) {
                                results = new Uri[]{singleUri};
                            }
                        }
                    }
                    fileUploadCallback.onReceiveValue(results);
                    fileUploadCallback = null;
                }
            });

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (IS_ADMIN_APP) {
            getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
        }
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        setContentView(R.layout.activity_main);
        try {
            isAppDarkMode = getSharedPreferences("notebase_prefs", MODE_PRIVATE).getBoolean("app_dark_mode", false);
        } catch (Exception ignored) {}

        windowRoot = findViewById(R.id.windowRoot);
        contentContainer = findViewById(R.id.contentContainer);
        webView = findViewById(R.id.webView);
        progressBar = findViewById(R.id.progressBar);
        customViewContainer = findViewById(R.id.customViewContainer);
        pdfNativeContainer = findViewById(R.id.pdfNativeContainer);
        offlineErrorLayout = findViewById(R.id.offlineErrorLayout);
        splashOverlay = findViewById(R.id.splashOverlay);
        offlineTitleText = findViewById(R.id.offlineTitleText);
        offlineMessageText = findViewById(R.id.offlineMessageText);
        splashTitleText = findViewById(R.id.splashTitleText);
        splashSubtitleText = findViewById(R.id.splashSubtitleText);
        applyThemeChrome(isAppDarkMode);
        if (contentContainer != null) {
            ViewCompat.setOnApplyWindowInsetsListener(contentContainer, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                int bottomInset = Math.max(bars.bottom, ime.bottom);
                v.setPadding(bars.left, bars.top, bars.right, bottomInset);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(contentContainer);
        }
        MaterialButton btnRetryConnection = findViewById(R.id.btnRetryConnection);
        if (savedInstanceState != null && splashOverlay != null) {
            splashOverlay.setVisibility(View.GONE);
        } else if (splashOverlay != null) {
            splashOverlay.postDelayed(splashTimeoutRunnable, 4500L);
        }

        pdfCacheManager = new PdfCacheManager(this);
        pdfCacheManager.setEvictionListener(docId -> runOnUiThread(() -> {
            if (!isFinishing() && !isDestroyed() && webView != null && isTrustedAppUrl(webView.getUrl())) {
                webView.evaluateJavascript(
                        "try{window.dispatchEvent(new CustomEvent('notebase-native-pdf-evicted',{detail:"
                                + JSONObject.quote(docId) + "}));}catch(e){}",
                        null
                );
            }
        }));
        nativePdfViewerView = new NativePdfViewerView(this);
        pdfNativeContainer.addView(nativePdfViewerView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));

        btnRetryConnection.setOnClickListener(v -> {
            offlineErrorLayout.setVisibility(View.GONE);
            hasRetriedOfflineCache = false;
            hasMainFrameError = false;
            updateWebViewCacheMode(isDeviceOnline());
            String currentUrl = webView.getUrl();
            if (isTrustedAppUrl(currentUrl)) {
                webView.reload();
            } else {
                webView.loadUrl(APP_URL);
            }
        });

        connectivityManager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);

        // Configure WebView hardware rendering & viewport hygiene
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setHorizontalScrollBarEnabled(false);

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, false);

        WebSettings webSettings = webView.getSettings();
        webSettings.setJavaScriptEnabled(true);
        webSettings.setDomStorageEnabled(true);
        webSettings.setDatabaseEnabled(true);
        webSettings.setAllowFileAccess(false);
        webSettings.setAllowContentAccess(false);
        setLegacyFileAccessDisabled(webSettings);
        webSettings.setGeolocationEnabled(false);
        webSettings.setLoadWithOverviewMode(true);
        webSettings.setUseWideViewPort(true);
        webSettings.setSupportZoom(false);
        webSettings.setBuiltInZoomControls(false);
        webSettings.setDisplayZoomControls(false);
        webSettings.setMediaPlaybackRequiresUserGesture(false);
        webSettings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        webSettings.setSupportMultipleWindows(true);

        updateWebViewCacheMode(isDeviceOnline());
        registerLiveNetworkMonitor();

        // Expose optimized native Android bridge
        webView.addJavascriptInterface(new NoteBaseBridge(), "NoteBaseAndroid");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request == null || request.getUrl() == null) {
                    return false;
                }
                return handleUrlNavigation(
                        request.getUrl().toString(),
                        request.isForMainFrame(),
                        request.hasGesture()
                );
            }

            private boolean handleUrlNavigation(String url, boolean isMainFrame, boolean hasGesture) {
                if (url.startsWith("mailto:") || url.startsWith("tel:") || url.startsWith("whatsapp:")) {
                    if (!isMainFrame || !hasGesture) return true;
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Exception ignored) {}
                    return true;
                }

                if (url.startsWith("vnd.youtube:") || isYouTubeHostUrl(url)) {
                    // Allow embedded iframe initial loads (/embed/ path without user gesture) inline;
                    // open external YouTube watch links (or user-tapped links inside embed) in YouTube app
                    String ytPath = null;
                    try { ytPath = Uri.parse(url).getPath(); } catch (Exception ignored) {}
                    boolean isEmbedPath = ytPath != null && ytPath.toLowerCase(Locale.US).startsWith("/embed/");
                    if (!isMainFrame && (!hasGesture || isEmbedPath)) {
                        return false;
                    }
                    launchYouTubeApp(url);
                    return true;
                }

                if (url.startsWith("intent:")) {
                    if (!isMainFrame || !hasGesture) {
                        return true;
                    }
                    try {
                        Intent intent = Intent.parseUri(url, Intent.URI_INTENT_SCHEME);
                        if (intent != null) {
                            String action = intent.getAction();
                            Uri data = intent.getData();
                            boolean safeAction = action == null || Intent.ACTION_VIEW.equals(action);
                            boolean safeScheme = data != null && "https".equalsIgnoreCase(data.getScheme());
                            if (safeAction && safeScheme) {
                                intent.addCategory(Intent.CATEGORY_BROWSABLE);
                                intent.setPackage(null);
                                intent.setComponent(null);
                                intent.setSelector(null);
                                intent.removeFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                                        | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                                        | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                                try {
                                    startActivity(intent);
                                    return true;
                                } catch (Exception ignored) {}
                            }
                            String fallbackUrl = intent.getStringExtra("browser_fallback_url");
                            if (fallbackUrl != null && isAllowedWebViewHost(fallbackUrl)) {
                                webView.loadUrl(fallbackUrl);
                                return true;
                            }
                        }
                    } catch (Exception ignored) {}
                    return true;
                }

                String path = Uri.parse(url).getPath();
                String lowerPath = path != null ? path.toLowerCase(java.util.Locale.US) : "";
                if (isMainFrame && lowerPath.endsWith(".apk")) {
                    if (hasGesture && isDownloadPageUrl(lastMainFrameUrl) && isTrustedOfficialReleaseApkUrl(url)) {
                        try {
                            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                        } catch (Exception ignored) {}
                    } else {
                        Toast.makeText(MainActivity.this, "APK downloads are blocked for security.", Toast.LENGTH_SHORT).show();
                    }
                    return true;
                }
                if (!isMainFrame) {
                    return !("about:blank".equals(url)
                            || "about:srcdoc".equals(url)
                            || isAllowedWebViewHost(url));
                }

                if (isMainFrame && (url.startsWith("https://") || url.startsWith("http://")) && !isAllowedWebViewHost(url)) {
                    if (hasGesture && url.startsWith("https://")) {
                        try {
                            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                        } catch (Exception ignored) {}
                    }
                    return true;
                }

                if (isMainFrame && (url.contains("export=download") || lowerPath.endsWith(".pdf"))) {
                    String defaultMime = lowerPath.endsWith(".pdf") ? "application/pdf" : null;
                    String mime = defaultMime != null ? resolveDownloadMimeType(url, defaultMime) : null;
                    downloadFile(url, webView.getSettings().getUserAgentString(), null, mime);
                    return true;
                }

                if (isMainFrame && !url.startsWith("https://") && !url.startsWith("about:blank")) {
                    return true;
                }

                return false;
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                progressBar.setVisibility(View.VISIBLE);
                if (url == null || (!url.startsWith("chrome-error:") && !url.startsWith("about:blank"))) {
                    hasMainFrameError = false;
                    if (url != null) {
                        lastMainFrameUrl = url;
                    }
                    if (url != null && !isTrustedAppUrl(url)) {
                        pdfSessionToken++;
                        wasPdfOverlayVisibleBeforeFullscreen = false;
                        if (pdfNativeContainer != null) {
                            pdfNativeContainer.setVisibility(View.GONE);
                        }
                        if (nativePdfViewerView != null) {
                            nativePdfViewerView.closeDocument();
                        }
                    }
                }
                super.onPageStarted(view, url, favicon);
            }


            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                if (url != null && !url.startsWith("chrome-error:") && !url.startsWith("about:blank")) {
                    lastMainFrameUrl = url;
                }
                installBridgeWrapper(view, url);
                super.doUpdateVisitedHistory(view, url, isReload);
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                super.onPageCommitVisible(view, url);
                installBridgeWrapper(view, url);
                boolean isErrorPage = url != null && url.startsWith("chrome-error:");
                if (!isErrorPage && !(hasMainFrameError && !hasRetriedOfflineCache)) {
                    dismissSplashOverlay();
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                progressBar.setVisibility(View.GONE);
                boolean isErrorUrl = url != null && url.startsWith("chrome-error:");
                if (!hasMainFrameError && !isErrorUrl) {
                    hasRetriedOfflineCache = false;
                    offlineErrorLayout.setVisibility(View.GONE);
                    updateWebViewCacheMode(isDeviceOnline());
                    if (url != null && !url.startsWith("about:blank")) {
                        lastMainFrameUrl = url;
                    }
                    installBridgeWrapper(view, url);
                    if (isTrustedAppUrl(url)) {
                        view.evaluateJavascript(
                                "(function(){try{return document.documentElement.classList.contains('dark')||localStorage.getItem('notebase_theme')==='dark';}catch(e){return false;}})()",
                                val -> {
                                    boolean dark = "true".equalsIgnoreCase(val);
                                    applyThemeChrome(dark);
                                }
                        );
                    }
                }
                if (!(hasMainFrameError && hasRetriedOfflineCache)) {
                    dismissSplashOverlay();
                }
                super.onPageFinished(view, url);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && request.isForMainFrame()) {
                    hasMainFrameError = true;
                    final String failedUrl = request.getUrl() != null ? request.getUrl().toString() : APP_URL;
                    boolean alreadyUsingCache =
                            webView != null && webView.getSettings().getCacheMode() == WebSettings.LOAD_CACHE_ELSE_NETWORK;
                    if (!hasRetriedOfflineCache && !alreadyUsingCache) {
                        hasRetriedOfflineCache = true;
                        webView.getSettings().setCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);
                        final String retryUrl = isAllowedWebViewHost(failedUrl) ? failedUrl : APP_URL;
                        view.post(() -> {
                            if (!isFinishing() && !isDestroyed() && webView != null) {
                                webView.loadUrl(retryUrl);
                            }
                        });
                    } else {
                        hasRetriedOfflineCache = true;
                        progressBar.setVisibility(View.GONE);
                        dismissSplashOverlay();
                        updateWebViewCacheMode(isDeviceOnline());
                        offlineErrorLayout.setVisibility(View.VISIBLE);
                    }
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (isFinishing() || isDestroyed()) return true;
                isEvaluatingBackPress = false;
                if (view != null) {
                    if (view == webView) {
                        webView = null;
                    }
                    try {
                        ViewGroup parent = (ViewGroup) view.getParent();
                        if (parent != null) parent.removeView(view);
                        view.removeAllViews();
                        view.destroy();
                    } catch (Exception ignored) {}
                }
                Toast.makeText(MainActivity.this, "Reloading NoteBase view...", Toast.LENGTH_SHORT).show();
                recreate();
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress < 100) {
                    progressBar.setVisibility(View.VISIBLE);
                    progressBar.setProgress(newProgress);
                } else {
                    progressBar.setVisibility(View.GONE);
                }
            }

            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                if (fileUploadCallback != null) {
                    fileUploadCallback.onReceiveValue(null);
                }
                fileUploadCallback = filePathCallback;

                Intent chooserIntent = buildFileChooserIntent(fileChooserParams);
                try {
                    fileChooserLauncher.launch(chooserIntent);
                } catch (Exception e) {
                    fileUploadCallback = null;
                    Toast.makeText(MainActivity.this, "Cannot open file picker", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                wasPdfOverlayVisibleBeforeFullscreen =
                        pdfNativeContainer != null && pdfNativeContainer.getVisibility() == View.VISIBLE;
                webView.setVisibility(View.GONE);
                pdfNativeContainer.setVisibility(View.GONE);
                customViewContainer.setVisibility(View.VISIBLE);
                customViewContainer.addView(view, new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT
                ));
                setFullscreenSystemBars(true);
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            }

            @Override
            public void onHideCustomView() {
                exitFullscreenVideo();
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                if (!isUserGesture || resultMsg == null || !(resultMsg.obj instanceof WebView.WebViewTransport)) {
                    return false;
                }
                final WebView tempWebView = new WebView(view.getContext());
                activeTempWebViews.add(tempWebView);
                WebSettings tempSettings = tempWebView.getSettings();
                tempSettings.setJavaScriptEnabled(false);
                tempSettings.setAllowFileAccess(false);
                tempSettings.setAllowContentAccess(false);
                final Runnable cleanupTemp = () -> {
                    activeTempWebViews.remove(tempWebView);
                    try {
                        tempWebView.stopLoading();
                        tempWebView.destroy();
                    } catch (Exception ignored) {}
                };
                mainHandler.postDelayed(cleanupTemp, 5000L);
                tempWebView.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                        mainHandler.removeCallbacks(cleanupTemp);
                        activeTempWebViews.remove(tempWebView);
                        if (req != null && req.getUrl() != null) {
                            String targetUrl = req.getUrl().toString();
                            String targetPath = req.getUrl().getPath();
                            String lowerTargetPath = targetPath != null ? targetPath.toLowerCase(Locale.US) : "";
                            if (lowerTargetPath.endsWith(".apk")) {
                                if (isDownloadPageUrl(lastMainFrameUrl) && isTrustedOfficialReleaseApkUrl(targetUrl)) {
                                    try {
                                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(targetUrl)));
                                    } catch (Exception ignored) {}
                                } else {
                                    Toast.makeText(MainActivity.this, "APK downloads are blocked for security.", Toast.LENGTH_SHORT).show();
                                }
                            } else if (targetUrl.startsWith("vnd.youtube:") || isYouTubeHostUrl(targetUrl)) {
                                launchYouTubeApp(targetUrl);
                            } else if (isTrustedAppUrl(targetUrl) && !targetUrl.contains("export=download")) {
                                if (webView != null) webView.loadUrl(targetUrl);
                            } else if ((targetUrl.contains("export=download") || lowerTargetPath.endsWith(".pdf"))
                                    && isAllowedWebViewHost(targetUrl)) {
                                String ua = webView != null ? webView.getSettings().getUserAgentString() : null;
                                String mime = lowerTargetPath.endsWith(".pdf") ? "application/pdf" : null;
                                downloadFile(targetUrl, ua, null, mime);
                            } else if (targetUrl.startsWith("https://")) {
                                try {
                                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(targetUrl)));
                                } catch (Exception ignored) {}
                            }
                        }
                        try {
                            v.stopLoading();
                            v.destroy();
                        } catch (Exception ignored) {}
                        return true;
                    }
                });
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(tempWebView);
                resultMsg.sendToTarget();
                return true;
            }
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                downloadFile(url, userAgent, contentDisposition, mimetype);
            }
        });

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (customView != null) {
                    exitFullscreenVideo();
                    return;
                }
                if (offlineErrorLayout != null && offlineErrorLayout.getVisibility() == View.VISIBLE) {
                    if (webView != null && webView.canGoBack()) {
                        offlineErrorLayout.setVisibility(View.GONE);
                        hasMainFrameError = false;
                        webView.goBack();
                        return;
                    }
                    handleExitPrompt();
                    return;
                }
                if (webView == null) {
                    handleExitPrompt();
                    return;
                }

                // Close native PDF overlay immediately & synchronously so double-tapping Back cannot race
                boolean closedNativePdfSync = false;
                if (pdfNativeContainer != null && pdfNativeContainer.getVisibility() == View.VISIBLE) {
                    pdfSessionToken++;
                    pdfNativeContainer.setVisibility(View.GONE);
                    if (nativePdfViewerView != null) {
                        nativePdfViewerView.closeDocument();
                    }
                    closedNativePdfSync = true;
                }

                if (closedNativePdfSync) {
                    isEvaluatingBackPress = true;
                    Runnable backTimeout = () -> isEvaluatingBackPress = false;
                    mainHandler.postDelayed(backTimeout, 500L);
                    webView.evaluateJavascript(
                            "window.__closeNoteBasePdfIfOpen ? window.__closeNoteBasePdfIfOpen() : false",
                            value -> {
                                mainHandler.removeCallbacks(backTimeout);
                                isEvaluatingBackPress = false;
                            }
                    );
                    return;
                }

                if (isEvaluatingBackPress) {
                    return;
                }
                isEvaluatingBackPress = true;
                Runnable modalBackTimeout = () -> {
                    if (!isEvaluatingBackPress || isFinishing() || isDestroyed()) return;
                    isEvaluatingBackPress = false;
                    navigateBackFromWebView();
                };
                mainHandler.postDelayed(modalBackTimeout, 500L);
                webView.evaluateJavascript(
                        "window.__closeNoteBaseModalIfOpen ? window.__closeNoteBaseModalIfOpen() : false",
                        value -> {
                            mainHandler.removeCallbacks(modalBackTimeout);
                            if (!isEvaluatingBackPress) {
                                return;
                            }
                            isEvaluatingBackPress = false;
                            if (isFinishing() || isDestroyed()) {
                                return;
                            }
                            if ("true".equals(value)) {
                                return;
                            }
                            navigateBackFromWebView();
                        }
                );
            }
        });

        if (savedInstanceState == null) {
            webView.loadUrl(APP_URL);
        } else {
            String restoredUrl = savedInstanceState.getString("lastMainFrameUrl");
            if (isTrustedAppUrl(restoredUrl)) {
                lastMainFrameUrl = restoredUrl;
            }
            hasMainFrameError = savedInstanceState.getBoolean("hasMainFrameError", false);
            if (webView.restoreState(savedInstanceState) == null
                    || (webView.getUrl() != null && webView.getUrl().startsWith("chrome-error:"))) {
                String target = isTrustedAppUrl(lastMainFrameUrl) ? lastMainFrameUrl : APP_URL;
                hasMainFrameError = false;
                webView.loadUrl(target);
            } else if (hasMainFrameError) {
                progressBar.setVisibility(View.GONE);
                dismissSplashOverlay();
                offlineErrorLayout.setVisibility(View.VISIBLE);
            }
        }
    }

    private void installBridgeWrapper(WebView view, String url) {
        if (view == null || !isTrustedAppUrl(url)) return;
        String script = "(function(){"
                + "if(window.location.origin!=='https://notebase-sigma.vercel.app')return;"
                + "var b=window.NoteBaseAndroid;if(!b||b.__nbWrapped)return;"
                + "var t=" + JSONObject.quote(bridgeSecret) + ";"
                + "window.NoteBaseAndroid={"
                + "__nbWrapped:true,"
                + "requiresBridgeTokenWrapper:function(){return true;},"
                + "openNativePdf:function(a,u,l,tp,w,h){return b.openNativePdf(t,a,u,l,tp,w,h);},"
                + "updatePdfBounds:function(l,tp,w,h){return b.updatePdfBounds(t,l,tp,w,h);},"
                + "closeNativePdf:function(){return b.closeNativePdf(t);},"
                + "setPdfDarkMode:function(d){if(b.setPdfDarkMode)return b.setPdfDarkMode(t,Boolean(d));},"
                + "setAppDarkMode:function(d){if(b.setAppDarkMode)return b.setAppDarkMode(t,Boolean(d));},"
                + "isPdfCachedOnDisk:function(a){return b.isPdfCachedOnDisk(t,a);},"
                + "getCachedPdfMeta:function(a){return b.getCachedPdfMeta(t,a);},"
                + "removeCachedPdf:function(a){return b.removeCachedPdf(t,a);},"
                + "needsStoragePermission:function(){return b.needsStoragePermission(t);},"
                + "downloadPdf:function(a,u,f){return b.downloadPdf(t,a,u,f);},"
                + "saveBase64ToDownloads:function(d,f,m){return b.saveBase64ToDownloads(t,d,f,m);},"
                + "openYouTubeVideo:function(u){return b.openYouTubeVideo(t,u);},"
                + "fetchDirectDriveBase64:function(r,u){return b.fetchDirectDriveBase64(t,r,u);},"
                + "isNetworkConnected:function(){return b.isNetworkConnected(t);}"
                + "};"
                + "try{window.dispatchEvent(new Event('notebase-bridge-ready'));}catch(e){}"
                + "})();";
        view.evaluateJavascript(script, null);
    }

    private void dismissSplashOverlay() {
        if (splashOverlay == null || splashOverlay.getVisibility() != View.VISIBLE) {
            return;
        }
        splashOverlay.animate()
                .alpha(0f)
                .setDuration(180L)
                .withEndAction(() -> {
                    if (splashOverlay != null) {
                        splashOverlay.setVisibility(View.GONE);
                    }
                })
                .start();
    }

    @SuppressWarnings("deprecation")
    private static void setLegacyFileAccessDisabled(WebSettings settings) {
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
    }

    public static boolean isDownloadPageUrl(String url) {
        if (url == null || url.trim().isEmpty()) return false;
        try {
            URI parsed = URI.create(url.trim()).normalize();
            String scheme = parsed.getScheme();
            String host = parsed.getHost();
            String path = parsed.getPath() != null ? parsed.getPath().replaceAll("/+$", "") : "";
            return scheme != null
                    && "https".equalsIgnoreCase(scheme)
                    && parsed.getUserInfo() == null
                    && host != null
                    && "notebase-sigma.vercel.app".equals(host.toLowerCase(Locale.US))
                    && "/download".equals(path);
        } catch (Exception ignored) {
            return false;
        }
    }

    public static boolean isTrustedOfficialReleaseApkUrl(String url) {
        if (url == null || url.trim().isEmpty()) return false;
        try {
            URI parsed = URI.create(url.trim()).normalize();
            if (!"https".equalsIgnoreCase(parsed.getScheme()) || parsed.getUserInfo() != null) return false;
            String host = parsed.getHost() != null ? parsed.getHost().toLowerCase(Locale.US) : "";
            String path = parsed.getPath() != null ? parsed.getPath() : "";
            if (path.contains("..")) return false;
            if ("github.com".equals(host)) {
                String lowerPath = path.toLowerCase(Locale.US);
                return (path.startsWith("/pushpendra-gora/NoteBase/releases/") && lowerPath.endsWith(".apk"))
                        || "/pushpendra-gora/NoteBase/raw/main/NoteBase-Student.apk".equals(path)
                        || "/pushpendra-gora/NoteBase/raw/main/NoteBase-Admin.apk".equals(path);
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean isTrustedAppUrl(String url) {
        if (url == null || url.trim().isEmpty()) return false;
        try {
            URI parsed = URI.create(url.trim());
            String scheme = parsed.getScheme();
            String host = parsed.getHost();
            return scheme != null
                    && "https".equalsIgnoreCase(scheme)
                    && parsed.getUserInfo() == null
                    && host != null
                    && "notebase-sigma.vercel.app".equals(host.toLowerCase(Locale.US));
        } catch (Exception ignored) {
            return false;
        }
    }

    public static boolean isAllowedWebViewHost(String url) {
        if (url == null || url.trim().isEmpty()) return false;
        try {
            URI parsed = URI.create(url.trim());
            String scheme = parsed.getScheme();
            String host = parsed.getHost();
            if (scheme == null || !"https".equalsIgnoreCase(scheme) || parsed.getUserInfo() != null || host == null) {
                return false;
            }
            String lower = host.toLowerCase(Locale.US);
            return "notebase-sigma.vercel.app".equals(lower)
                    || "drive.google.com".equals(lower)
                    || "docs.google.com".equals(lower)
                    || "docs.googleusercontent.com".equals(lower)
                    || "drive.usercontent.google.com".equals(lower)
                    || lower.matches("^lh\\d+\\.googleusercontent\\.com$")
                    || lower.matches("^doc-[a-z0-9-]+\\.googleusercontent\\.com$");
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean isHomeUrl(String url) {
        if (IS_ADMIN_APP) {
            return isRootPortalUrl(url, false, true);
        }
        if (isRootPortalUrl(url, false, false)) {
            return true;
        }
        if (isTrustedAppUrl(url)) {
            try {
                URI parsed = URI.create(url.trim());
                String path = parsed.getPath() != null ? parsed.getPath().replaceAll("/+$", "") : "";
                return "/coordinator/dashboard".equals(path);
            } catch (Exception ignored) {
                return false;
            }
        }
        return false;
    }

    public static boolean isRootPortalUrl(String url, boolean isAdmin) {
        return isRootPortalUrl(url, false, isAdmin);
    }

    public static boolean isRootPortalUrl(String url, boolean isCoordinator, boolean isAdmin) {
        if (url == null || url.trim().isEmpty()) return true;
        String path = "";
        try {
            URI parsed = URI.create(url.trim());
            String scheme = parsed.getScheme();
            String host = parsed.getHost();
            if (scheme == null || !"https".equalsIgnoreCase(scheme) || parsed.getUserInfo() != null || host == null
                    || !"notebase-sigma.vercel.app".equals(host.toLowerCase(Locale.US))) {
                return false;
            }
            if (parsed.getPath() != null) {
                path = parsed.getPath();
            }
        } catch (Exception ignored) {
            return false;
        }
        String normalizedPath = path.replaceAll("/+$", "");
        if (isCoordinator) {
            return "/coordinator".equals(normalizedPath)
                    || "/coordinator/login".equals(normalizedPath)
                    || "/coordinator/dashboard".equals(normalizedPath);
        }
        if (isAdmin) {
            return "/admin".equals(normalizedPath)
                    || "/admin/login".equals(normalizedPath)
                    || "/admin/dashboard".equals(normalizedPath);
        }
        return normalizedPath.isEmpty();
    }

    private void navigateBackFromWebView() {
        if (webView == null) {
            handleExitPrompt();
            return;
        }
        String currentUrl = webView.getUrl();
        if (isHomeUrl(currentUrl) || ((currentUrl == null || currentUrl.startsWith("chrome-error:")) && !webView.canGoBack())) {
            handleExitPrompt();
            return;
        }

        // If Student/Coordinator app is on /results (or subpage), jump directly back to the Home filter page in 1 press
        if (!IS_ADMIN_APP && currentUrl != null && currentUrl.contains("/results")) {
            android.webkit.WebBackForwardList list = webView.copyBackForwardList();
            int currentIdx = list.getCurrentIndex();
            for (int i = currentIdx - 1; i >= 0; i--) {
                String itemUrl = list.getItemAtIndex(i).getUrl();
                if (isHomeUrl(itemUrl)) {
                    webView.goBackOrForward(i - currentIdx);
                    return;
                }
            }
            webView.loadUrl(APP_URL);
            return;
        }

        if (webView.canGoBack()) {
            webView.goBack();
        } else {
            webView.loadUrl(APP_URL);
        }
    }

    private void handleExitPrompt() {
        long now = System.currentTimeMillis();
        if (now - lastBackPressTime < 2000L) {
            finish();
        } else {
            lastBackPressTime = now;
            String exitMsg = IS_ADMIN_APP
                    ? "Press back again to exit NoteBase Admin"
                    : "Press back again to exit NoteBase";
            Toast.makeText(MainActivity.this, exitMsg, Toast.LENGTH_SHORT).show();
        }
    }

    private Intent buildFileChooserIntent(WebChromeClient.FileChooserParams params) {
        Intent contentIntent = new Intent(Intent.ACTION_GET_CONTENT);
        contentIntent.addCategory(Intent.CATEGORY_OPENABLE);
        contentIntent.setType("*/*");

        if (params != null) {
            String[] mimeTypes = resolveMimeTypesFromAcceptTypes(params.getAcceptTypes());
            if (mimeTypes.length > 0) {
                contentIntent.putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes);
            }
            if (params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                contentIntent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            }
        }

        return Intent.createChooser(contentIntent, "Select File");
    }

    public static String[] resolveMimeTypesFromAcceptTypes(String[] acceptTypes) {
        if (acceptTypes == null || acceptTypes.length == 0) {
            return new String[0];
        }
        Set<String> mimes = new LinkedHashSet<>();
        for (String raw : acceptTypes) {
            if (raw == null) continue;
            for (String token : raw.split(",")) {
                String t = token.trim().toLowerCase(Locale.US);
                if (t.isEmpty()) continue;
                if (t.contains("/")) {
                    mimes.add(t);
                } else if (".pdf".equals(t)) {
                    mimes.add("application/pdf");
                } else if (".png".equals(t)) {
                    mimes.add("image/png");
                } else if (".jpg".equals(t) || ".jpeg".equals(t)) {
                    mimes.add("image/jpeg");
                } else if (".webp".equals(t)) {
                    mimes.add("image/webp");
                } else if (".gif".equals(t)) {
                    mimes.add("image/gif");
                } else if (".html".equals(t) || ".htm".equals(t)) {
                    mimes.add("text/html");
                } else if (".pptx".equals(t)) {
                    mimes.add("application/vnd.openxmlformats-officedocument.presentationml.presentation");
                } else if (".ppt".equals(t)) {
                    mimes.add("application/vnd.ms-powerpoint");
                } else if (".xlsx".equals(t)) {
                    mimes.add("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
                } else if (".xls".equals(t)) {
                    mimes.add("application/vnd.ms-excel");
                } else if (".csv".equals(t)) {
                    mimes.add("text/csv");
                } else if (".txt".equals(t)) {
                    mimes.add("text/plain");
                } else if (".doc".equals(t)) {
                    mimes.add("application/msword");
                } else if (".docx".equals(t)) {
                    mimes.add("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
                }
            }
        }
        return mimes.toArray(new String[0]);
    }

    private void applyLightSystemBars() {
        try {
            WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
            if (controller != null) {
                boolean lightBars = !isAppDarkMode;
                controller.setAppearanceLightStatusBars(lightBars);
                controller.setAppearanceLightNavigationBars(
                        lightBars && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1
                );
            }
        } catch (Exception ignored) {}
    }

    private void applyThemeChrome(boolean dark) {
        isAppDarkMode = dark;
        try {
            getSharedPreferences("notebase_prefs", MODE_PRIVATE).edit().putBoolean("app_dark_mode", dark).apply();
        } catch (Exception ignored) {}
        int surfaceColor = dark ? android.graphics.Color.BLACK : (IS_ADMIN_APP ? 0xFFFFFFFF : 0xFFF3EFFB);
        if (windowRoot != null) windowRoot.setBackgroundColor(surfaceColor);
        if (contentContainer != null) contentContainer.setBackgroundColor(surfaceColor);
        if (offlineErrorLayout != null) offlineErrorLayout.setBackgroundColor(surfaceColor);
        if (splashOverlay != null) splashOverlay.setBackgroundColor(surfaceColor);
        if (offlineTitleText != null) offlineTitleText.setTextColor(dark ? 0xFFF8FAFC : 0xFF0F172A);
        if (offlineMessageText != null) offlineMessageText.setTextColor(dark ? 0xFFA1A1AA : 0xFF475569);
        if (splashTitleText != null) splashTitleText.setTextColor(dark ? 0xFFFFFFFF : 0xFF111827);
        if (splashSubtitleText != null) splashSubtitleText.setTextColor(dark ? 0xFFA1A1AA : 0xFF64748B);
        try {
            getWindow().setStatusBarColor(surfaceColor);
            int navColor = (!dark && Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1)
                    ? 0xFF0F172A
                    : surfaceColor;
            getWindow().setNavigationBarColor(navColor);
        } catch (Exception ignored) {}
        if (customView == null) {
            applyLightSystemBars();
        }
    }

    private void exitFullscreenVideo() {
        if (customView == null) return;
        customViewContainer.removeView(customView);
        customView = null;
        customViewContainer.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
        if (wasPdfOverlayVisibleBeforeFullscreen && pdfNativeContainer != null) {
            pdfNativeContainer.setVisibility(View.VISIBLE);
        }
        wasPdfOverlayVisibleBeforeFullscreen = false;
        setFullscreenSystemBars(false);
        applyLightSystemBars();
        if (contentContainer != null) {
            ViewCompat.requestApplyInsets(contentContainer);
        }
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        if (customViewCallback != null) {
            customViewCallback.onCustomViewHidden();
            customViewCallback = null;
        }
    }

    private void setFullscreenSystemBars(boolean fullscreen) {
        try {
            WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
            if (controller != null) {
                if (fullscreen) {
                    controller.setAppearanceLightStatusBars(false);
                    controller.setAppearanceLightNavigationBars(false);
                    controller.hide(WindowInsetsCompat.Type.systemBars());
                    controller.setSystemBarsBehavior(
                            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    );
                } else {
                    controller.show(WindowInsetsCompat.Type.systemBars());
                }
            }
        } catch (Exception ignored) {}
    }

    private boolean isDeviceOnline() {
        if (connectivityManager == null) return false;
        Network network = connectivityManager.getActiveNetwork();
        if (network == null) return false;
        NetworkCapabilities caps = connectivityManager.getNetworkCapabilities(network);
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    private void updateWebViewCacheMode(boolean online) {
        if (webView == null) return;
        WebSettings settings = webView.getSettings();
        settings.setCacheMode(online ? WebSettings.LOAD_DEFAULT : WebSettings.LOAD_CACHE_ELSE_NETWORK);
    }

    private void handleConnectivityChange(boolean onlineNow) {
        if (!isActivityResumed || isFinishing() || isDestroyed()) return;
        if (onlineNow) {
            mainHandler.removeCallbacks(deferredOfflineRunnable);
            updateWebViewCacheMode(true);
            boolean changed = lastReportedOnlineState == null || !lastReportedOnlineState;
            lastReportedOnlineState = true;
            if (offlineErrorLayout != null && offlineErrorLayout.getVisibility() == View.VISIBLE) {
                offlineErrorLayout.setVisibility(View.GONE);
                hasRetriedOfflineCache = false;
                hasMainFrameError = false;
                if (webView != null) {
                    String currentUrl = webView.getUrl();
                    if (isTrustedAppUrl(currentUrl)) {
                        webView.reload();
                    } else {
                        String target = isTrustedAppUrl(lastMainFrameUrl) ? lastMainFrameUrl : APP_URL;
                        webView.loadUrl(target);
                    }
                }
            } else if (changed && webView != null) {
                webView.evaluateJavascript("window.dispatchEvent(new Event('online'));", null);
            }
        } else if (lastReportedOnlineState == null || lastReportedOnlineState) {
            // Debounce brief Wi-Fi <-> 4G/5G handoffs before declaring offline
            mainHandler.removeCallbacks(deferredOfflineRunnable);
            mainHandler.postDelayed(deferredOfflineRunnable, 750L);
        }
    }

    private void registerLiveNetworkMonitor() {
        if (connectivityManager == null || networkCallbackRegistered) return;
        if (lastReportedOnlineState == null) {
            lastReportedOnlineState = isDeviceOnline();
        }
        networkCallback = new ConnectivityManager.NetworkCallback() {
            private void handleNetworkTransition() {
                runOnUiThread(() -> handleConnectivityChange(isDeviceOnline()));
            }

            @Override
            public void onAvailable(@NonNull Network network) {
                handleNetworkTransition();
            }

            @Override
            public void onCapabilitiesChanged(@NonNull Network network, @NonNull NetworkCapabilities networkCapabilities) {
                handleNetworkTransition();
            }

            @Override
            public void onLost(@NonNull Network network) {
                runOnUiThread(() -> {
                    if (!isActivityResumed || isFinishing() || isDestroyed()) return;
                    if (!isDeviceOnline()) {
                        mainHandler.removeCallbacks(deferredOfflineRunnable);
                        mainHandler.postDelayed(deferredOfflineRunnable, 750L);
                    }
                });
            }
        };
        try {
            connectivityManager.registerDefaultNetworkCallback(networkCallback);
            networkCallbackRegistered = true;
        } catch (Exception ignored) {}
    }

    private void unregisterLiveNetworkMonitor() {
        mainHandler.removeCallbacks(deferredOfflineRunnable);
        if (connectivityManager != null && networkCallback != null && networkCallbackRegistered) {
            try {
                connectivityManager.unregisterNetworkCallback(networkCallback);
            } catch (Exception ignored) {}
            networkCallbackRegistered = false;
        }
    }

    private void applyPdfOverlayBounds(float leftRatio, float topRatio, float widthRatio, float heightRatio) {
        if (webView == null || pdfNativeContainer == null) return;
        if (!Float.isFinite(leftRatio) || !Float.isFinite(topRatio)
                || !Float.isFinite(widthRatio) || !Float.isFinite(heightRatio)) {
            return;
        }
        int webW = webView.getWidth();
        int webH = webView.getHeight();
        if (webW <= 0 || webH <= 0) return;

        float safeLeft = Math.max(0f, Math.min(1f, leftRatio));
        float safeTop = Math.max(0f, Math.min(1f, topRatio));
        float safeWidth = Math.max(0f, Math.min(1f - safeLeft, widthRatio));
        float safeHeight = Math.max(0f, Math.min(1f - safeTop, heightRatio));

        int leftPx = Math.round(safeLeft * webW);
        int topPx = Math.round(safeTop * webH);
        int widthPx = Math.max(1, Math.min(webW - leftPx, Math.round(safeWidth * webW)));
        int heightPx = Math.max(1, Math.min(webH - topPx, Math.round(safeHeight * webH)));

        FrameLayout.LayoutParams params = (FrameLayout.LayoutParams) pdfNativeContainer.getLayoutParams();
        if (params.leftMargin != leftPx
                || params.topMargin != topPx
                || params.width != widthPx
                || params.height != heightPx) {
            params.leftMargin = leftPx;
            params.topMargin = topPx;
            params.width = widthPx;
            params.height = heightPx;
            pdfNativeContainer.setLayoutParams(params);
        }
    }

    private static boolean isYouTubeHostUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            URI parsed = URI.create(rawUrl.trim());
            String scheme = parsed.getScheme();
            String host = parsed.getHost();
            if (scheme == null || !"https".equalsIgnoreCase(scheme) || parsed.getUserInfo() != null || host == null) {
                return false;
            }
            String lower = host.toLowerCase(Locale.US);
            return "youtube.com".equals(lower)
                    || "www.youtube.com".equals(lower)
                    || "m.youtube.com".equals(lower)
                    || "music.youtube.com".equals(lower)
                    || "www.youtube-nocookie.com".equals(lower)
                    || "youtube-nocookie.com".equals(lower)
                    || "youtu.be".equals(lower);
        } catch (Exception ignored) {
            return false;
        }
    }

    private void launchYouTubeApp(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return;
        String trimmed = rawUrl.trim();
        String videoId = extractYouTubeVideoId(trimmed);

        if (videoId != null) {
            // Try direct vnd.youtube URI first for instant native player launch
            try {
                Intent appIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("vnd.youtube:" + videoId));
                startActivity(appIntent);
                return;
            } catch (Exception ignored) {}

            // Try package-targeted watch URL
            String watchUrl = "https://www.youtube.com/watch?v=" + videoId;
            try {
                Intent ytIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(watchUrl));
                ytIntent.setPackage("com.google.android.youtube");
                startActivity(ytIntent);
                return;
            } catch (Exception ignored) {}

            // Final fallback: system default handler / browser
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(watchUrl)));
                return;
            } catch (Exception ignored) {}
        } else if (isYouTubeHostUrl(trimmed)) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(trimmed)));
                return;
            } catch (Exception ignored) {}
        }
        Toast.makeText(this, "Could not open YouTube link", Toast.LENGTH_SHORT).show();
    }

    public static String extractYouTubeVideoId(String url) {
        if (url == null || url.trim().isEmpty()) return null;
        String trimmed = url.trim();
        if (trimmed.startsWith("vnd.youtube:")) {
            String id = trimmed.substring("vnd.youtube:".length()).split("[?&]")[0];
            return id.matches("[a-zA-Z0-9_-]{6,}") ? id : null;
        }
        if (!isYouTubeHostUrl(trimmed)) {
            return null;
        }
        Matcher watchMatcher = YT_WATCH_PATTERN.matcher(trimmed);
        if (watchMatcher.find()) {
            return watchMatcher.group(1);
        }
        Matcher pathMatcher = YT_PATH_PATTERN.matcher(trimmed);
        if (pathMatcher.find()) {
            return pathMatcher.group(1);
        }
        return null;
    }

    private static String resolveDownloadMimeType(String targetNameOrUrl, String fallbackMime) {
        String lower = targetNameOrUrl != null ? targetNameOrUrl.toLowerCase(Locale.US).split("[?#]")[0] : "";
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
        if (lower.endsWith(".pdf")) return "application/pdf";
        if (fallbackMime != null
                && !fallbackMime.isEmpty()
                && !fallbackMime.equals("application/octet-stream")
                && !fallbackMime.equalsIgnoreCase("application/vnd.android.package-archive")) {
            return fallbackMime;
        }
        return "application/pdf";
    }

    private void downloadFile(String url, String userAgent, String contentDisposition, String mimetype) {
        downloadFile(url, userAgent, contentDisposition, mimetype, null);
    }

    private void downloadFile(
            String url,
            String userAgent,
            String contentDisposition,
            String mimetype,
            String preferredFilename
    ) {
        String lowerUrlPath = url != null ? url.toLowerCase(Locale.US).split("[?#]")[0] : "";
        String lowerPref = preferredFilename != null ? preferredFilename.trim().toLowerCase(Locale.US) : "";
        String lowerCd = contentDisposition != null ? contentDisposition.toLowerCase(Locale.US) : "";
        String guessedName = url != null ? URLUtil.guessFileName(url, contentDisposition, mimetype) : "";
        String lowerGuessed = guessedName != null ? guessedName.trim().toLowerCase(Locale.US) : "";
        boolean isApkDownload = lowerUrlPath.endsWith(".apk")
                || lowerPref.endsWith(".apk")
                || lowerCd.contains(".apk")
                || lowerGuessed.endsWith(".apk")
                || "application/vnd.android.package-archive".equalsIgnoreCase(mimetype);
        if (isApkDownload) {
            if (isDownloadPageUrl(lastMainFrameUrl) && isTrustedOfficialReleaseApkUrl(url)) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (Exception ignored) {}
            } else {
                Toast.makeText(this, "APK downloads are disabled in app.", Toast.LENGTH_SHORT).show();
            }
            return;
        }
        if (!PdfCacheManager.isAllowedDownloadSourceUrl(url)) {
            Toast.makeText(this, "Blocked untrusted download source", Toast.LENGTH_SHORT).show();
            return;
        }
        if (!hasLegacyWritePermission()) {
            enqueueStoragePermissionAndRun(() -> downloadFile(url, userAgent, contentDisposition, mimetype, preferredFilename));
            return;
        }
        try {
            Uri downloadUri = Uri.parse(url);
            DownloadManager.Request request = new DownloadManager.Request(downloadUri);

            String explicitName = (preferredFilename != null && !preferredFilename.trim().isEmpty())
                    ? preferredFilename.trim()
                    : null;
            if (explicitName == null) {
                String paramFilename = downloadUri.getQueryParameter("filename");
                if (paramFilename == null || paramFilename.trim().isEmpty()) {
                    paramFilename = downloadUri.getQueryParameter("title");
                }
                if (paramFilename != null && !paramFilename.trim().isEmpty()) {
                    explicitName = paramFilename.trim();
                }
            }

            // Stream Google Drive / Google Workspace / googleusercontent URLs directly via PdfCacheManager so verification & interstitials resolve safely
            if (pdfCacheManager != null
                    && (PdfCacheManager.extractGoogleDriveFileId(url) != null
                    || PdfCacheManager.resolveWorkspaceExportUrl(url) != null
                    || url.toLowerCase(Locale.US).contains(".googleusercontent.com/"))) {
                final String driveDisplayTarget = explicitName != null
                        ? PdfCacheManager.sanitizeDownloadFilename(explicitName, mimetype)
                        : "NoteBase Document";
                final String driveHintMime = (mimetype != null
                        && !mimetype.trim().isEmpty()
                        && !"application/octet-stream".equalsIgnoreCase(mimetype.trim())
                        && !"text/html".equalsIgnoreCase(mimetype.trim()))
                        ? mimetype.trim()
                        : null;
                Toast.makeText(this, "Downloading " + driveDisplayTarget + " to Downloads...", Toast.LENGTH_SHORT).show();
                pdfCacheManager.downloadVerifiedDriveFileToDownloadsAsync(
                        url,
                        explicitName,
                        driveHintMime,
                        (success, savedName, err) -> {
                            if (isFinishing() || isDestroyed()) return;
                            String label = (savedName != null && !savedName.isEmpty()) ? savedName : driveDisplayTarget;
                            Toast.makeText(
                                    MainActivity.this,
                                    success ? ("Saved " + label + " to Downloads") : ("Download failed for " + label),
                                    Toast.LENGTH_LONG
                            ).show();
                        }
                );
                return;
            }

            String fileName = explicitName;
            String mime = resolveDownloadMimeType(fileName != null ? fileName : url, mimetype);
            if (fileName == null || fileName.isEmpty()) {
                fileName = URLUtil.guessFileName(url, contentDisposition, mime);
            }

            String originalMime = (mimetype != null && !mimetype.trim().isEmpty() && !mimetype.equals("application/octet-stream"))
                    ? mimetype
                    : mime;
            fileName = PdfCacheManager.sanitizeDownloadFilename(fileName, originalMime);
            String finalMime = resolveDownloadMimeType(fileName, originalMime);

            request.setMimeType(finalMime);
            if (userAgent != null && !userAgent.isEmpty()) {
                request.addRequestHeader("User-Agent", userAgent);
            }
            if (isTrustedAppUrl(url)) {
                String cookies = CookieManager.getInstance().getCookie(url);
                if (cookies != null && !cookies.isEmpty()) {
                    request.addRequestHeader("Cookie", cookies);
                }
            }
            request.setTitle(fileName);
            request.setDescription("Saving NoteBase document to your device...");
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);

            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            if (dm != null) {
                dm.enqueue(request);
                Toast.makeText(this, "Downloading " + fileName + " to Downloads...", Toast.LENGTH_LONG).show();
                return;
            }
        } catch (Exception ignored) {}

        Toast.makeText(this, "Cannot download file", Toast.LENGTH_SHORT).show();
    }

    @Override
    protected void onResume() {
        super.onResume();
        isActivityResumed = true;
        if (customView != null) {
            setFullscreenSystemBars(true);
        } else {
            applyLightSystemBars();
        }
        if (contentContainer != null) {
            ViewCompat.requestApplyInsets(contentContainer);
        }
        boolean onlineNow = isDeviceOnline();
        if (webView != null) {
            webView.onResume();
            updateWebViewCacheMode(onlineNow);
        }
        if (lastReportedOnlineState != null && !Boolean.valueOf(onlineNow).equals(lastReportedOnlineState)) {
            handleConnectivityChange(onlineNow);
        }
        registerLiveNetworkMonitor();
    }

    @Override
    public void onConfigurationChanged(@NonNull Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (customView != null) {
            setFullscreenSystemBars(true);
        } else {
            applyLightSystemBars();
        }
        if (contentContainer != null) {
            ViewCompat.requestApplyInsets(contentContainer);
        }
    }

    @Override
    protected void onPause() {
        isActivityResumed = false;
        unregisterLiveNetworkMonitor();
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putString("lastMainFrameUrl", lastMainFrameUrl);
        outState.putBoolean("hasMainFrameError", hasMainFrameError);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    protected void onDestroy() {
        List<WebView> danglingTempViews;
        synchronized (activeTempWebViews) {
            danglingTempViews = new ArrayList<>(activeTempWebViews);
            activeTempWebViews.clear();
        }
        for (WebView tv : danglingTempViews) {
            try {
                tv.stopLoading();
                tv.destroy();
            } catch (Exception ignored) {}
        }
        mainHandler.removeCallbacksAndMessages(null);
        if (splashOverlay != null) {
            splashOverlay.removeCallbacks(splashTimeoutRunnable);
            splashOverlay.animate().cancel();
        }
        unregisterLiveNetworkMonitor();
        if (nativePdfViewerView != null) {
            nativePdfViewerView.destroy();
        }
        if (pdfCacheManager != null) {
            pdfCacheManager.shutdown();
        }
        ioExecutor.shutdownNow();

        if (webView != null) {
            webView.stopLoading();
            ViewGroup parent = (ViewGroup) webView.getParent();
            if (parent != null) {
                parent.removeView(webView);
            }
            webView.removeAllViews();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private void runIoSafe(Runnable task) {
        if (task == null || ioExecutor.isShutdown() || isFinishing() || isDestroyed()) {
            return;
        }
        try {
            ioExecutor.execute(task);
        } catch (java.util.concurrent.RejectedExecutionException ignored) {}
    }

    private boolean isBridgeOriginTrusted() {
        if (webView == null || isFinishing() || isDestroyed() || hasMainFrameError) return false;
        if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) {
            String liveUrl = webView.getUrl();
            if (liveUrl != null && liveUrl.startsWith("chrome-error:")) {
                return false;
            }
            if (liveUrl != null && !liveUrl.startsWith("about:blank")) {
                lastMainFrameUrl = liveUrl;
            }
            return isTrustedAppUrl(liveUrl != null ? liveUrl : lastMainFrameUrl);
        }
        return isTrustedAppUrl(lastMainFrameUrl);
    }

    private boolean isValidBridgeRequest(String token) {
        return bridgeSecret.equals(token) && isBridgeOriginTrusted();
    }

    private void applyPdfDarkModeUi(boolean enabled) {
        if (nativePdfViewerView != null) {
            nativePdfViewerView.setDarkMode(enabled);
        }
        if (pdfNativeContainer != null) {
            pdfNativeContainer.setBackgroundColor(
                    enabled ? android.graphics.Color.BLACK : android.graphics.Color.parseColor("#F1F5F9")
            );
        }
    }

    /**
     * Native Android JavascriptInterface bridging offline PDF cache, PdfRenderer zoom viewer,
     * offline Downloads export, and native YouTube launcher to the NoteBase web UI.
     */
    private class NoteBaseBridge {

        @JavascriptInterface
        public boolean requiresBridgeTokenWrapper() {
            return true;
        }

        @JavascriptInterface
        public void openNativePdf(
                String tokenArg,
                String docId,
                String pdfUrl,
                float leftRatio,
                float topRatio,
                float widthRatio,
                float heightRatio
        ) {
            if (!isValidBridgeRequest(tokenArg)) return;
            openNativePdfInternal(docId, pdfUrl, leftRatio, topRatio, widthRatio, heightRatio);
        }

        private void openNativePdfInternal(
                String docId,
                String pdfUrl,
                float leftRatio,
                float topRatio,
                float widthRatio,
                float heightRatio
        ) {
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed() || webView == null || !isTrustedAppUrl(webView.getUrl())
                        || pdfCacheManager == null || nativePdfViewerView == null) {
                    return;
                }
                final long token = ++pdfSessionToken;
                applyPdfOverlayBounds(leftRatio, topRatio, widthRatio, heightRatio);
                pdfNativeContainer.setVisibility(View.GONE);
                nativePdfViewerView.closeDocument();
                webView.evaluateJavascript(
                        "(function(){try{return document.documentElement.classList.contains('dark')||localStorage.getItem('notebase_theme')==='dark';}catch(e){return false;}})()",
                        val -> {
                            boolean isDarkTheme = "true".equalsIgnoreCase(val);
                            applyPdfDarkModeUi(hasExplicitPdfDarkMode ? explicitPdfDarkModeValue : isDarkTheme);
                        }
                );

                pdfCacheManager.getOrDownloadPdf(docId, pdfUrl, new PdfCacheManager.LoadCallback() {
                    @Override
                    public void onProgress(int percent) {
                        if (token != pdfSessionToken || webView == null || !isTrustedAppUrl(webView.getUrl())) return;
                        webView.evaluateJavascript(
                                "if (window.onNativePdfProgress) { window.onNativePdfProgress("
                                        + JSONObject.quote(docId) + ", " + percent + "); }",
                                null
                        );
                    }

                    @Override
                    public void onSuccess(File pdfFile, boolean fromCache) {
                        if (token != pdfSessionToken || isFinishing() || isDestroyed()
                                || webView == null || !isTrustedAppUrl(webView.getUrl())) {
                            return;
                        }
                        nativePdfViewerView.openPdfFile(pdfFile, new NativePdfViewerView.OpenListener() {
                            @Override
                            public void onOpened(int pageCount) {
                                if (token != pdfSessionToken || isFinishing() || isDestroyed()
                                        || webView == null || !isTrustedAppUrl(webView.getUrl())) {
                                    return;
                                }
                                long fileBytes = pdfFile != null && pdfFile.exists() ? pdfFile.length() : 0L;
                                if (pdfCacheManager != null) {
                                    runIoSafe(() -> pdfCacheManager.savePdfMeta(docId, pageCount, fileBytes));
                                }
                                pdfNativeContainer.setVisibility(View.VISIBLE);
                                webView.evaluateJavascript(
                                        "if (window.onNativePdfReady) { window.onNativePdfReady("
                                                + JSONObject.quote(docId) + ", " + fromCache + ", " + pageCount + ", " + fileBytes + "); }",
                                        null
                                );
                            }

                            @Override
                            public void onOpenFailed(String reason) {
                                if (token != pdfSessionToken || isFinishing() || isDestroyed()) return;
                                if (pdfCacheManager != null) {
                                    runIoSafe(() -> pdfCacheManager.removePdf(docId));
                                }
                                wasPdfOverlayVisibleBeforeFullscreen = false;
                                pdfNativeContainer.setVisibility(View.GONE);
                                if (webView != null && isTrustedAppUrl(webView.getUrl())) {
                                    webView.evaluateJavascript(
                                            "if (window.onNativePdfFallback) { window.onNativePdfFallback("
                                                    + JSONObject.quote(docId) + ", " + JSONObject.quote(reason) + "); }",
                                            null
                                    );
                                }
                            }
                        });
                    }

                    @Override
                    public void onFallbackToWeb(String reason) {
                        if (token != pdfSessionToken || isFinishing() || isDestroyed()) return;
                        wasPdfOverlayVisibleBeforeFullscreen = false;
                        pdfNativeContainer.setVisibility(View.GONE);
                        if (webView != null && isTrustedAppUrl(webView.getUrl())) {
                            webView.evaluateJavascript(
                                    "if (window.onNativePdfFallback) { window.onNativePdfFallback("
                                            + JSONObject.quote(docId) + ", " + JSONObject.quote(reason) + "); }",
                                    null
                            );
                        }
                    }
                });
            });
        }

        @JavascriptInterface
        public void updatePdfBounds(String tokenArg, float leftRatio, float topRatio, float widthRatio, float heightRatio) {
            if (!isValidBridgeRequest(tokenArg)) return;
            updatePdfBoundsInternal(leftRatio, topRatio, widthRatio, heightRatio);
        }

        private void updatePdfBoundsInternal(float leftRatio, float topRatio, float widthRatio, float heightRatio) {
            runOnUiThread(() -> {
                if (webView == null || !isTrustedAppUrl(webView.getUrl())) return;
                applyPdfOverlayBounds(leftRatio, topRatio, widthRatio, heightRatio);
            });
        }

        @JavascriptInterface
        public void closeNativePdf(String tokenArg) {
            if (!isValidBridgeRequest(tokenArg)) return;
            closeNativePdfInternal();
        }

        @JavascriptInterface
        public void setPdfDarkMode(String tokenArg, boolean enabled) {
            if (!isValidBridgeRequest(tokenArg)) return;
            hasExplicitPdfDarkMode = true;
            explicitPdfDarkModeValue = enabled;
            runOnUiThread(() -> {
                if (!isFinishing() && !isDestroyed()) {
                    applyPdfDarkModeUi(enabled);
                }
            });
        }

        @JavascriptInterface
        public void setAppDarkMode(String tokenArg, boolean dark) {
            if (!isValidBridgeRequest(tokenArg)) return;
            runOnUiThread(() -> {
                if (!isFinishing() && !isDestroyed()) {
                    applyThemeChrome(dark);
                }
            });
        }

        private void closeNativePdfInternal() {
            runOnUiThread(() -> {
                if (webView == null || !isTrustedAppUrl(webView.getUrl())) return;
                pdfSessionToken++;
                hasExplicitPdfDarkMode = false;
                wasPdfOverlayVisibleBeforeFullscreen = false;
                if (pdfNativeContainer != null) {
                    pdfNativeContainer.setVisibility(View.GONE);
                }
                if (nativePdfViewerView != null) {
                    nativePdfViewerView.closeDocument();
                }
            });
        }

        @JavascriptInterface
        public boolean isPdfCachedOnDisk(String tokenArg, String docId) {
            return isValidBridgeRequest(tokenArg) && pdfCacheManager != null && pdfCacheManager.isCached(docId);
        }

        @JavascriptInterface
        public String getCachedPdfMeta(String tokenArg, String docId) {
            return (isValidBridgeRequest(tokenArg) && pdfCacheManager != null)
                    ? pdfCacheManager.getCachedPdfMetaJson(docId)
                    : null;
        }

        @JavascriptInterface
        public void removeCachedPdf(String tokenArg, String docId) {
            if (!isValidBridgeRequest(tokenArg)) return;
            if (pdfCacheManager != null) {
                runIoSafe(() -> pdfCacheManager.removePdf(docId));
            }
        }

        @JavascriptInterface
        public boolean needsStoragePermission(String tokenArg) {
            return isValidBridgeRequest(tokenArg) && !hasLegacyWritePermission();
        }

        @JavascriptInterface
        public void downloadPdf(String tokenArg, String docId, String url, String filename) {
            if (!isValidBridgeRequest(tokenArg)) return;
            downloadPdfInternal(docId, url, filename);
        }

        private void downloadPdfInternal(String docId, String url, String filename) {
            if (!hasLegacyWritePermission()) {
                runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed()) {
                        enqueueStoragePermissionAndRun(() -> downloadPdfInternal(docId, url, filename));
                    }
                });
                return;
            }
            runIoSafe(() -> {
                boolean exportedOffline = pdfCacheManager != null
                        && pdfCacheManager.isCached(docId)
                        && pdfCacheManager.copyCachedToDownloads(docId, filename);

                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed()) return;
                    if (exportedOffline) {
                        String safeName = PdfCacheManager.sanitizeDownloadFilename(filename);
                        Toast.makeText(MainActivity.this, "Saved " + safeName + " to Downloads", Toast.LENGTH_LONG).show();
                    } else if (url != null && !url.isEmpty()) {
                        String ua = webView != null ? webView.getSettings().getUserAgentString() : null;
                        downloadFile(url, ua, null, resolveDownloadMimeType(filename, "application/pdf"), filename);
                    } else {
                        Toast.makeText(MainActivity.this, "Cannot download file offline before opening", Toast.LENGTH_SHORT).show();
                    }
                });
            });
        }

        @JavascriptInterface
        public boolean saveBase64ToDownloads(String tokenArg, String base64Data, String filename, String mimeType) {
            if (!isValidBridgeRequest(tokenArg)) return false;
            return saveBase64ToDownloadsInternal(base64Data, filename, mimeType);
        }

        private boolean saveBase64ToDownloadsInternal(String base64Data, String filename, String mimeType) {
            if (pdfCacheManager == null || base64Data == null || base64Data.isEmpty()) {
                return false;
            }
            if (base64Data.length() > 52 * 1024 * 1024) return false;
            String normalizedMime = mimeType != null ? mimeType.split(";")[0].trim().toLowerCase(Locale.US) : "";
            if ("application/vnd.android.package-archive".equals(normalizedMime)) return false;
            if (!normalizedMime.isEmpty() && !"application/pdf".equals(normalizedMime)
                    && !"application/zip".equals(normalizedMime)
                    && !"application/x-zip-compressed".equals(normalizedMime)
                    && !"text/html".equals(normalizedMime)
                    && !"application/xhtml+xml".equals(normalizedMime)
                    && !"text/plain".equals(normalizedMime)
                    && !"text/csv".equals(normalizedMime)
                    && !normalizedMime.startsWith("image/")
                    && !normalizedMime.startsWith("application/vnd.")
                    && !"application/msword".equals(normalizedMime)
                    && !"application/rtf".equals(normalizedMime)) {
                return false;
            }
            final boolean isPlainTextMime = "text/plain".equals(normalizedMime) || "text/csv".equals(normalizedMime);
            final String safeName = PdfCacheManager.sanitizeDownloadFilename(filename, mimeType);
            final String lowerSafeName = safeName.toLowerCase(Locale.US);
            if (lowerSafeName.endsWith(".apk") || lowerSafeName.endsWith(".exe") || lowerSafeName.endsWith(".dll")
                    || lowerSafeName.endsWith(".svg") || lowerSafeName.endsWith(".jar") || lowerSafeName.endsWith(".js")) {
                return false;
            }
            if (!hasLegacyWritePermission()) {
                runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed()) {
                        enqueueStoragePermissionAndRun(
                                () -> runIoSafe(() -> saveBase64ToDownloadsInternal(base64Data, filename, mimeType))
                        );
                    }
                });
                return false;
            }
            boolean ok = false;
            try {
                byte[] decoded = Base64.decode(base64Data, Base64.DEFAULT);
                if (PdfCacheManager.isSafeBytesForDownload(decoded, isPlainTextMime)) {
                    ok = pdfCacheManager.saveBytesToDownloads(decoded, safeName, mimeType);
                }
            } catch (Throwable ignored) {}
            final boolean saved = ok;
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                Toast.makeText(
                        MainActivity.this,
                        saved ? ("Saved " + safeName + " to Downloads") : ("Unable to save " + safeName),
                        Toast.LENGTH_LONG
                ).show();
            });
            return saved;
        }

        @JavascriptInterface
        public void openYouTubeVideo(String tokenArg, String url) {
            if (!isValidBridgeRequest(tokenArg)) return;
            runOnUiThread(() -> {
                if (webView == null || !isTrustedAppUrl(webView.getUrl())) return;
                launchYouTubeApp(url);
            });
        }

        @JavascriptInterface
        public void fetchDirectDriveBase64(String tokenArg, String requestId, String rawUrl) {
            if (!isValidBridgeRequest(tokenArg)) return;
            fetchDirectDriveBase64Internal(requestId, rawUrl);
        }

        private void fetchDirectDriveBase64Internal(String requestId, String rawUrl) {
            if (pdfCacheManager == null || requestId == null || rawUrl == null) return;
            pdfCacheManager.fetchDirectAssetAsync(rawUrl, 20 * 1024 * 1024, new PdfCacheManager.DirectAssetCallback() {
                private void postErrorToWebView(String reason) {
                    runOnUiThread(() -> {
                        if (isFinishing() || isDestroyed() || webView == null || !isTrustedAppUrl(webView.getUrl())) return;
                        webView.evaluateJavascript(
                                "if (window.onDirectDriveFileError) { window.onDirectDriveFileError("
                                        + JSONObject.quote(requestId) + ", "
                                        + JSONObject.quote(reason) + "); }",
                                null
                        );
                    });
                }

                @Override
                public void onSuccess(byte[] data, String contentType) {
                    if (isFinishing() || isDestroyed() || webView == null) return;
                    final int chunkSize = 768 * 1024;
                    if (data.length <= 2 * 1024 * 1024) {
                        runIoSafe(() -> {
                            final String jsPayload =
                                    "if (window.onDirectDriveFileReady) { window.onDirectDriveFileReady("
                                            + JSONObject.quote(requestId) + ", "
                                            + JSONObject.quote(Base64.encodeToString(data, Base64.NO_WRAP)) + ", "
                                            + JSONObject.quote(contentType) + "); }";
                            runOnUiThread(() -> {
                                if (!isFinishing() && !isDestroyed() && webView != null && isTrustedAppUrl(webView.getUrl())) {
                                    webView.evaluateJavascript(jsPayload, null);
                                }
                            });
                        });
                        return;
                    }
                    final int totalChunks = (data.length + chunkSize - 1) / chunkSize;
                    sendChunkSequentially(data, contentType, chunkSize, 0, totalChunks);
                }

                private void sendChunkSequentially(
                        byte[] data,
                        String contentType,
                        int chunkSize,
                        int idx,
                        int totalChunks
                ) {
                    if (idx >= totalChunks) return;
                    if (isFinishing() || isDestroyed() || webView == null) return;
                    runIoSafe(() -> {
                        int start = idx * chunkSize;
                        int len = Math.min(chunkSize, data.length - start);
                        String b64Chunk = Base64.encodeToString(data, start, len, Base64.NO_WRAP);
                        final String jsChunk =
                                "if (window.onDirectDriveFileChunk) { window.onDirectDriveFileChunk("
                                        + JSONObject.quote(requestId) + ", "
                                        + JSONObject.quote(b64Chunk) + ", "
                                        + idx + ", "
                                        + totalChunks + ", "
                                        + JSONObject.quote(contentType) + "); }";
                        runOnUiThread(() -> {
                            if (isFinishing() || isDestroyed() || webView == null) return;
                            if (!isTrustedAppUrl(webView.getUrl())) {
                                postErrorToWebView("WebView navigated away from trusted app URL");
                                return;
                            }
                            webView.evaluateJavascript(jsChunk, value ->
                                    sendChunkSequentially(data, contentType, chunkSize, idx + 1, totalChunks)
                            );
                        });
                    });
                }

                @Override
                public void onError(String reason) {
                    postErrorToWebView(reason);
                }
            });
        }

        @JavascriptInterface
        public boolean isNetworkConnected(String tokenArg) {
            return isValidBridgeRequest(tokenArg) && isDeviceOnline();
        }
    }
}

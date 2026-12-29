package com.notebase.student;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorMatrix;
import android.graphics.ColorMatrixColorFilter;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.pdf.PdfRenderer;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.util.LruCache;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;
import android.widget.OverScroller;

import java.io.File;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Hardware-accelerated native Android PDF viewer backed by PdfRenderer.
 * Features focal-point-locked two-finger pinch zoom, inertial fling scrolling,
 * double-tap zoom, progressive multi-tier bitmap rendering, and strict viewport bounds.
 */
public class NativePdfViewerView extends View {

    public interface OpenListener {
        void onOpened(int pageCount);
        void onOpenFailed(String reason);
    }

    private static final float MIN_SCALE = 1.0f;
    private static final float MAX_SCALE = 4.0f;
    private static final int MAX_RENDER_WIDTH_PX = 1440;
    private static final int MAX_RENDER_HEIGHT_PX = 2040;

    private final ExecutorService renderExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final LruCache<String, Bitmap> bitmapCache;
    private final Set<String> inFlightKeys = new HashSet<>();

    private final ScaleGestureDetector scaleDetector;
    private final GestureDetector gestureDetector;
    private final OverScroller scroller;

    private final Paint bitmapPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Paint pageBgPaint = new Paint();
    private final Paint pageBorderPaint = new Paint();
    private final Paint placeholderPaint = new Paint();
    private final Paint hudBgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint hudTextPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final ColorMatrixColorFilter darkPageColorFilter;
    private boolean darkModeEnabled = false;

    private final RectF drawRect = new RectF();
    private final RectF hudRect = new RectF();

    private final float density;
    private final float pagePaddingPx;
    private final float pageGapPx;

    // Document metadata owned on UI thread once loaded
    private final Object rendererLock = new Object();
    private volatile ParcelFileDescriptor fileDescriptor;
    private volatile PdfRenderer pdfRenderer;
    private int pageCount = 0;
    private int[] pageNaturalWidths = new int[0];
    private int[] pageNaturalHeights = new int[0];

    // Layout coordinates at base scale = 1.0f
    private float[] pageTops = new float[0];
    private float[] pageHeights = new float[0];
    private float basePageWidth = 0f;
    private float totalBaseHeight = 0f;
    private int lastLayoutWidth = 0;

    // Zoom & pan viewport state
    private float scaleFactor = 1.0f;
    private float offsetX = 0f;
    private float offsetY = 0f;
    private boolean isScaling = false;
    private int skipScrollEventsAfterScale = 0;

    // HUD fade visibility
    private boolean showHud = false;
    private final Runnable hideHudRunnable = () -> {
        showHud = false;
        invalidate();
    };

    // High-res re-render debouncer after pinch settles
    private final Runnable settledRerenderRunnable = this::invalidate;
    private volatile boolean cachePressureRetryScheduled = false;
    private final Runnable cachePressureRetryRunnable = () -> {
        cachePressureRetryScheduled = false;
        invalidate();
    };

    // Guards against stale callbacks when switching/closing documents
    private volatile long documentGeneration = 0L;
    private volatile long renderGeneration = 0L;
    private volatile boolean isViewDestroyed = false;
    private boolean touchMoved = false;
    private volatile long lastCacheEvictionMs = 0L;
    private volatile int currentDesiredTier = 1;
    private int cachePressureRetries = 0;
    private boolean downgradeTierOnSmallCache = false;
    private boolean suppressEvictionPressure = false;

    public NativePdfViewerView(Context context) {
        super(context);

        this.density = context.getResources().getDisplayMetrics().density;
        this.pagePaddingPx = 8f * density;
        this.pageGapPx = 10f * density;

        // Bound cache carefully on API 24-25 (bitmaps live in Java heap) while scaling up to 72 MB on modern devices
        int maxMemKb = (int) (Runtime.getRuntime().maxMemory() / 1024L);
        int divisor = android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.O ? 5 : 3;
        int minCapKb = android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.O ? 8 * 1024 : 16 * 1024;
        int safeCeilingKb = Math.max(4 * 1024, maxMemKb / 2);
        int cacheSizeKb = Math.min(72 * 1024, Math.min(safeCeilingKb, Math.max(minCapKb, maxMemKb / divisor)));
        this.bitmapCache = new LruCache<String, Bitmap>(cacheSizeKb) {
            @Override
            protected int sizeOf(String key, Bitmap bitmap) {
                return Math.max(1, bitmap.getByteCount() / 1024);
            }

            @Override
            protected void entryRemoved(boolean evicted, String key, Bitmap oldValue, Bitmap newValue) {
                if (evicted && !suppressEvictionPressure) {
                    lastCacheEvictionMs = android.os.SystemClock.uptimeMillis();
                    if (currentDesiredTier >= 3 && maxSize() < 48 * 1024) {
                        downgradeTierOnSmallCache = true;
                    }
                }
            }
        };

        // Hue-preserving luminance invert + contrast curve so white/off-white paper turns pure black
        // and typed text / pen & pencil handwriting turns sharp white while preserving ink colors.
        ColorMatrix invertHueMatrix = new ColorMatrix(new float[]{
                0.574f, -1.430f, -0.144f, 0f, 255f,
                -0.426f, -0.430f, -0.144f, 0f, 255f,
                -0.426f, -1.430f, 0.856f, 0f, 255f,
                0f, 0f, 0f, 1f, 0f
        });
        float contrast = 1.22f;
        float offset = -24f;
        ColorMatrix contrastMatrix = new ColorMatrix(new float[]{
                contrast, 0f, 0f, 0f, offset,
                0f, contrast, 0f, 0f, offset,
                0f, 0f, contrast, 0f, offset,
                0f, 0f, 0f, 1f, 0f
        });
        ColorMatrix combinedDark = new ColorMatrix();
        combinedDark.setConcat(contrastMatrix, invertHueMatrix);
        this.darkPageColorFilter = new ColorMatrixColorFilter(combinedDark);

        this.pageBgPaint.setStyle(Paint.Style.FILL);
        this.pageBorderPaint.setStyle(Paint.Style.STROKE);
        this.pageBorderPaint.setStrokeWidth(Math.max(1f, density));
        this.placeholderPaint.setStyle(Paint.Style.FILL);

        this.hudBgPaint.setColor(Color.argb(195, 15, 23, 42));
        this.hudTextPaint.setColor(Color.WHITE);
        this.hudTextPaint.setTextSize(11.5f * density);
        this.hudTextPaint.setFakeBoldText(true);

        this.scroller = new OverScroller(context);

        this.scaleDetector = new ScaleGestureDetector(context, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
            @Override
            public boolean onScaleBegin(ScaleGestureDetector detector) {
                isScaling = true;
                scroller.forceFinished(true);
                triggerHud();
                return true;
            }

            @Override
            public boolean onScale(ScaleGestureDetector detector) {
                float factor = detector.getScaleFactor();
                if (Float.isNaN(factor) || Float.isInfinite(factor) || factor <= 0f) {
                    return false;
                }

                float prevScale = scaleFactor;
                float nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prevScale * factor));
                if (nextScale >= MAX_SCALE - 0.01f && prevScale >= MAX_SCALE - 0.01f && factor >= 0.985f) {
                    return false;
                }
                if (Math.abs(nextScale - prevScale) < 0.003f) {
                    return false;
                }

                float focusX = detector.getFocusX();
                float focusY = detector.getFocusY();

                // Anchor zoom strictly around the user's two-finger midpoint
                float contentX = (focusX - offsetX) / prevScale;
                float contentY = (focusY - offsetY) / prevScale;

                scaleFactor = nextScale;
                offsetX = focusX - contentX * nextScale;
                offsetY = focusY - contentY * nextScale;

                clampOffsets();
                triggerHud();
                invalidate();
                return true;
            }

            @Override
            public void onScaleEnd(ScaleGestureDetector detector) {
                isScaling = false;
                skipScrollEventsAfterScale = 3;
                mainHandler.removeCallbacks(settledRerenderRunnable);
                mainHandler.postDelayed(settledRerenderRunnable, 120);
            }
        });
        this.scaleDetector.setQuickScaleEnabled(false);

        this.gestureDetector = new GestureDetector(context, new GestureDetector.SimpleOnGestureListener() {
            @Override
            public boolean onDown(MotionEvent e) {
                scroller.forceFinished(true);
                skipScrollEventsAfterScale = 0;
                return true;
            }

            @Override
            public boolean onScroll(MotionEvent e1, MotionEvent e2, float distanceX, float distanceY) {
                if (isScaling || (e2 != null && e2.getPointerCount() > 1)) {
                    return false;
                }
                if (skipScrollEventsAfterScale > 0) {
                    skipScrollEventsAfterScale--;
                    return true;
                }
                offsetX -= distanceX;
                offsetY -= distanceY;
                clampOffsets();
                triggerHud();
                invalidate();
                return true;
            }

            @Override
            public boolean onFling(MotionEvent e1, MotionEvent e2, float velocityX, float velocityY) {
                if (isScaling || skipScrollEventsAfterScale > 0 || pageCount == 0) return false;

                int viewW = getWidth();
                int viewH = getHeight();
                float scaledW = viewW * scaleFactor;
                float scaledH = totalBaseHeight * scaleFactor;

                int minX = (int) Math.min(0f, viewW - scaledW);
                int maxX = 0;
                int minY = (int) Math.min(0f, viewH - scaledH);
                int maxY = 0;

                scroller.fling(
                        Math.round(offsetX),
                        Math.round(offsetY),
                        Math.round(velocityX),
                        Math.round(velocityY),
                        minX,
                        maxX,
                        minY,
                        maxY
                );
                triggerHud();
                postInvalidateOnAnimation();
                return true;
            }

            @Override
            public boolean onDoubleTap(MotionEvent e) {
                if (pageCount == 0) return false;
                scroller.forceFinished(true);

                float prevScale = scaleFactor;
                float targetScale = (prevScale > 1.25f) ? 1.0f : 2.25f;

                float tapX = e.getX();
                float tapY = e.getY();
                float contentX = (tapX - offsetX) / prevScale;
                float contentY = (tapY - offsetY) / prevScale;

                scaleFactor = targetScale;
                offsetX = (targetScale == 1.0f) ? 0f : (tapX - contentX * targetScale);
                offsetY = tapY - contentY * targetScale;

                clampOffsets();
                triggerHud();
                invalidate();
                return true;
            }
        });

        applyThemeColors(false);
    }

    private void applyThemeColors(boolean enabled) {
        this.darkModeEnabled = enabled;
        this.bitmapPaint.setColorFilter(enabled ? this.darkPageColorFilter : null);
        this.pageBgPaint.setColor(enabled ? Color.BLACK : Color.WHITE);
        this.pageBorderPaint.setColor(Color.parseColor(enabled ? "#27272A" : "#CBD5E1"));
        this.placeholderPaint.setColor(Color.parseColor(enabled ? "#0B0B0D" : "#E2E8F0"));
        setBackgroundColor(enabled ? Color.BLACK : Color.parseColor("#F1F5F9"));
    }

    public void setDarkMode(boolean enabled) {
        if (this.darkModeEnabled == enabled) {
            return;
        }
        applyThemeColors(enabled);
        invalidate();
    }

    public void openPdfFile(File file, OpenListener listener) {
        if (isViewDestroyed || renderExecutor.isShutdown()) {
            if (listener != null) listener.onOpenFailed("Viewer destroyed");
            return;
        }
        closeDocumentInternal(false);
        final long gen = ++documentGeneration;

        if (file == null || !file.exists()) {
            if (listener != null) listener.onOpenFailed("Cached PDF file missing");
            return;
        }

        try {
            renderExecutor.execute(() -> {
            ParcelFileDescriptor pfd = null;
            PdfRenderer renderer = null;
            try {
                pfd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
                renderer = new PdfRenderer(pfd);
                int count = renderer.getPageCount();
                if (count <= 0) {
                    renderer.close();
                    pfd.close();
                    mainHandler.post(() -> {
                        if (gen == documentGeneration && listener != null) {
                            listener.onOpenFailed("Empty PDF document");
                        }
                    });
                    return;
                }

                int[] widths = new int[count];
                int[] heights = new int[count];
                int probeLimit = Math.min(count, 8);
                int fallbackW = 595;
                int fallbackH = 842;
                for (int i = 0; i < count; i++) {
                    if (gen != documentGeneration || isViewDestroyed) {
                        closeQuietly(rendererLock, renderer, pfd);
                        return;
                    }
                    if (i < probeLimit) {
                        PdfRenderer.Page page = renderer.openPage(i);
                        widths[i] = Math.max(1, page.getWidth());
                        heights[i] = Math.max(1, page.getHeight());
                        if (i == 0) {
                            fallbackW = widths[0];
                            fallbackH = heights[0];
                        }
                        page.close();
                    } else {
                        widths[i] = fallbackW;
                        heights[i] = fallbackH;
                    }
                }

                final ParcelFileDescriptor finalPfd = pfd;
                final PdfRenderer finalRenderer = renderer;

                mainHandler.post(() -> {
                    if (gen != documentGeneration) {
                        closeQuietlyOnExecutor(finalRenderer, finalPfd);
                        return;
                    }
                    this.fileDescriptor = finalPfd;
                    this.pdfRenderer = finalRenderer;
                    this.pageCount = count;
                    this.pageNaturalWidths = widths;
                    this.pageNaturalHeights = heights;
                    this.scaleFactor = 1.0f;
                    this.offsetX = 0f;
                    this.offsetY = 0f;
                    this.lastLayoutWidth = 0;
                    recomputePageLayout(getWidth());
                    triggerHud();
                    invalidate();
                    if (listener != null) listener.onOpened(count);
                });
            } catch (Exception e) {
                closeQuietly(rendererLock, renderer, pfd);
                mainHandler.post(() -> {
                    if (gen == documentGeneration && listener != null) {
                        listener.onOpenFailed(e.getMessage() != null ? e.getMessage() : "Unable to parse PDF");
                    }
                });
            }
        });
        } catch (java.util.concurrent.RejectedExecutionException ignored) {}
    }

    public void closeDocument() {
        closeDocumentInternal(true);
    }

    private void closeDocumentInternal(boolean invalidateView) {
        final PdfRenderer rendererToClose;
        final ParcelFileDescriptor pfdToClose;
        synchronized (rendererLock) {
            documentGeneration++;
            rendererToClose = this.pdfRenderer;
            pfdToClose = this.fileDescriptor;
            this.pdfRenderer = null;
            this.fileDescriptor = null;
            this.pageCount = 0;
            this.pageNaturalWidths = new int[0];
            this.pageNaturalHeights = new int[0];
            this.pageTops = new float[0];
            this.pageHeights = new float[0];
            this.scaleFactor = 1.0f;
            this.offsetX = 0f;
            this.offsetY = 0f;
            this.cachePressureRetries = 0;
            this.downgradeTierOnSmallCache = false;
            this.currentDesiredTier = 1;
            this.renderGeneration++;
            this.inFlightKeys.clear();
        }
        mainHandler.removeCallbacks(hideHudRunnable);
        mainHandler.removeCallbacks(settledRerenderRunnable);
        mainHandler.removeCallbacks(cachePressureRetryRunnable);
        cachePressureRetryScheduled = false;
        scroller.forceFinished(true);
        evictAllCacheQuietly();

        closeQuietlyOnExecutor(rendererToClose, pfdToClose);

        if (invalidateView) {
            invalidate();
        }
    }

    public void destroy() {
        closeDocumentInternal(false);
        isViewDestroyed = true;
        renderExecutor.shutdown();
    }

    private void closeQuietlyOnExecutor(PdfRenderer r, ParcelFileDescriptor pfd) {
        if (r == null && pfd == null) return;
        if (!renderExecutor.isShutdown()) {
            try {
                renderExecutor.execute(() -> closeQuietly(rendererLock, r, pfd));
                return;
            } catch (java.util.concurrent.RejectedExecutionException ignored) {}
        }
        new Thread(() -> closeQuietly(rendererLock, r, pfd), "pdf-close").start();
    }

    private static void closeQuietly(Object lock, PdfRenderer r, ParcelFileDescriptor pfd) {
        synchronized (lock) {
            try {
                if (r != null) r.close();
            } catch (Exception ignored) {}
            try {
                if (pfd != null) pfd.close();
            } catch (Exception ignored) {}
        }
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        if (w > 0 && pageCount > 0) {
            boolean widthChanged = w != lastLayoutWidth;
            if (widthChanged) {
                float prevTotalH = totalBaseHeight;
                float prevBaseW = lastLayoutWidth > 0 ? lastLayoutWidth : w;
                float normY = prevTotalH > 0f ? (-offsetY / (prevTotalH * scaleFactor)) : 0f;
                float normX = prevBaseW > 0f ? (-offsetX / (prevBaseW * scaleFactor)) : 0f;

                if (oldw > 0 && w != oldw) {
                    renderGeneration++;
                    inFlightKeys.clear();
                    evictAllCacheQuietly();
                }
                recomputePageLayout(w);

                if (prevTotalH > 0f && totalBaseHeight > 0f) {
                    offsetY = -normY * totalBaseHeight * scaleFactor;
                    offsetX = -normX * w * scaleFactor;
                }
            }
            if (widthChanged || h != oldh) {
                clampOffsets();
                invalidate();
            }
        }
    }

    private void recomputePageLayout(int viewWidth) {
        if (viewWidth <= 0 || pageCount == 0) return;
        lastLayoutWidth = viewWidth;
        basePageWidth = Math.max(100f, viewWidth - 2f * pagePaddingPx);

        pageTops = new float[pageCount];
        pageHeights = new float[pageCount];

        float y = pageGapPx;
        for (int i = 0; i < pageCount; i++) {
            float aspect = (float) pageNaturalHeights[i] / (float) pageNaturalWidths[i];
            float h = basePageWidth * aspect;
            pageTops[i] = y;
            pageHeights[i] = h;
            y += h + pageGapPx;
        }
        totalBaseHeight = y;
    }

    private void clampOffsets() {
        int viewW = getWidth();
        int viewH = getHeight();
        if (viewW <= 0 || viewH <= 0) return;

        float scaledW = viewW * scaleFactor;
        if (scaledW <= viewW) {
            offsetX = 0f;
        } else {
            float minX = viewW - scaledW;
            offsetX = Math.max(minX, Math.min(0f, offsetX));
        }

        float scaledH = totalBaseHeight * scaleFactor;
        if (scaledH <= viewH) {
            offsetY = 0f;
        } else {
            float minY = viewH - scaledH;
            offsetY = Math.max(minY, Math.min(0f, offsetY));
        }
    }

    @Override
    public void computeScroll() {
        if (scroller.computeScrollOffset()) {
            offsetX = scroller.getCurrX();
            offsetY = scroller.getCurrY();
            clampOffsets();
            postInvalidateOnAnimation();
        }
    }

    @Override
    public boolean performClick() {
        return super.performClick();
    }

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        if (getParent() != null) {
            getParent().requestDisallowInterceptTouchEvent(true);
        }
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
            touchMoved = false;
        } else if (action == MotionEvent.ACTION_MOVE || action == MotionEvent.ACTION_POINTER_DOWN) {
            touchMoved = true;
            if (event.getPointerCount() > 1) {
                skipScrollEventsAfterScale = Math.max(skipScrollEventsAfterScale, 3);
            }
        } else if (action == MotionEvent.ACTION_POINTER_UP) {
            skipScrollEventsAfterScale = Math.max(skipScrollEventsAfterScale, 3);
        } else if (action == MotionEvent.ACTION_UP && !touchMoved && !isScaling) {
            performClick();
        }
        boolean handled = scaleDetector.onTouchEvent(event);
        // Always feed events to gestureDetector so mLastFocusX/Y stays synced when lifting 1 pinch finger
        handled = gestureDetector.onTouchEvent(event) || handled;
        return handled || super.onTouchEvent(event);
    }

    private int getCurrentResolutionTier() {
        if (scaleFactor <= 1.35f) return 1;
        if (scaleFactor <= 2.35f) return 2;
        return 3;
    }

    private float getTierMultiplier(int tier) {
        boolean lowCache = bitmapCache.maxSize() <= 32 * 1024;
        switch (tier) {
            case 1: return 1.35f;
            case 2: return lowCache ? 1.85f : 2.25f;
            default: return lowCache ? 2.35f : 3.2f;
        }
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        if (pageCount == 0 || pageTops.length != pageCount) {
            return;
        }
        if (lastLayoutWidth != getWidth()) {
            recomputePageLayout(getWidth());
            clampOffsets();
        }

        int viewW = getWidth();
        int viewH = getHeight();
        int rawDesiredTier = getCurrentResolutionTier();
        if (rawDesiredTier <= 1) {
            downgradeTierOnSmallCache = false;
            cachePressureRetries = 0;
        }
        int desiredTier = downgradeTierOnSmallCache ? Math.min(rawDesiredTier, 2) : rawDesiredTier;
        if (desiredTier != currentDesiredTier) {
            cachePressureRetries = 0;
        }
        currentDesiredTier = desiredTier;

        // Visible vertical range in unscaled base coordinates
        float visTop = Math.max(0f, -offsetY / scaleFactor);
        float visBottom = (viewH - offsetY) / scaleFactor;
        float preloadPad = bitmapCache.maxSize() <= 20 * 1024 ? 0f : viewH * 0.25f;

        int firstVisiblePage = -1;
        boolean needsCachePressureRetry = false;

        for (int i = 0; i < pageCount; i++) {
            float pageTop = pageTops[i];
            float pageH = pageHeights[i];
            float pageBottom = pageTop + pageH;

            if (pageBottom < visTop - preloadPad) {
                continue;
            }
            if (pageTop > visBottom + preloadPad) {
                break;
            }

            if (firstVisiblePage == -1 && pageBottom >= visTop) {
                firstVisiblePage = i + 1;
            }

            float left = offsetX + pagePaddingPx * scaleFactor;
            float top = offsetY + pageTop * scaleFactor;
            float right = left + basePageWidth * scaleFactor;
            float bottom = top + pageH * scaleFactor;

            drawRect.set(left, top, right, bottom);
            canvas.drawRect(drawRect, pageBgPaint);

            Bitmap bmp = findBestCachedBitmap(i, desiredTier);
            if (bmp != null && !bmp.isRecycled()) {
                canvas.drawBitmap(bmp, null, drawRect, bitmapPaint);
            } else {
                canvas.drawRect(drawRect, placeholderPaint);
            }
            canvas.drawRect(drawRect, pageBorderPaint);

            // While actively pinching, reuse cached bitmaps for 60fps zero-flicker scaling;
            // only request new high-res tiles after gesture settles (or if page has no bitmap at all)
            boolean cachePressured = (android.os.SystemClock.uptimeMillis() - lastCacheEvictionMs) < 1500L;
            String desiredKey = i + "_" + desiredTier;
            if (bmp == null) {
                requestPageRender(i, 1);
            } else if (!isScaling && bitmapCache.get(desiredKey) == null) {
                if (!cachePressured) {
                    requestPageRender(i, desiredTier);
                } else {
                    needsCachePressureRetry = true;
                }
            }
        }
        if (needsCachePressureRetry) {
            scheduleCachePressureRetry(desiredTier);
        }

        // Pre-render 1 upcoming page cleanly only at base zoom and when cache has ample headroom
        boolean cacheHeadroomOk = bitmapCache.size() < (bitmapCache.maxSize() * 3) / 4
                && (android.os.SystemClock.uptimeMillis() - lastCacheEvictionMs) >= 1500L;
        if (!isScaling && desiredTier == 1 && cacheHeadroomOk && firstVisiblePage > 0 && firstVisiblePage < pageCount) {
            String nextKey = firstVisiblePage + "_1";
            if (bitmapCache.get(nextKey) == null) {
                requestPageRender(firstVisiblePage, 1);
            }
        }

        // Non-intrusive Page & Zoom Pill at bottom-right
        if (showHud && firstVisiblePage > 0) {
            int pct = Math.round(scaleFactor * 100f);
            String label = pct > 102
                    ? ("Page " + firstVisiblePage + " / " + pageCount + "  •  " + pct + "%")
                    : ("Page " + firstVisiblePage + " / " + pageCount);

            float textW = hudTextPaint.measureText(label);
            Paint.FontMetrics fm = hudTextPaint.getFontMetrics();
            float textH = fm.descent - fm.ascent;
            float padH = 11f * density;
            float padV = 6f * density;
            float margin = 12f * density;

            float pillW = textW + padH * 2f;
            float pillH = textH + padV * 2f;
            hudRect.set(viewW - margin - pillW, viewH - margin - pillH, viewW - margin, viewH - margin);
            canvas.drawRoundRect(hudRect, pillH / 2f, pillH / 2f, hudBgPaint);
            canvas.drawText(label, hudRect.left + padH, hudRect.top + padV - fm.ascent, hudTextPaint);
        }
    }

    private Bitmap findBestCachedBitmap(int pageIndex, int desiredTier) {
        Bitmap exact = bitmapCache.get(pageIndex + "_" + desiredTier);
        if (exact != null && !exact.isRecycled()) return exact;

        for (int t = 3; t >= 1; t--) {
            if (t == desiredTier) continue;
            Bitmap fallback = bitmapCache.get(pageIndex + "_" + t);
            if (fallback != null && !fallback.isRecycled()) return fallback;
        }
        return null;
    }

    private void requestPageRender(final int pageIndex, final int tier) {
        if (isViewDestroyed || renderExecutor.isShutdown()) return;
        final String key = pageIndex + "_" + tier;
        if (inFlightKeys.contains(key)) return;
        final PdfRenderer renderer = this.pdfRenderer;
        if (renderer == null || basePageWidth <= 0f) return;

        final long gen = this.documentGeneration;
        final long rGen = this.renderGeneration;
        inFlightKeys.add(key);

        final float mult = getTierMultiplier(tier);
        int targetW = Math.max(120, Math.round(basePageWidth * mult));
        float aspect = (float) pageNaturalHeights[pageIndex] / (float) pageNaturalWidths[pageIndex];
        int targetH = Math.max(120, Math.round(targetW * aspect));

        int maxW = MAX_RENDER_WIDTH_PX;
        int maxH = MAX_RENDER_HEIGHT_PX;
        int cacheMaxKb = bitmapCache.maxSize();
        if (tier == 1 && cacheMaxKb <= 24 * 1024) {
            maxW = cacheMaxKb <= 14 * 1024 ? 720 : 960;
            maxH = cacheMaxKb <= 14 * 1024 ? 1020 : 1360;
        } else if (tier == 2 && cacheMaxKb < 24 * 1024) {
            maxW = cacheMaxKb <= 14 * 1024 ? 1000 : 1180;
            maxH = cacheMaxKb <= 14 * 1024 ? 1415 : 1670;
        } else if (tier >= 3 && cacheMaxKb < 24 * 1024) {
            maxW = cacheMaxKb <= 14 * 1024 ? 1140 : 1320;
            maxH = cacheMaxKb <= 14 * 1024 ? 1610 : 1865;
        }

        if (targetW > maxW) {
            float ratio = (float) maxW / targetW;
            targetW = maxW;
            targetH = Math.max(120, Math.round(targetH * ratio));
        }
        if (targetH > maxH) {
            float ratio = (float) maxH / targetH;
            targetH = maxH;
            targetW = Math.max(120, Math.round(targetW * ratio));
        }

        final int initialBmpW = targetW;
        final int initialBmpH = targetH;
        final int limitMaxW = maxW;
        final int limitMaxH = maxH;

        try {
            renderExecutor.execute(() -> {
            if (gen != documentGeneration || rGen != renderGeneration || pdfRenderer != renderer) {
                mainHandler.post(() -> {
                    if (gen == documentGeneration && rGen == renderGeneration) {
                        inFlightKeys.remove(key);
                    }
                });
                return;
            }
            Bitmap bmp = null;
            PdfRenderer.Page page = null;
            boolean dimensionsChanged = false;
            int updatedW = 0;
            int updatedH = 0;
            try {
                synchronized (rendererLock) {
                    if (gen != documentGeneration || rGen != renderGeneration || pdfRenderer != renderer || isViewDestroyed) {
                        bmp = null;
                    } else {
                        page = renderer.openPage(pageIndex);
                        int actualW = Math.max(1, page.getWidth());
                        int actualH = Math.max(1, page.getHeight());
                        int renderBmpW = initialBmpW;
                        int renderBmpH = initialBmpH;

                        if (pageIndex < pageNaturalWidths.length && pageIndex < pageNaturalHeights.length) {
                            float prevAspect = (float) pageNaturalHeights[pageIndex] / (float) Math.max(1, pageNaturalWidths[pageIndex]);
                            float actualAspect = (float) actualH / (float) actualW;
                            if (Math.abs(actualAspect - prevAspect) > 0.01f || actualW != pageNaturalWidths[pageIndex] || actualH != pageNaturalHeights[pageIndex]) {
                                dimensionsChanged = true;
                                updatedW = actualW;
                                updatedH = actualH;
                                renderBmpW = Math.max(120, Math.round(basePageWidth * mult));
                                renderBmpH = Math.max(120, Math.round(renderBmpW * actualAspect));
                                if (renderBmpW > limitMaxW) {
                                    float r = (float) limitMaxW / renderBmpW;
                                    renderBmpW = limitMaxW;
                                    renderBmpH = Math.max(120, Math.round(renderBmpH * r));
                                }
                                if (renderBmpH > limitMaxH) {
                                    float r = (float) limitMaxH / renderBmpH;
                                    renderBmpH = limitMaxH;
                                    renderBmpW = Math.max(120, Math.round(renderBmpW * r));
                                }
                            }
                        }
                        // PdfRenderer strictly requires ARGB_8888 (RGB_565 throws IllegalArgumentException)
                        bmp = Bitmap.createBitmap(renderBmpW, renderBmpH, Bitmap.Config.ARGB_8888);
                        bmp.eraseColor(Color.WHITE);
                        page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    }
                }
            } catch (Throwable t) {
                if (bmp != null && !bmp.isRecycled()) {
                    bmp.recycle();
                }
                bmp = null;
            } finally {
                if (page != null) {
                    synchronized (rendererLock) {
                        try {
                            page.close();
                        } catch (Exception ignored) {}
                    }
                }
            }

            final Bitmap rendered = bmp;
            final boolean shouldRelayout = dimensionsChanged;
            final int finalUpdatedW = updatedW;
            final int finalUpdatedH = updatedH;
            mainHandler.post(() -> {
                if (gen == documentGeneration && rGen == renderGeneration) {
                    inFlightKeys.remove(key);
                }
                if (gen == documentGeneration && rGen == renderGeneration && rendered != null && !rendered.isRecycled()) {
                    if (shouldRelayout && pageIndex < pageNaturalWidths.length && pageIndex < pageNaturalHeights.length) {
                        float prevPageTop = pageIndex < pageTops.length ? pageTops[pageIndex] : 0f;
                        pageNaturalWidths[pageIndex] = finalUpdatedW;
                        pageNaturalHeights[pageIndex] = finalUpdatedH;
                        recomputePageLayout(getWidth());
                        float nextPageTop = pageIndex < pageTops.length ? pageTops[pageIndex] : prevPageTop;
                        if (prevPageTop * scaleFactor < -offsetY) {
                            offsetY -= (nextPageTop - prevPageTop) * scaleFactor;
                        }
                        clampOffsets();
                    }
                    bitmapCache.put(key, rendered);
                    invalidate();
                } else if (rendered != null && !rendered.isRecycled()) {
                    rendered.recycle();
                }
            });
        });
        } catch (java.util.concurrent.RejectedExecutionException e) {
            if (gen == documentGeneration && rGen == renderGeneration) {
                inFlightKeys.remove(key);
            }
        }
    }

    private void evictAllCacheQuietly() {
        suppressEvictionPressure = true;
        try {
            bitmapCache.evictAll();
        } finally {
            suppressEvictionPressure = false;
        }
    }

    private void scheduleCachePressureRetry(int desiredTier) {
        if (cachePressureRetryScheduled) {
            return;
        }
        if (cachePressureRetries >= 2) {
            if (desiredTier >= 3 && bitmapCache.maxSize() < 48 * 1024) {
                downgradeTierOnSmallCache = true;
                cachePressureRetries = 0;
                invalidate();
            }
            return;
        }
        cachePressureRetries++;
        cachePressureRetryScheduled = true;
        long elapsed = android.os.SystemClock.uptimeMillis() - lastCacheEvictionMs;
        long delayMs = Math.max(50L, 1520L - elapsed);
        mainHandler.removeCallbacks(cachePressureRetryRunnable);
        mainHandler.postDelayed(cachePressureRetryRunnable, delayMs);
    }

    private void triggerHud() {
        showHud = true;
        mainHandler.removeCallbacks(hideHudRunnable);
        mainHandler.postDelayed(hideHudRunnable, 1800);
    }
}

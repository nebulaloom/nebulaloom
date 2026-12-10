package com.nebulaloom.mobile;

/**
 * Pure-Java geometry helpers for Android screen sharing (deterministically unit-testable on JVM):
 * - Computes true live display dimensions from native physical panel size + Surface rotation
 *   (unaffected by Android 12–16 deprecated `Display.getRealMetrics()` returning stale portrait bounds).
 * - Detects symmetric pure-black (#000000) top/bottom letterbox bars when SurfaceFlinger or an
 *   in-app player renders a landscape video inside a portrait VirtualDisplay buffer, while never
 *   cropping normal dark-mode UIs (e.g. #0b0f19 / #020617).
 */
public final class ScreenShareGeometry {
    public static final int ROTATION_0 = 0;
    public static final int ROTATION_90 = 1;
    public static final int ROTATION_180 = 2;
    public static final int ROTATION_270 = 3;

    private ScreenShareGeometry() {}

    /**
     * Given the panel's natural physical width/height (at ROTATION_0) and current Surface rotation,
     * returns the exact live {width, height} matching what the user actually sees on screen.
     */
    public static int[] computeRotatedDisplaySize(int physicalWidth, int physicalHeight, int surfaceRotation) {
        int safeW = Math.max(320, physicalWidth);
        int safeH = Math.max(320, physicalHeight);
        boolean swapped = (surfaceRotation == ROTATION_90 || surfaceRotation == ROTATION_270);
        return swapped ? new int[] { safeH, safeW } : new int[] { safeW, safeH };
    }

    public static int alignDown16(int value, int minVal) {
        int aligned = value & ~15;
        return Math.max(minVal, aligned);
    }

    /**
     * Scales source dimensions to fit within `maxDimension`, aligning both width and height to
     * multiples of 16 pixels. Strict 16px alignment eliminates Qualcomm/MediaTek MediaCodec
     * macroblock stride corruption ("花屏") on dynamic video screen shares.
     */
    public static int[] computeScaledEvenSize(int srcW, int srcH, int densityDpi, int maxDimension) {
        int safeW = Math.max(320, srcW);
        int safeH = Math.max(320, srcH);
        int safeMax = Math.max(480, maxDimension);
        int longest = Math.max(safeW, safeH);
        double scale = longest > safeMax ? ((double) safeMax / (double) longest) : 1.0;

        int w = alignDown16((int) Math.round(safeW * scale), 256);
        int h = alignDown16((int) Math.round(safeH * scale), 256);
        int dpi = Math.max(120, Math.round((float) (Math.max(120, densityDpi) * scale)));
        return new int[] { w, h, dpi };
    }

    public static boolean isNearPureBlackRgb(int argb) {
        int r = (argb >> 16) & 0xFF;
        int g = (argb >> 8) & 0xFF;
        int b = argb & 0xFF;
        return r <= 8 && g <= 8 && b <= 8;
    }

    /**
     * Detects whether a portrait frame contains a centered wide/landscape content region surrounded
     * by massive pure-black top and bottom letterbox bars (>= 18% each).
     *
     * @param rowIsPureBlack array of length `height`, true when row `y` is pure black across sampled columns
     * @param width frame width
     * @param height frame height
     * @return {topY, cropHeight} (even-aligned) if letterbox crop should be applied, or null to keep full frame
     */
    public static int[] detectPortraitLetterboxCrop(boolean[] rowIsPureBlack, int width, int height) {
        if (rowIsPureBlack == null || rowIsPureBlack.length < height || width < 240 || height < 320) {
            return null;
        }
        // Only apply on portrait frames
        if (height <= (int) (width * 1.25)) {
            return null;
        }

        int top = 0;
        while (top < height && rowIsPureBlack[top]) {
            top++;
        }
        int bottom = height - 1;
        while (bottom > top && rowIsPureBlack[bottom]) {
            bottom--;
        }

        int minBarPx = (int) (height * 0.18);
        int bottomBar = (height - 1) - bottom;
        if (top < minBarPx || bottomBar < minBarPx) {
            return null;
        }

        int contentH = bottom - top + 1;
        if (contentH < 160) {
            return null;
        }
        // Only crop when remaining active region is clearly landscape / wide (> 1.15 aspect ratio)
        if ((double) width / (double) contentH < 1.15) {
            return null;
        }

        // Align to 16-pixel boundaries so hardware/software WebRTC encoders never hit stride glitches
        int alignedTop = top & ~15;
        int rawH = Math.min(height - alignedTop, contentH + (top - alignedTop));
        int alignedH = rawH & ~15;
        if (alignedH < 176) {
            return null;
        }
        return new int[] { alignedTop, alignedH };
    }

    /**
     * Prevents per-frame letterbox crop jitter (e.g. from subtitles or dark scene fades) from
     * constantly resizing the output canvas and resetting the WebRTC video encoder mid-stream.
     */
    public static final class CropStabilizer {
        private static final int SWITCH_THRESHOLD_FRAMES = 3;
        private static final int STICKY_TOLERANCE_PX = 32;

        private int[] lockedCrop = null;
        private int[] pendingCrop = null;
        private int pendingCount = 0;

        public synchronized void reset() {
            lockedCrop = null;
            pendingCrop = null;
            pendingCount = 0;
        }

        public synchronized int[] update(int[] candidate, int frameHeight) {
            // If locked crop still fits and candidate is within sticky tolerance, keep exact locked bounds
            if (lockedCrop != null && candidate != null) {
                boolean nearTop = Math.abs(candidate[0] - lockedCrop[0]) <= STICKY_TOLERANCE_PX;
                boolean nearH = Math.abs(candidate[1] - lockedCrop[1]) <= STICKY_TOLERANCE_PX;
                if (nearTop && nearH && lockedCrop[0] + lockedCrop[1] <= frameHeight) {
                    pendingCrop = null;
                    pendingCount = 0;
                    return lockedCrop;
                }
            }
            if (lockedCrop == null && candidate == null) {
                pendingCrop = null;
                pendingCount = 0;
                return null;
            }

            // Require consecutive stable frames before entering, resizing, or exiting crop mode
            if (sameTarget(pendingCrop, candidate)) {
                pendingCount++;
            } else {
                pendingCrop = candidate != null ? new int[] { candidate[0], candidate[1] } : null;
                pendingCount = 1;
            }

            if (pendingCount >= SWITCH_THRESHOLD_FRAMES) {
                lockedCrop = pendingCrop != null ? new int[] { pendingCrop[0], pendingCrop[1] } : null;
                pendingCrop = null;
                pendingCount = 0;
            }

            if (lockedCrop != null && lockedCrop[0] + lockedCrop[1] <= frameHeight) {
                return lockedCrop;
            }
            return null;
        }

        private static boolean sameTarget(int[] a, int[] b) {
            if (a == null && b == null) return true;
            if (a == null || b == null) return false;
            return Math.abs(a[0] - b[0]) <= STICKY_TOLERANCE_PX
                && Math.abs(a[1] - b[1]) <= STICKY_TOLERANCE_PX;
        }
    }
}

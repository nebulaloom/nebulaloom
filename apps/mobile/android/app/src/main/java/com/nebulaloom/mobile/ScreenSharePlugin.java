package com.nebulaloom.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.WindowManager;

import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Pro Native Android Screen Share plugin for NebulaLoom (DingTalk/Feishu-class experience):
 * - MediaProjection + VirtualDisplay + 3-buffer ImageReader (prevents 60fps video frame drops)
 * - Automatic Landscape <-> Portrait hot-resize via DisplayListener + Android 14+ onCapturedContentResize
 *   (no re-authorization or reconnect needed when rotating into fullscreen video apps!)
 * - Optional Android 10+ AudioPlaybackCapture (captures internal video/music app audio while
 *   excluding USAGE_VOICE_COMMUNICATION so meeting voices never echo!)
 */
@CapacitorPlugin(name = "NebulaLoomScreenShare")
public class ScreenSharePlugin extends Plugin {
    private static final int AUDIO_SAMPLE_RATE = 48000;
    private static final int AUDIO_CHANNELS = 2;

    private MediaProjection mediaProjection;
    private MediaProjection.Callback projectionCallback;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private DisplayManager.DisplayListener displayListener;
    private HandlerThread captureThread;
    private Handler captureHandler;

    private AudioRecord audioRecord;
    private Thread audioThread;
    private final AtomicBoolean audioRunning = new AtomicBoolean(false);

    private final AtomicBoolean active = new AtomicBoolean(false);
    private final AtomicBoolean encodingFrame = new AtomicBoolean(false);

    private int maxDimension = 1280;
    private int capWidth = 720;
    private int capHeight = 1280;
    private int capDpi = 240;
    private int lastDisplayRotation = -1;
    private int jpegQuality = 90;
    private long minFrameIntervalMs = 66;
    private long lastFrameSentMs = 0;
    private boolean wantShareAudio = false;
    private Runnable orientationPollTask;
    private final ScreenShareGeometry.CropStabilizer cropStabilizer = new ScreenShareGeometry.CropStabilizer();

    private void ensureCaptureThread() {
        if (captureThread == null || !captureThread.isAlive()) {
            captureThread = new HandlerThread("NebulaLoomScreenCapture");
            captureThread.start();
            captureHandler = new Handler(captureThread.getLooper());
        }
    }

    /**
     * Reads the TRUE live rotated display dimensions ({width, height, densityDpi, rotation}).
     * Uses `Display.getMode()` physical panel dimensions + `Display.getRotation()` so Android 12–16
     * (where deprecated `Display.getRealMetrics()` often returns stale portrait bounds while a video
     * app enters fullscreen landscape in the foreground) ALWAYS reports true landscape dimensions.
     */
    private int[] readLiveDisplaySpec() {
        DisplayManager dm = (DisplayManager) getContext().getSystemService(Context.DISPLAY_SERVICE);
        Display display = dm != null ? dm.getDisplay(Display.DEFAULT_DISPLAY) : null;
        if (display == null) {
            WindowManager wm = (WindowManager) getContext().getSystemService(Context.WINDOW_SERVICE);
            if (wm != null) {
                //noinspection deprecation
                display = wm.getDefaultDisplay();
            }
        }

        DisplayMetrics metrics = new DisplayMetrics();
        if (display != null) {
            //noinspection deprecation
            display.getRealMetrics(metrics);
        } else {
            metrics = getContext().getResources().getDisplayMetrics();
        }

        int dpi = Math.max(120, metrics.densityDpi);
        if (display == null) {
            return new int[] {
                Math.max(320, metrics.widthPixels),
                Math.max(320, metrics.heightPixels),
                dpi,
                ScreenShareGeometry.ROTATION_0
            };
        }

        int rotation = display.getRotation();
        int physW = 0;
        int physH = 0;
        try {
            Display.Mode mode = display.getMode();
            if (mode != null) {
                physW = mode.getPhysicalWidth();
                physH = mode.getPhysicalHeight();
            }
        } catch (Throwable ignored) {}

        if (physW > 0 && physH > 0) {
            int[] rotated = ScreenShareGeometry.computeRotatedDisplaySize(physW, physH, rotation);
            return new int[] { rotated[0], rotated[1], dpi, rotation };
        }

        // Fallback when Display.Mode is unavailable: orient metrics according to Surface rotation
        int mW = Math.max(320, metrics.widthPixels);
        int mH = Math.max(320, metrics.heightPixels);
        boolean isLandscapeRot =
            (rotation == ScreenShareGeometry.ROTATION_90 || rotation == ScreenShareGeometry.ROTATION_270);
        if (isLandscapeRot && mH > mW) {
            return new int[] { mH, mW, dpi, rotation };
        }
        return new int[] { mW, mH, dpi, rotation };
    }

    private int[] computeTargetSize(int srcW, int srcH, int densityDpi) {
        return ScreenShareGeometry.computeScaledEvenSize(srcW, srcH, densityDpi, maxDimension);
    }

    private void computeInitialDimensions() {
        int[] spec = readLiveDisplaySpec();
        lastDisplayRotation = spec[3];
        int[] sz = computeTargetSize(spec[0], spec[1], spec[2]);
        capWidth = sz[0];
        capHeight = sz[1];
        capDpi = sz[2];
    }

    private Bitmap cropPureBlackLetterboxIfNeeded(Bitmap bmp) {
        int w = bmp.getWidth();
        int h = bmp.getHeight();
        if (h <= (int) (w * 1.25) || w < 240 || h < 320) {
            cropStabilizer.reset();
            return bmp;
        }
        int samples = 12;
        int[] xs = new int[samples];
        for (int i = 0; i < samples; i++) {
            xs[i] = Math.min(w - 1, Math.max(0, (int) (((i + 0.5) * w) / samples)));
        }
        boolean[] rowBlack = new boolean[h];
        for (int y = 0; y < h; y += 2) {
            boolean allBlack = true;
            for (int x : xs) {
                if (!ScreenShareGeometry.isNearPureBlackRgb(bmp.getPixel(x, y))) {
                    allBlack = false;
                    break;
                }
            }
            rowBlack[y] = allBlack;
            if (y + 1 < h) {
                rowBlack[y + 1] = allBlack;
            }
        }
        int[] rawCrop = ScreenShareGeometry.detectPortraitLetterboxCrop(rowBlack, w, h);
        int[] crop = cropStabilizer.update(rawCrop, h);
        if (crop == null) {
            return bmp;
        }
        try {
            Bitmap cropped = Bitmap.createBitmap(bmp, 0, crop[0], w, crop[1]);
            bmp.recycle();
            return cropped;
        } catch (Throwable ignored) {
            return bmp;
        }
    }

    private ImageReader createImageReaderForSize(int width, int height) {
        // 3 buffers prevent stalls when capturing 60fps hardware SurfaceView video apps
        ImageReader reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 3);
        reader.setOnImageAvailableListener(r -> {
            if (!active.get()) return;
            Image image = null;
            try {
                image = r.acquireLatestImage();
                if (image == null) return;

                long now = System.currentTimeMillis();
                if (now - lastFrameSentMs < minFrameIntervalMs) {
                    return;
                }
                if (!encodingFrame.compareAndSet(false, true)) {
                    return;
                }
                lastFrameSentMs = now;

                try {
                    int imgW = image.getWidth();
                    int imgH = image.getHeight();
                    Image.Plane plane = image.getPlanes()[0];
                    ByteBuffer buffer = plane.getBuffer();
                    buffer.rewind();
                    int pixelStride = plane.getPixelStride();
                    int rowStride = plane.getRowStride();
                    int rowPadding = Math.max(0, rowStride - pixelStride * imgW);
                    int paddedWidth = Math.max(imgW, imgW + (pixelStride > 0 ? rowPadding / pixelStride : 0));

                    Bitmap fullBitmap = Bitmap.createBitmap(paddedWidth, imgH, Bitmap.Config.ARGB_8888);
                    fullBitmap.copyPixelsFromBuffer(buffer);
                    Bitmap finalBitmap = fullBitmap;
                    if (paddedWidth != imgW) {
                        finalBitmap = Bitmap.createBitmap(fullBitmap, 0, 0, imgW, imgH);
                        fullBitmap.recycle();
                    }
                    finalBitmap = cropPureBlackLetterboxIfNeeded(finalBitmap);
                    int outW = finalBitmap.getWidth();
                    int outH = finalBitmap.getHeight();

                    ByteArrayOutputStream baos = new ByteArrayOutputStream(64 * 1024);
                    finalBitmap.compress(Bitmap.CompressFormat.JPEG, jpegQuality, baos);
                    finalBitmap.recycle();

                    String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
                    JSObject frame = new JSObject();
                    frame.put("data", b64);
                    frame.put("width", outW);
                    frame.put("height", outH);
                    notifyListeners("screenFrame", frame);
                } finally {
                    encodingFrame.set(false);
                }
            } catch (Exception ignored) {
                encodingFrame.set(false);
            } finally {
                if (image != null) {
                    try {
                        image.close();
                    } catch (Exception ignored) {}
                }
            }
        }, captureHandler);
        return reader;
    }

    private synchronized void hotResizeCapture(int srcW, int srcH, int densityDpi) {
        if (!active.get() || virtualDisplay == null) return;
        int[] sz = computeTargetSize(srcW, srcH, densityDpi);
        int newW = sz[0];
        int newH = sz[1];
        int newDpi = sz[2];
        if (newW == capWidth && newH == capHeight) return;

        ImageReader oldReader = imageReader;
        try {
            ImageReader nextReader = createImageReaderForSize(newW, newH);
            capWidth = newW;
            capHeight = newH;
            capDpi = newDpi;
            cropStabilizer.reset();
            imageReader = nextReader;
            // Detach old surface first so SurfaceFlinger immediately adopts the rotated buffer geometry
            virtualDisplay.setSurface(null);
            virtualDisplay.resize(newW, newH, newDpi);
            virtualDisplay.setSurface(nextReader.getSurface());
            if (oldReader != null) {
                try {
                    oldReader.setOnImageAvailableListener(null, null);
                    oldReader.close();
                } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {
            // Keep previous capture intact if OEM ROM rejects mid-flight resize
        }
    }

    private void checkLiveOrientationAndResize() {
        if (!active.get()) return;
        int[] spec = readLiveDisplaySpec();
        int rot = spec[3];
        if (rot != lastDisplayRotation) {
            lastDisplayRotation = rot;
            hotResizeCapture(spec[0], spec[1], spec[2]);
        }
    }

    private void registerOrientationListener() {
        DisplayManager dm = (DisplayManager) getContext().getSystemService(Context.DISPLAY_SERVICE);
        if (dm != null && displayListener == null) {
            displayListener = new DisplayManager.DisplayListener() {
                @Override
                public void onDisplayAdded(int displayId) {}

                @Override
                public void onDisplayRemoved(int displayId) {}

                @Override
                public void onDisplayChanged(int displayId) {
                    if (displayId != Display.DEFAULT_DISPLAY || !active.get()) return;
                    checkLiveOrientationAndResize();
                }
            };
            dm.registerDisplayListener(displayListener, captureHandler);
        }
        // Lightweight 450ms rotation poller catches forced-landscape video apps even when system auto-rotate is off
        if (captureHandler != null && orientationPollTask == null) {
            orientationPollTask = new Runnable() {
                @Override
                public void run() {
                    if (!active.get()) return;
                    checkLiveOrientationAndResize();
                    if (active.get() && captureHandler != null) {
                        captureHandler.postDelayed(this, 450L);
                    }
                }
            };
            captureHandler.postDelayed(orientationPollTask, 450L);
        }
    }

    private void unregisterOrientationListener() {
        if (captureHandler != null && orientationPollTask != null) {
            captureHandler.removeCallbacks(orientationPollTask);
        }
        orientationPollTask = null;
        DisplayManager dm = (DisplayManager) getContext().getSystemService(Context.DISPLAY_SERVICE);
        if (dm != null && displayListener != null) {
            try {
                dm.unregisterDisplayListener(displayListener);
            } catch (Exception ignored) {}
        }
        displayListener = null;
    }

    private boolean startPlaybackAudioCapture(MediaProjection projection) {
        if (!wantShareAudio || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return false;
        }
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        try {
            AudioPlaybackCaptureConfiguration config =
                new AudioPlaybackCaptureConfiguration.Builder(projection)
                    .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                    .addMatchingUsage(AudioAttributes.USAGE_GAME)
                    .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                    .build();

            AudioFormat format = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(AUDIO_SAMPLE_RATE)
                .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
                .build();

            int minBuf = AudioRecord.getMinBufferSize(
                AUDIO_SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_STEREO,
                AudioFormat.ENCODING_PCM_16BIT
            );
            int chunkBytes = (AUDIO_SAMPLE_RATE / 50) * AUDIO_CHANNELS * 2; // 20ms stereo 16-bit PCM (3840B)
            int bufSize = Math.max(minBuf * 2, chunkBytes * 4);

            AudioRecord rec = new AudioRecord.Builder()
                .setAudioFormat(format)
                .setBufferSizeInBytes(bufSize)
                .setAudioPlaybackCaptureConfig(config)
                .build();

            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                rec.release();
                return false;
            }
            rec.startRecording();
            audioRecord = rec;
            audioRunning.set(true);

            audioThread = new Thread(() -> {
                byte[] chunk = new byte[chunkBytes];
                while (audioRunning.get() && active.get()) {
                    try {
                        int read = rec.read(chunk, 0, chunk.length);
                        if (read > 0) {
                            byte[] slice = (read == chunk.length)
                                ? chunk
                                : java.util.Arrays.copyOf(chunk, read);
                            String b64 = Base64.encodeToString(slice, Base64.NO_WRAP);
                            JSObject ev = new JSObject();
                            ev.put("data", b64);
                            ev.put("sampleRate", AUDIO_SAMPLE_RATE);
                            ev.put("channels", AUDIO_CHANNELS);
                            notifyListeners("screenAudioFrame", ev);
                        }
                    } catch (Exception ignored) {
                        if (!audioRunning.get()) break;
                    }
                }
            }, "NebulaLoomScreenAudio");
            audioThread.setDaemon(true);
            audioThread.start();
            return true;
        } catch (Exception ignored) {
            stopPlaybackAudioCapture();
            return false;
        }
    }

    private void stopPlaybackAudioCapture() {
        audioRunning.set(false);
        if (audioRecord != null) {
            try {
                audioRecord.stop();
            } catch (Exception ignored) {}
            try {
                audioRecord.release();
            } catch (Exception ignored) {}
            audioRecord = null;
        }
        if (audioThread != null) {
            audioThread.interrupt();
            audioThread = null;
        }
    }

    @PluginMethod
    public void isSupported(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("supported", true);
        ret.put("supportsAudioCapture", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        ret.put("supportsAutoRotate", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void startCapture(PluginCall call) {
        if (active.get()) {
            JSObject ret = new JSObject();
            ret.put("width", capWidth);
            ret.put("height", capHeight);
            ret.put("audioActive", audioRunning.get());
            ret.put("alreadyActive", true);
            call.resolve(ret);
            return;
        }

        maxDimension = Math.max(480, Math.min(1440, call.getInt("maxDimension", 1280)));
        int fps = Math.max(6, Math.min(24, call.getInt("fps", 15)));
        jpegQuality = Math.max(60, Math.min(95, call.getInt("quality", 90)));
        wantShareAudio = Boolean.TRUE.equals(call.getBoolean("shareAudio", false));
        minFrameIntervalMs = Math.max(40, 1000L / fps);
        cropStabilizer.reset();
        computeInitialDimensions();

        MediaProjectionManager mgr =
            (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (mgr == null) {
            call.reject("当前设备不支持 Android 屏幕采集服务");
            return;
        }

        Intent captureIntent = mgr.createScreenCaptureIntent();
        startActivityForResult(call, captureIntent, "handleScreenCaptureResult");
    }

    @ActivityCallback
    public void handleScreenCaptureResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("已取消屏幕共享授权");
            return;
        }

        final int resultCode = result.getResultCode();
        final Intent data = result.getData();

        ensureCaptureThread();
        ScreenShareForegroundService.prepareStart();
        Intent svcIntent = new Intent(getContext(), ScreenShareForegroundService.class);
        try {
            ContextCompat.startForegroundService(getContext(), svcIntent);
        } catch (Exception e) {
            call.reject("无法启动屏幕共享前台服务: " + e.getMessage(), e);
            return;
        }

        captureHandler.post(() -> startProjectionInternal(call, resultCode, data));
    }

    private void startProjectionInternal(PluginCall call, int resultCode, Intent data) {
        try {
            if (!ScreenShareForegroundService.awaitStarted(3_000)) {
                throw new IllegalStateException("屏幕共享前台服务启动超时");
            }

            MediaProjectionManager mgr =
                (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            if (mgr == null) {
                throw new IllegalStateException("无法获取 MediaProjectionManager");
            }

            MediaProjection projection = mgr.getMediaProjection(resultCode, data);
            if (projection == null) {
                throw new IllegalStateException("系统未返回屏幕共享会话");
            }

            mediaProjection = projection;
            projectionCallback = new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    stopCaptureInternal("system_stopped", true);
                }

                @Override
                public void onCapturedContentResize(int width, int height) {
                    if (width > 0 && height > 0 && active.get()) {
                        int[] spec = readLiveDisplaySpec();
                        lastDisplayRotation = spec[3];
                        hotResizeCapture(width, height, spec[2]);
                    }
                }
            };
            mediaProjection.registerCallback(projectionCallback, captureHandler);

            imageReader = createImageReaderForSize(capWidth, capHeight);
            virtualDisplay = mediaProjection.createVirtualDisplay(
                "NebulaLoomScreenShare",
                capWidth,
                capHeight,
                capDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader.getSurface(),
                null,
                captureHandler
            );

            active.set(true);
            lastFrameSentMs = 0;
            registerOrientationListener();
            boolean audioActive = startPlaybackAudioCapture(projection);

            JSObject ret = new JSObject();
            ret.put("width", capWidth);
            ret.put("height", capHeight);
            ret.put("audioActive", audioActive);
            call.resolve(ret);
        } catch (Exception e) {
            stopCaptureInternal("error", false);
            call.reject(
                "启动屏幕共享失败: " + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()),
                e
            );
        }
    }

    @PluginMethod
    public void stopCapture(PluginCall call) {
        stopCaptureInternal("user_stopped", false);
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    private synchronized void stopCaptureInternal(String reason, boolean emitStopped) {
        boolean wasActive = active.getAndSet(false);
        cropStabilizer.reset();
        unregisterOrientationListener();
        stopPlaybackAudioCapture();
        if (virtualDisplay != null) {
            try {
                virtualDisplay.release();
            } catch (Exception ignored) {}
            virtualDisplay = null;
        }
        if (imageReader != null) {
            try {
                imageReader.setOnImageAvailableListener(null, null);
                imageReader.close();
            } catch (Exception ignored) {}
            imageReader = null;
        }
        if (mediaProjection != null) {
            try {
                if (projectionCallback != null) {
                    mediaProjection.unregisterCallback(projectionCallback);
                }
            } catch (Exception ignored) {}
            try {
                mediaProjection.stop();
            } catch (Exception ignored) {}
            mediaProjection = null;
            projectionCallback = null;
        }
        try {
            getContext().stopService(new Intent(getContext(), ScreenShareForegroundService.class));
        } catch (Exception ignored) {}

        if (emitStopped && wasActive) {
            JSObject payload = new JSObject();
            payload.put("reason", reason);
            notifyListeners("screenStopped", payload);
        }
    }

    @Override
    protected void handleOnDestroy() {
        stopCaptureInternal("destroy", false);
        if (captureThread != null) {
            captureThread.quitSafely();
            captureThread = null;
            captureHandler = null;
        }
        super.handleOnDestroy();
    }
}

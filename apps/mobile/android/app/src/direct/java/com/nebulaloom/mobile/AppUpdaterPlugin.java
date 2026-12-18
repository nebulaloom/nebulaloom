package com.nebulaloom.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Native Android in-app APK updater for NebulaLoom:
 * - Downloads the signed release APK in-app with live progress events (`downloadProgress`)
 * - Requires SHA-256, package identity, signing continuity and an increasing version code
 * - Requests Android 8+ "Install unknown apps" permission cleanly for this package if needed
 * - Launches the native Android system package installer directly via FileProvider
 */
@CapacitorPlugin(name = "NebulaLoomUpdater")
public class AppUpdaterPlugin extends Plugin {
    private static final int MAX_REDIRECTS = 8;
    private static final int CONNECT_TIMEOUT_MS = 12_000;
    private static final int JSON_TIMEOUT_MS = 8_000;
    private static final int READ_TIMEOUT_MS = 60_000;
    private static final int MAX_JSON_BYTES = 1024 * 1024;
    private final ExecutorService executor = Executors.newFixedThreadPool(2);
    private final AtomicBoolean downloadInProgress = new AtomicBoolean(false);

    private HttpURLConnection openFollowingRedirects(String urlStr, String acceptHeader, int readTimeoutMs) throws Exception {
        return openFollowingRedirects(urlStr, acceptHeader, CONNECT_TIMEOUT_MS, readTimeoutMs);
    }

    private HttpURLConnection openFollowingRedirects(
        String urlStr,
        String acceptHeader,
        int connectTimeoutMs,
        int readTimeoutMs
    ) throws Exception {
        String currentUrl = urlStr;
        for (int hops = 0; hops < MAX_REDIRECTS; hops++) {
            URL url = new URL(currentUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setRequestProperty("User-Agent", "NebulaLoom-Android-Updater/1.0");
            conn.setRequestProperty("Accept", acceptHeader);

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                || code == HttpURLConnection.HTTP_MOVED_TEMP
                || code == HttpURLConnection.HTTP_SEE_OTHER
                || code == 307
                || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new IllegalStateException("重定向响应缺少 Location 地址");
                }
                currentUrl = new URL(url, location).toString();
                continue;
            }
            if (code < 200 || code >= 300) {
                conn.disconnect();
                throw new IllegalStateException("请求失败 (HTTP " + code + ")");
            }
            return conn;
        }
        throw new IllegalStateException("请求重定向次数过多");
    }

    private File getUpdatesDir() {
        File dir = new File(getContext().getCacheDir(), "updates");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private String sanitizeFileName(String raw) {
        String cleaned = (raw == null ? "" : raw.trim()).replaceAll("[^a-zA-Z0-9._-]", "_");
        if (cleaned.isEmpty()) {
            cleaned = "NebulaLoom-update.apk";
        }
        if (!cleaned.toLowerCase(Locale.ROOT).endsWith(".apk")) {
            cleaned = cleaned + ".apk";
        }
        return cleaned;
    }

    private boolean hasInstallPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return getContext().getPackageManager().canRequestPackageInstalls();
        }
        return true;
    }

    private void openInstallPermissionSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent intent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        }
    }

    @SuppressWarnings("deprecation")
    private void verifyUpgrade(File apkFile, String expectedSha256) throws Exception {
        if (!expectedSha256.matches("[0-9a-f]{64}")) throw new IllegalStateException("Missing APK SHA-256");
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream stream = new BufferedInputStream(new FileInputStream(apkFile))) {
            byte[] buf = new byte[16384];
            for (int n; (n = stream.read(buf)) != -1;) digest.update(buf, 0, n);
        }
        if (!expectedSha256.equals(toHex(digest.digest()))) throw new IllegalStateException("APK SHA-256 mismatch");
        PackageManager pm = getContext().getPackageManager();
        String packageName = getContext().getPackageName();
        PackageInfo installed = pm.getPackageInfo(packageName, PackageManager.GET_SIGNATURES);
        PackageInfo next = pm.getPackageArchiveInfo(apkFile.getAbsolutePath(), PackageManager.GET_SIGNATURES);
        if (next == null || !packageName.equals(next.packageName) || next.versionCode <= installed.versionCode
                || !apkFile.getName().equals("NebulaLoom-v" + next.versionName + "-android.apk")
                || installed.signatures == null || installed.signatures.length != 1 || next.signatures == null
                || next.signatures.length != 1 || !installed.signatures[0].equals(next.signatures[0])) {
            throw new IllegalStateException("APK package, version or signing certificate mismatch");
        }
    }

    private void launchApkInstaller(File apkFile) {
        Context ctx = getContext();
        Uri apkUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apkFile);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(intent);
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b));
        }
        return sb.toString();
    }

    @PluginMethod
    public void canRequestPackageInstalls(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("allowed", hasInstallPermission());
        call.resolve(ret);
    }

    @PluginMethod
    public void openUnknownSourcesSettings(PluginCall call) {
        try {
            openInstallPermissionSettings();
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("无法打开系统安装权限设置: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void installCachedApk(PluginCall call) {
        String fileName = sanitizeFileName(call.getString("fileName", "NebulaLoom-update.apk"));
        File apkFile = new File(getUpdatesDir(), fileName);
        if (!apkFile.exists() || apkFile.length() == 0) {
            call.reject("本地安装包不存在或已过期，请重新点击下载更新");
            return;
        }
        String expected = call.getString("expectedSha256", "").trim().toLowerCase(Locale.ROOT);
        if (!downloadInProgress.compareAndSet(false, true)) {
            call.reject("An update is already in progress");
            return;
        }
        executor.execute(() -> {
            try {
                verifyUpgrade(apkFile, expected);
                if (!hasInstallPermission()) {
                    openInstallPermissionSettings();
                    JSObject ret = new JSObject();
                    ret.put("status", "permission-required");
                    ret.put("fileName", fileName);
                    call.resolve(ret);
                    return;
                }
                launchApkInstaller(apkFile);
                JSObject ret = new JSObject();
                ret.put("status", "installer-launched");
                ret.put("fileName", fileName);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("无法调起系统安装程序: " + e.getMessage(), e);
            } finally {
                downloadInProgress.set(false);
            }
        });
    }

    @PluginMethod
    public void fetchJson(PluginCall call) {
        final String urlStr = call.getString("url");
        if (urlStr == null || (!urlStr.startsWith("https://") && !urlStr.startsWith("http://"))) {
            call.reject("无效的更新清单地址");
            return;
        }
        final int rawTimeout = call.getInt("timeoutMs", JSON_TIMEOUT_MS);
        final int boundedTimeout = Math.max(2_000, Math.min(20_000, rawTimeout));
        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = openFollowingRedirects(urlStr, "application/json, */*", boundedTimeout, boundedTimeout);
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                try (InputStream in = new BufferedInputStream(conn.getInputStream())) {
                    byte[] buffer = new byte[8 * 1024];
                    int read;
                    int total = 0;
                    while ((read = in.read(buffer)) != -1) {
                        total += read;
                        if (total > MAX_JSON_BYTES) {
                            throw new IllegalStateException("更新清单体积超出限制");
                        }
                        baos.write(buffer, 0, read);
                    }
                }
                JSObject ret = new JSObject();
                ret.put("body", new String(baos.toByteArray(), StandardCharsets.UTF_8));
                call.resolve(ret);
            } catch (SocketTimeoutException e) {
                call.reject("Request timed out", e);
            } catch (UnknownHostException | ConnectException e) {
                call.reject("Network unreachable: cannot connect to update source", e);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "读取更新清单失败", e);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        final String urlStr = call.getString("url");
        if (urlStr == null || (!urlStr.startsWith("https://") && !urlStr.startsWith("http://"))) {
            call.reject("无效的安装包下载地址");
            return;
        }
        final String expectedSha256 = call.getString("expectedSha256", "").trim().toLowerCase(Locale.ROOT);
        if (!expectedSha256.matches("[0-9a-f]{64}")) {
            call.reject("Missing APK SHA-256");
            return;
        }
        if (!downloadInProgress.compareAndSet(false, true)) {
            call.reject("更新包正在下载中，请稍候");
            return;
        }
        final String fileName = sanitizeFileName(call.getString("fileName", "NebulaLoom-update.apk"));

        executor.execute(() -> {
            HttpURLConnection conn = null;
            File updatesDir = getUpdatesDir();
            File tmpFile = new File(updatesDir, fileName + ".part");
            File targetFile = new File(updatesDir, fileName);

            try {
                // Clean old cached updates so app cache never grows unbounded
                File[] existing = updatesDir.listFiles();
                if (existing != null) {
                    for (File f : existing) {
                        if (!f.getName().equals(fileName)) {
                            //noinspection ResultOfMethodCallIgnored
                            f.delete();
                        }
                    }
                }
                if (tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }

                // Follow cross-host redirects cleanly (GitHub Releases -> objects.githubusercontent.com)
                conn = openFollowingRedirects(
                    urlStr,
                    "application/vnd.android.package-archive, application/octet-stream, */*",
                    READ_TIMEOUT_MS
                );

                long totalBytes = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                    ? conn.getContentLengthLong()
                    : conn.getContentLength();
                if (totalBytes < 0) totalBytes = 0;

                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long downloaded = 0;
                long lastEmitMs = 0;

                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(tmpFile)) {
                    byte[] buffer = new byte[16 * 1024];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                        downloaded += read;

                        long now = System.currentTimeMillis();
                        if (now - lastEmitMs >= 150) {
                            lastEmitMs = now;
                            int pct = totalBytes > 0
                                ? (int) Math.min(99, Math.round((downloaded * 100.0) / totalBytes))
                                : 0;
                            JSObject progress = new JSObject();
                            progress.put("downloaded", downloaded);
                            progress.put("total", totalBytes);
                            progress.put("percent", pct);
                            notifyListeners("downloadProgress", progress);
                        }
                    }
                    out.flush();
                }

                JSObject doneProgress = new JSObject();
                doneProgress.put("downloaded", downloaded);
                doneProgress.put("total", totalBytes > 0 ? totalBytes : downloaded);
                doneProgress.put("percent", 100);
                notifyListeners("downloadProgress", doneProgress);

                String actualSha256 = toHex(digest.digest());
                if (!expectedSha256.equals(actualSha256)) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                    call.reject("安装包 SHA-256 校验失败，文件可能已损坏，请重试");
                    return;
                }

                if (targetFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    targetFile.delete();
                }
                if (!tmpFile.renameTo(targetFile)) {
                    throw new IllegalStateException("无法保存已下载的安装包");
                }
                verifyUpgrade(targetFile, expectedSha256);

                if (!hasInstallPermission()) {
                    openInstallPermissionSettings();
                    JSObject ret = new JSObject();
                    ret.put("status", "permission-required");
                    ret.put("fileName", fileName);
                    ret.put("sha256", actualSha256);
                    call.resolve(ret);
                    return;
                }

                launchApkInstaller(targetFile);
                JSObject ret = new JSObject();
                ret.put("status", "installer-launched");
                ret.put("fileName", fileName);
                ret.put("sha256", actualSha256);
                call.resolve(ret);
            } catch (SocketTimeoutException e) {
                if (tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }
                call.reject("Request timed out", e);
            } catch (UnknownHostException | ConnectException e) {
                if (tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }
                call.reject("Network unreachable: cannot connect to update source", e);
            } catch (Exception e) {
                if (tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }
                call.reject(e.getMessage() != null ? e.getMessage() : "应用内下载失败", e);
            } finally {
                downloadInProgress.set(false);
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }
}

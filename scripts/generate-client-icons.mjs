#!/usr/bin/env node
/**
 * Deterministic NebulaLoom brand icon & splash generator (zero external npm dependencies).
 * Generates razor-sharp pixel-exact anti-aliased RGBA PNGs, Windows .ico, macOS .icns,
 * 2x high-resolution Android adaptive/legacy launcher icons & dark branded splash screens,
 * iOS AppIcon & splash screens, and Web PWA icons.
 *
 * Output targets:
 *  - apps/web/public/icons (192, 512, 1024 PWA + 360x360 Retina apple-touch-icon)
 *  - apps/desktop/src-tauri/icons (32, 128, 128@2x, 256@2x, 1024 icon.png, .ico, .icns)
 *  - apps/mobile/assets (512, 1024, 2048 master icons)
 *  - apps/mobile/android/app/src/main/res (2x adaptive foreground/background up to 864x864,
 *    2x legacy/round icons up to 384x384, and high-res dark branded splash screens)
 *  - apps/mobile/ios/App/App/Assets.xcassets (1024x1024 AppIcon + 2732x2732 dark branded splash)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

// ==================== CRC32 + Pure RGBA PNG Encoder (Sub Filter) ====================

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA (required by Tauri v2 & Android/iOS)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  // PNG Filter Type 1 (Sub): compresses smooth gradients 2-4x smaller with zero quality loss
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const srcStart = y * stride;
    raw[rowStart] = 1; // filter: Sub
    raw[rowStart + 1] = rgba[srcStart];
    raw[rowStart + 2] = rgba[srcStart + 1];
    raw[rowStart + 3] = rgba[srcStart + 2];
    raw[rowStart + 4] = rgba[srcStart + 3];
    for (let x = 4; x < stride; x++) {
      raw[rowStart + 1 + x] = (rgba[srcStart + x] - rgba[srcStart + x - 4]) & 0xff;
    }
  }
  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ==================== Pixel-Exact Anti-Aliased Vector Renderer ====================

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Signed distance to a rounded rectangle centered at (0,0) with half-size (bx,by) and radius r */
function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Sample the brand background gradient (deep indigo -> royal indigo -> violet + center cyan glow) */
function sampleBrandGradient(u, v) {
  const gradT = clamp01((u + v + 2) * 0.25);
  const glow = Math.exp(-((u * 0.95) ** 2 + ((v + 0.12) * 0.95) ** 2) * 2.1);
  return [
    30 + (109 - 30) * gradT + glow * 34,
    27 + (40 - 27) * gradT + glow * 88,
    75 + (217 - 75) * gradT + glow * 52,
  ];
}

/**
 * Sample ONLY the interlocking 4-crossing woven prism loom emblem at normalized (px, py)
 * with pixel-exact anti-aliasing half-width `aa`.
 * Returns [r, g, b, alpha] (non-premultiplied RGB, alpha in [0, 1]) and whether it sits inside a weave gap.
 */
function compositeEmblem(baseR, baseG, baseB, px, py, aa, { transparentBg = false } = {}) {
  // Rotate coordinates by +45 deg and -45 deg for the two interlocking loom loops
  const invSqrt2 = 0.7071067811865476;
  const ax = (px + py) * invSqrt2;
  const ay = (-px + py) * invSqrt2;
  const bx = (px - py) * invSqrt2;
  const by = (px + py) * invSqrt2;

  // Ring stroke SDFs: half-size (0.53, 0.235), corner radius 0.155, half-stroke 0.068
  const distBaseA = Math.abs(sdRoundedBox(ax, ay, 0.53, 0.235, 0.155));
  const distBaseB = Math.abs(sdRoundedBox(bx, by, 0.53, 0.235, 0.155));
  const dLoopA = distBaseA - 0.068;
  const dLoopB = distBaseB - 0.068;
  const dGapA = distBaseA - 0.102;
  const dGapB = distBaseB - 0.102;

  const covA = 1.0 - smoothstep(-aa, aa, dLoopA);
  const covB = 1.0 - smoothstep(-aa, aa, dLoopB);
  const gapCovA = 1.0 - smoothstep(-aa, aa, dGapA);
  const gapCovB = 1.0 - smoothstep(-aa, aa, dGapB);

  // Ribbon A gradient: crisp white -> sky-cyan (#38BDF8)
  const tA = clamp01((px + py + 1.1) / 2.2);
  const aR = 255 + (56 - 255) * tA * 0.85;
  const aG = 255 + (189 - 255) * tA * 0.85;
  const aB = 255 + (248 - 255) * tA * 0.85;

  // Ribbon B gradient: crisp white -> lavender-violet (#A78BFA)
  const tB = clamp01((-px + py + 1.1) / 2.2);
  const bR = 255 + (167 - 255) * tB * 0.82;
  const bG = 255 + (139 - 255) * tB * 0.82;
  const bB = 255 + (250 - 255) * tB * 0.82;

  // True alternating 4-crossing weave:
  // Top & Bottom quadrants (|py| >= |px|): Loop A passes OVER Loop B
  // Left & Right quadrants (|px| > |py|): Loop B passes OVER Loop A
  const aOnTop = Math.abs(py) >= Math.abs(px);
  const darkGapR = 37;
  const darkGapG = 31;
  const darkGapB = 102;

  const dCore = Math.hypot(px, py) - 0.056;
  const coreCov = 1.0 - smoothstep(-aa, aa, dCore);

  if (transparentBg) {
    // Porter-Duff source-over compositing onto transparent foreground layer (Android Adaptive Icon)
    let pr = 0;
    let pg = 0;
    let pb = 0;
    let pa = 0;

    const over = (cr, cg, cb, ca) => {
      if (ca <= 0.0001) return;
      const inv = 1 - ca;
      pr = cr * ca + pr * inv;
      pg = cg * ca + pg * inv;
      pb = cb * ca + pb * inv;
      pa = ca + pa * inv;
    };

    if (aOnTop) {
      // Loop B cut cleanly at Loop A's underpass gap so the background gradient shines through
      const bVis = covB * (1 - gapCovA);
      over(bR, bG, bB, bVis);
      over(darkGapR, darkGapG, darkGapB, gapCovA * covB * 0.65);
      over(aR, aG, aB, covA);
    } else {
      const aVis = covA * (1 - gapCovB);
      over(aR, aG, aB, aVis);
      over(darkGapR, darkGapG, darkGapB, gapCovB * covA * 0.65);
      over(bR, bG, bB, covB);
    }

    over(125, 211, 252, coreCov * 0.94);

    if (pa <= 0.0001) return [0, 0, 0, 0];
    return [
      Math.min(255, Math.max(0, Math.round(pr / pa))),
      Math.min(255, Math.max(0, Math.round(pg / pa))),
      Math.min(255, Math.max(0, Math.round(pb / pa))),
      Math.min(255, Math.max(0, Math.round(pa * 255))),
    ];
  }

  let r = baseR;
  let g = baseG;
  let b = baseB;

  const composite = (cr, cg, cb, alpha) => {
    if (alpha <= 0.0001) return;
    r = r * (1 - alpha) + cr * alpha;
    g = g * (1 - alpha) + cg * alpha;
    b = b * (1 - alpha) + cb * alpha;
  };

  if (aOnTop) {
    composite(bR, bG, bB, covB);
    if (covB > 0.005 && gapCovA > 0) composite(darkGapR, darkGapG, darkGapB, gapCovA * covB);
    composite(aR, aG, aB, covA);
  } else {
    composite(aR, aG, aB, covA);
    if (covA > 0.005 && gapCovB > 0) composite(darkGapR, darkGapG, darkGapB, gapCovB * covA);
    composite(bR, bG, bB, covB);
  }

  composite(125, 211, 252, coreCov * 0.94);
  return [r, g, b, 1];
}

/**
 * Sample full NebulaLoom emblem at normalized coordinate (u, v) in [-1, 1] x [-1, 1].
 * `mode`:
 *  - 'squircle': rounded squircle icon with transparent outer corners (macOS, Windows, Linux, Web PWA, Android legacy)
 *  - 'opaque': full-bleed square icon with no transparent corners (iOS AppIcon, Apple Touch Icon)
 *  - 'circle': circular launcher icon (Android legacy ic_launcher_round)
 *  - 'adaptive-bg': full-bleed 108dp gradient layer for Android Adaptive Icon background
 *  - 'adaptive-fg': transparent 108dp foreground layer with emblem scaled safely inside the 66dp safe zone
 */
function sampleIcon(u, v, aa, mode = 'squircle') {
  if (mode === 'adaptive-bg') {
    const [r, g, b] = sampleBrandGradient(u, v);
    return [
      Math.min(255, Math.max(0, Math.round(r))),
      Math.min(255, Math.max(0, Math.round(g))),
      Math.min(255, Math.max(0, Math.round(b))),
      255,
    ];
  }

  if (mode === 'adaptive-fg') {
    // Scale emblem by 0.78 inside 108dp adaptive canvas (max radius 0.473 < 0.611 circular safe zone,
    // fills ~71% of visible 72dp launcher mask for bold, balanced sharpness on every OEM mask shape)
    const scale = 0.78;
    const invScale = 1 / scale;
    return compositeEmblem(0, 0, 0, u * invScale, v * invScale, aa * invScale, {
      transparentBg: true,
    });
  }

  let shapeDist;
  let bgAlpha = 1.0;
  let rimDist = 0;

  if (mode === 'opaque') {
    shapeDist = sdRoundedBox(u, v, 0.96, 0.96, 0.16);
    rimDist = shapeDist;
    bgAlpha = 1.0;
  } else if (mode === 'circle') {
    shapeDist = Math.hypot(u, v) - 0.93;
    rimDist = shapeDist;
    bgAlpha = 1.0 - smoothstep(-aa, aa, shapeDist);
  } else {
    // 'squircle'
    shapeDist = sdRoundedBox(u, v, 0.91, 0.91, 0.24);
    rimDist = shapeDist;
    bgAlpha = 1.0 - smoothstep(-aa, aa, shapeDist);
  }

  if (bgAlpha <= 0.0005) {
    return [0, 0, 0, 0];
  }

  let [r, g, b] = sampleBrandGradient(u, v);

  // Crisp inner specular rim highlight
  if (mode !== 'opaque') {
    const rim = Math.exp(-Math.abs(rimDist + 0.022) * 56) * 0.17;
    r += rim * 255;
    g += rim * 255;
    b += rim * 255;
  }

  const [er, eg, eb] = compositeEmblem(r, g, b, u, v, aa, { transparentBg: false });
  return [
    Math.min(255, Math.max(0, Math.round(er))),
    Math.min(255, Math.max(0, Math.round(eg))),
    Math.min(255, Math.max(0, Math.round(eb))),
    Math.min(255, Math.max(0, Math.round(bgAlpha * 255))),
  ];
}

function renderIconRgba(size, { mode = 'squircle' } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = size <= 192 ? 4 : size <= 512 ? 3 : 2; // supersampling grid (4x4, 3x3, or 2x2)
  const invTotal = 1 / (ss * ss);
  // Pixel-exact anti-aliasing half-width (~0.55px in [-1, 1] normalized space) -> zero blur at every size!
  const aa = Math.max(0.0004, (2.0 / size) * 0.55);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      for (let sy = 0; sy < ss; sy++) {
        const v = ((y + (sy + 0.5) / ss) / size) * 2 - 1;
        for (let sx = 0; sx < ss; sx++) {
          const u = ((x + (sx + 0.5) / ss) / size) * 2 - 1;
          const [r, g, b, a] = sampleIcon(u, v, aa, mode);
          const af = a / 255;
          sr += r * af;
          sg += g * af;
          sb += b * af;
          sa += af;
        }
      }
      const avgA = sa * invTotal;
      const idx = (y * size + x) * 4;
      if (avgA > 0.0001) {
        rgba[idx] = Math.min(255, Math.round((sr * invTotal) / avgA));
        rgba[idx + 1] = Math.min(255, Math.round((sg * invTotal) / avgA));
        rgba[idx + 2] = Math.min(255, Math.round((sb * invTotal) / avgA));
        rgba[idx + 3] = Math.min(255, Math.round(avgA * 255));
      }
    }
  }
  return rgba;
}

function renderIconPng(size, opts = {}) {
  return encodePngRgba(size, size, renderIconRgba(size, opts));
}

/**
 * Fast dark branded splash screen generator (`#020617` slate-950 backdrop + subtle center indigo radial aura +
 * crisp centered NebulaLoom squircle emblem). Matches SplashScreen.backgroundColor in capacitor.config.ts.
 */
function renderSplashPng(width, height, logoSize) {
  const rgba = Buffer.alloc(width * height * 4);
  const cx = width / 2;
  const cy = height / 2;
  const glowRadius = Math.min(width, height) * 0.42;
  const invGlowSq = 1 / (glowRadius * glowRadius);

  // Fill background with deep slate #020617 + subtle radial brand glow
  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    const dy2 = dy * dy;
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const d2 = (dx * dx + dy2) * invGlowSq;
      const idx = rowOff + x * 4;
      if (d2 < 3.5) {
        const g = Math.exp(-d2 * 1.45) * 0.24;
        rgba[idx] = Math.round(2 + 67 * g);
        rgba[idx + 1] = Math.round(6 + 56 * g);
        rgba[idx + 2] = Math.round(23 + 202 * g);
        rgba[idx + 3] = 255;
      } else {
        rgba[idx] = 2;
        rgba[idx + 1] = 6;
        rgba[idx + 2] = 23;
        rgba[idx + 3] = 255;
      }
    }
  }

  // Composite crisp centered squircle icon onto splash canvas
  const logoRgba = renderIconRgba(logoSize, { mode: 'squircle' });
  const x0 = Math.round((width - logoSize) / 2);
  const y0 = Math.round((height - logoSize) / 2);
  for (let ly = 0; ly < logoSize; ly++) {
    const dy = y0 + ly;
    if (dy < 0 || dy >= height) continue;
    for (let lx = 0; lx < logoSize; lx++) {
      const dx = x0 + lx;
      if (dx < 0 || dx >= width) continue;
      const lIdx = (ly * logoSize + lx) * 4;
      const a = logoRgba[lIdx + 3] / 255;
      if (a <= 0.001) continue;
      const dIdx = (dy * width + dx) * 4;
      const inv = 1 - a;
      rgba[dIdx] = Math.round(logoRgba[lIdx] * a + rgba[dIdx] * inv);
      rgba[dIdx + 1] = Math.round(logoRgba[lIdx + 1] * a + rgba[dIdx + 1] * inv);
      rgba[dIdx + 2] = Math.round(logoRgba[lIdx + 2] * a + rgba[dIdx + 2] * inv);
      rgba[dIdx + 3] = 255;
    }
  }

  return encodePngRgba(width, height, rgba);
}

// ==================== Windows .ICO Encoder (PNG-in-ICO) ====================

function encodeIco(pngEntries) {
  const count = pngEntries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;
  for (const { size, png } of pngEntries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0; // palette
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += png.length;
  }
  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.png)]);
}

// ==================== macOS .ICNS Encoder ====================

function buildIcns(outPath, pngBySize) {
  if (process.platform === 'darwin') {
    const tmp = mkdtempSync(join(tmpdir(), 'nebulaloom-iconset-'));
    try {
      const iconset = join(tmp, 'NebulaLoom.iconset');
      mkdirSync(iconset, { recursive: true });
      const mapping = [
        ['icon_16x16.png', 16],
        ['icon_16x16@2x.png', 32],
        ['icon_32x32.png', 32],
        ['icon_32x32@2x.png', 64],
        ['icon_128x128.png', 128],
        ['icon_128x128@2x.png', 256],
        ['icon_256x256.png', 256],
        ['icon_256x256@2x.png', 512],
        ['icon_512x512.png', 512],
        ['icon_512x512@2x.png', 1024],
      ];
      for (const [name, sz] of mapping) {
        writeFileSync(join(iconset, name), pngBySize.get(sz));
      }
      execFileSync('iconutil', ['-c', 'icns', iconset, '-o', outPath]);
      return;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  // Pure JS fallback (valid ICNS with modern PNG-based ostypes)
  const chunks = [
    ['icp4', pngBySize.get(16)],
    ['icp5', pngBySize.get(32)],
    ['icp6', pngBySize.get(64)],
    ['ic07', pngBySize.get(128)],
    ['ic08', pngBySize.get(256)],
    ['ic09', pngBySize.get(512)],
    ['ic10', pngBySize.get(1024)],
  ].map(([type, png]) => {
    const h = Buffer.alloc(8);
    h.write(type, 0, 4, 'ascii');
    h.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([h, png]);
  });
  const totalLen = 8 + chunks.reduce((acc, c) => acc + c.length, 0);
  const fileHeader = Buffer.alloc(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(totalLen, 4);
  writeFileSync(outPath, Buffer.concat([fileHeader, ...chunks]));
}

// ==================== Main Generator ====================

function main() {
  const squircleSizes = [16, 32, 48, 64, 96, 128, 144, 192, 256, 288, 384, 512, 1024];
  const pngBySize = new Map();
  for (const sz of squircleSizes) {
    pngBySize.set(sz, renderIconPng(sz, { mode: 'squircle' }));
  }

  const opaque360 = renderIconPng(360, { mode: 'opaque' });
  const opaque1024 = renderIconPng(1024, { mode: 'opaque' });
  const opaque2048 = renderIconPng(2048, { mode: 'opaque' });

  // 1. Web PWA icons (2x high-resolution: 192, 512, 1024 + 360x360 Retina apple-touch-icon)
  const webIconsDir = join(ROOT, 'apps/web/public/icons');
  mkdirSync(webIconsDir, { recursive: true });
  writeFileSync(join(webIconsDir, 'icon-192.png'), pngBySize.get(192));
  writeFileSync(join(webIconsDir, 'icon-512.png'), pngBySize.get(512));
  writeFileSync(join(webIconsDir, 'icon-1024.png'), pngBySize.get(1024));
  writeFileSync(join(webIconsDir, 'apple-touch-icon.png'), opaque360);

  // 2. Desktop Tauri v2 icons (razor-sharp 1024x1024 icon.png + 16..1024 .icns + .ico)
  const tauriIconsDir = join(ROOT, 'apps/desktop/src-tauri/icons');
  mkdirSync(tauriIconsDir, { recursive: true });
  writeFileSync(join(tauriIconsDir, '32x32.png'), pngBySize.get(32));
  writeFileSync(join(tauriIconsDir, '128x128.png'), pngBySize.get(128));
  writeFileSync(join(tauriIconsDir, '128x128@2x.png'), pngBySize.get(256));
  writeFileSync(join(tauriIconsDir, 'icon.png'), pngBySize.get(1024));
  writeFileSync(
    join(tauriIconsDir, 'icon.ico'),
    encodeIco([16, 32, 48, 64, 128, 256].map((size) => ({ size, png: pngBySize.get(size) })))
  );
  buildIcns(join(tauriIconsDir, 'icon.icns'), pngBySize);

  // 3. Mobile master assets (512, 1024, 2048)
  const mobileAssetsDir = join(ROOT, 'apps/mobile/assets');
  mkdirSync(mobileAssetsDir, { recursive: true });
  writeFileSync(join(mobileAssetsDir, 'icon-512.png'), pngBySize.get(512));
  writeFileSync(join(mobileAssetsDir, 'icon-1024.png'), opaque1024);
  writeFileSync(join(mobileAssetsDir, 'icon-2048.png'), opaque2048);

  // 4. Android mipmap launcher icons (2x UHD resolution across all buckets!)
  //    - Legacy & Round ic_launcher: 2x of 48dp (96 -> 384px)
  //    - Adaptive foreground & background (108dp canvas): 2x of 108dp (216 -> 864px, 4.5x vs old 48..192px!)
  const androidRes = join(ROOT, 'apps/mobile/android/app/src/main/res');
  if (existsSync(androidRes)) {
    const densities = [
      { folder: 'mipmap-mdpi', legacy: 96, adaptive: 216 },
      { folder: 'mipmap-hdpi', legacy: 144, adaptive: 324 },
      { folder: 'mipmap-xhdpi', legacy: 192, adaptive: 432 },
      { folder: 'mipmap-xxhdpi', legacy: 288, adaptive: 648 },
      { folder: 'mipmap-xxxhdpi', legacy: 384, adaptive: 864 },
    ];
    for (const { folder, legacy, adaptive } of densities) {
      const dir = join(androidRes, folder);
      if (!existsSync(dir)) continue;
      writeFileSync(join(dir, 'ic_launcher.png'), pngBySize.get(legacy));
      writeFileSync(join(dir, 'ic_launcher_round.png'), renderIconPng(legacy, { mode: 'circle' }));
      writeFileSync(join(dir, 'ic_launcher_background.png'), renderIconPng(adaptive, { mode: 'adaptive-bg' }));
      writeFileSync(join(dir, 'ic_launcher_foreground.png'), renderIconPng(adaptive, { mode: 'adaptive-fg' }));
    }

    // Android dark branded splash screens (replaces default blank white Capacitor placeholder)
    const androidSplashes = [
      ['drawable', 480, 320, 128],
      ['drawable-port-mdpi', 320, 480, 128],
      ['drawable-port-hdpi', 480, 800, 192],
      ['drawable-port-xhdpi', 720, 1280, 256],
      ['drawable-port-xxhdpi', 960, 1600, 360],
      ['drawable-port-xxxhdpi', 1280, 1920, 448],
      ['drawable-land-mdpi', 480, 320, 128],
      ['drawable-land-hdpi', 800, 480, 192],
      ['drawable-land-xhdpi', 1280, 720, 256],
      ['drawable-land-xxhdpi', 1600, 960, 360],
      ['drawable-land-xxxhdpi', 1920, 1280, 448],
    ];
    for (const [folder, w, h, logoSz] of androidSplashes) {
      const dir = join(androidRes, folder);
      if (!existsSync(dir)) continue;
      writeFileSync(join(dir, 'splash.png'), renderSplashPng(w, h, logoSz));
    }
  }

  // 5. iOS AppIcon (1024x1024 razor-sharp) & dark branded Splash.imageset (2732x2732)
  const iosAppIcon = join(ROOT, 'apps/mobile/ios/App/App/Assets.xcassets/AppIcon.appiconset');
  if (existsSync(iosAppIcon)) {
    writeFileSync(join(iosAppIcon, 'AppIcon-512@2x.png'), opaque1024);
  }
  const iosSplashDir = join(ROOT, 'apps/mobile/ios/App/App/Assets.xcassets/Splash.imageset');
  if (existsSync(iosSplashDir)) {
    const iosSplashPng = renderSplashPng(2732, 2732, 560);
    for (const name of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
      if (existsSync(join(iosSplashDir, name))) {
        writeFileSync(join(iosSplashDir, name), iosSplashPng);
      }
    }
  }

  console.log('✅ Generated 2x crisp NebulaLoom icons & splash screens for Web, Desktop (PNG/ICO/ICNS), Android, and iOS.');
}

main();

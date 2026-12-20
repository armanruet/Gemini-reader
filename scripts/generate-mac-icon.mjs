import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZE = 1024;

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function roundedRectSDF(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

const pixels = Buffer.alloc(SIZE * SIZE * 4);

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const u = x / SIZE;
    const v = y / SIZE;

    // Rounded macOS squircle icon bounds
    const dBg = roundedRectSDF(x + 0.5, y + 0.5, SIZE / 2, SIZE / 2, SIZE * 0.42, SIZE * 0.42, SIZE * 0.19);
    const alphaBg = 1 - smoothstep(-1.5, 1.5, dBg);
    if (alphaBg <= 0.001) continue;

    // Rich sapphire -> royal indigo -> azure gradient
    const t = Math.min(1, Math.max(0, u * 0.55 + v * 0.55));
    let r = 28 * (1 - t) + 38 * t;
    let g = 66 * (1 - t) + 140 * t;
    let b = 205 * (1 - t) + 242 * t;

    // Soft top radial glow
    const glowDist = Math.hypot(u - 0.5, v - 0.14);
    const glow = Math.max(0, 1 - glowDist / 0.58) ** 2 * 0.22;
    r += (255 - r) * glow;
    g += (255 - g) * glow;
    b += (255 - b) * glow;

    // 4-point Gemini star centered around (0.5, 0.34)
    const sx = (u - 0.5) / 0.165;
    const sy = (v - 0.33) / 0.165;
    const starVal = Math.pow(Math.abs(sx), 0.58) + Math.pow(Math.abs(sy), 0.58);
    const starAlpha = 1 - smoothstep(0.96, 1.03, starVal);

    // Open book pages silhouette in lower half (v: 0.48..0.76)
    const bx = Math.abs(u - 0.5);
    const curveOffset = Math.sin(Math.min(1, bx / 0.28) * Math.PI * 0.5) * 0.025;
    const pageTop = 0.50 - curveOffset;
    const pageBottom = 0.76 - curveOffset;
    const inBook = bx > 0.012 && bx < 0.27 && v > pageTop && v < pageBottom;
    const bookBorder =
      inBook &&
      (bx < 0.036 || bx > 0.246 || v < pageTop + 0.026 || v > pageBottom - 0.026);
    const bookFill = inBook ? 0.18 : 0;
    const bookStroke = bookBorder ? 0.92 : 0;

    // Center spine line
    const spine = bx <= 0.012 && v > 0.50 && v < 0.76 ? 0.85 : 0;

    const fg = Math.min(1, Math.max(starAlpha * 0.98, bookStroke, spine, bookFill));
    r = r * (1 - fg) + 255 * fg;
    g = g * (1 - fg) + 255 * fg;
    b = b * (1 - fg) + 255 * fg;

    const idx = (y * SIZE + x) * 4;
    pixels[idx] = Math.round(Math.min(255, Math.max(0, r)));
    pixels[idx + 1] = Math.round(Math.min(255, Math.max(0, g)));
    pixels[idx + 2] = Math.round(Math.min(255, Math.max(0, b)));
    pixels[idx + 3] = Math.round(alphaBg * 255);
  }
}

const buildDir = path.join(process.cwd(), 'build');
fs.mkdirSync(buildDir, { recursive: true });
const outPath = path.join(buildDir, 'icon.png');
fs.writeFileSync(outPath, encodePNG(SIZE, SIZE, pixels));
console.log('Generated 1024x1024 macOS icon at', outPath);

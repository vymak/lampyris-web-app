#!/usr/bin/env node
/*
 * Generates public/icon-maskable-512.png from public/icon-512.png for the web app manifest ("purpose": "maskable").
 * A launcher may cut a maskable icon to any shape that contains the centre circle of 80 % diameter (the safe zone,
 * https://www.w3.org/TR/appmanifest/#icon-masks), so the artwork is scaled down to fit that circle and the rest is
 * filled with the colour of the icon's own edge; the scaled artwork's border fades into it.
 *
 *   node tools/gen-maskable-icon.mjs [scale]    # scale of the artwork, default 0.8
 *
 * Plain Node (zlib), no image library: reads 8-bit RGB/RGBA non-interlaced PNGs, writes RGBA.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(root, 'public/icon-512.png');
const OUT = join(root, 'public/icon-maskable-512.png');
const SCALE = Number(process.argv[2] ?? 0.8);
const FEATHER = 56; // px of the scaled artwork's border that fade into the background

function readPng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8;
  let width = 0, height = 0, colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const depth = data[8];
      colorType = data[9];
      if (depth !== 8 || (colorType !== 2 && colorType !== 6) || data[12] !== 0) throw new Error('only 8-bit RGB/RGBA, not interlaced');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const pixels = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? line[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[x] = (line[x] + add) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      pixels[o] = line[x * bpp];
      pixels[o + 1] = line[x * bpp + 1];
      pixels[o + 2] = line[x * bpp + 2];
      pixels[o + 3] = bpp === 4 ? line[x * bpp + 3] : 255;
    }
    prev = line;
  }
  return { width, height, pixels };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function writePng({ width, height, pixels }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    // Filter "Up" per row (smaller than none for this artwork; keeps the encoder trivial).
    raw[y * (width * 4 + 1)] = 2;
    for (let x = 0; x < width * 4; x++) {
      const cur = pixels[y * width * 4 + x];
      const up = y > 0 ? pixels[(y - 1) * width * 4 + x] : 0;
      raw[y * (width * 4 + 1) + 1 + x] = (cur - up) & 0xff;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const src = readPng(readFileSync(SRC));
const { width: W, height: H } = src;

// Background: the average colour of the icon's outermost 8 px.
let sum = [0, 0, 0], count = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  if (x >= 8 && y >= 8 && x < W - 8 && y < H - 8) continue;
  const o = (y * W + x) * 4;
  for (let i = 0; i < 3; i++) sum[i] += src.pixels[o + i];
  count++;
}
const bg = sum.map((v) => Math.round(v / count));

/** Bilinear sample of the source at (fx, fy) in source pixels. */
function sample(fx, fy, channel) {
  const x0 = Math.max(0, Math.min(W - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(H - 1, Math.floor(fy)));
  const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
  const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0));
  const p = (x, y) => src.pixels[(y * W + x) * 4 + channel];
  return (p(x0, y0) * (1 - tx) + p(x1, y0) * tx) * (1 - ty) + (p(x0, y1) * (1 - tx) + p(x1, y1) * tx) * ty;
}

const size = W * SCALE;
const offset = (W - size) / 2;
const out = Buffer.alloc(W * H * 4);
const SS = 3; // supersampling per axis: the artwork is scaled down
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const acc = [0, 0, 0];
  for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
    const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
    const u = (px - offset) / SCALE, v = (py - offset) / SCALE;
    // Distance inside the artwork's edge (in output px): 0 at the edge, FEATHER and more = fully the artwork.
    const inside = Math.min(px - offset, py - offset, offset + size - px, offset + size - py);
    const alpha = Math.max(0, Math.min(1, inside / FEATHER));
    for (let i = 0; i < 3; i++) acc[i] += alpha > 0 ? sample(u - 0.5, v - 0.5, i) * alpha + bg[i] * (1 - alpha) : bg[i];
  }
  const o = (y * W + x) * 4;
  for (let i = 0; i < 3; i++) out[o + i] = Math.round(acc[i] / (SS * SS));
  out[o + 3] = 255;
}

writeFileSync(OUT, writePng({ width: W, height: H, pixels: out }));
console.log(`${OUT}: ${W}x${H}, artwork ${Math.round(size)} px, background rgb(${bg.join(', ')})`);

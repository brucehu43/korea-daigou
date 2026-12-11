#!/usr/bin/env node
// 產生 assets/icon-180.png（apple-touch-icon）：粉色底 + 白色購物袋。只需執行一次。
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const N = 180;
const px = Buffer.alloc(N * N * 4);
function set(x, y, [r, g, b]) { const i = (y * N + x) * 4; px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255; }
const PINK = [247, 198, 207], WHITE = [255, 255, 255], DEEP = [194, 24, 91], RED = [229, 57, 80], BLUE = [42, 91, 215];
for (let y = 0; y < N; y++) {
  for (let x = 0; x < N; x++) {
    let c = PINK;
    const u = x / N * 64, v = y / N * 64;           // 對應 icon.svg 的 64×64 座標
    const half = (v - 26) / 26 * 3;                  // 袋身梯形
    if (v >= 26 && v <= 52 && u >= 18 + half && u <= 46 - half) c = WHITE;
    const d = Math.hypot(u - 32, v - 22);            // 提把
    if (v <= 26 && d >= 5 && d <= 9 && v >= 13) c = DEEP;
    const e = Math.hypot(u - 32, v - 39);            // 太極圖樣
    if (e <= 6) c = v < 39 ? RED : BLUE;
    set(x, y, c);
  }
}
const raw = Buffer.alloc((N * 4 + 1) * N);
for (let y = 0; y < N; y++) { raw[y * (N * 4 + 1)] = 0; px.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4); }
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
fs.writeFileSync(path.join(__dirname, '..', 'assets', 'icon-180.png'), png);
console.log('assets/icon-180.png', png.length, 'bytes');

'use strict';
// 生成与 assets/toolbar-icons 现有六个图标同风格的 PNG：1254×1254、透明底、
// 天蓝 #5DA5F5 粗圆角描边 + 实心三角箭头。SDF 光栅化 + 手写 PNG 编码，无第三方依赖。
// 用法：node scripts/generate-toolbar-icons.js
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');

const SIZE = 1254, COLOR = [93, 173, 245], STROKE = 27; // 线半径 ≈ 画布宽 4.3%
const aa = x => Math.max(0, Math.min(1, 0.5 - x)); // SDF→覆盖率

// 图元均为 SDF（负值在内部），按 alpha 叠加。
const sdRoundRect = (x, y, cx, cy, hw, hh, r) => {
  const dx = Math.abs(x - cx) - (hw - r), dy = Math.abs(y - cy) - (hh - r);
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
};
const sdCircle = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) - r;
const sdSegment = (x, y, ax, ay, bx, by, r) => {
  const px = x - ax, py = y - ay, ex = bx - ax, ey = by - ay;
  const t = Math.max(0, Math.min(1, (px * ex + py * ey) / (ex * ex + ey * ey)));
  return Math.hypot(px - ex * t, py - ey * t) - r;
};
// 凸三角形的有符号距离近似：三条边的半平面取 max（内部为负），足以做 1px 级抗锯齿。
const sdTriangle = (x, y, p) => {
  let d = -Infinity;
  for (let i = 0; i < 3; i++) {
    const [ax, ay] = p[i], [bx, by] = p[(i + 1) % 3];
    const len = Math.hypot(bx - ax, by - ay);
    const cross = (x - ax) * (-(by - ay)) + (y - ay) * (bx - ax);
    d = Math.max(d, -cross / len);
  }
  return d;
};
const arrow = (ax, ay, tipX, tipY, len, half) => {
  const dx = tipX - ax, dy = tipY - ay, n = Math.hypot(dx, dy), ux = dx / n, uy = dy / n;
  const bx = tipX - ux * len, by = tipY - uy * len;
  return { line: [ax, ay, bx, by], head: [[tipX, tipY], [bx - uy * half, by + ux * half], [bx + uy * half, by - ux * half]] };
};

const shapes = {
  // 统一尺寸：大小不一的矩形 → 统一为一个矩形
  unify: [
    { sdf: (x, y) => sdRoundRect(x, y, 300, 350, 195, 148, 58) - STROKE },
    { sdf: (x, y) => sdRoundRect(x, y, 300, 885, 108, 84, 44) - STROKE },
    { sdf: (x, y) => sdRoundRect(x, y, 1010, 617, 168, 128, 58) - STROKE },
    (() => { const a = arrow(530, 617, 800, 617, 175, 105); return [
      { sdf: (x, y) => sdSegment(x, y, ...a.line, STROKE) }, { sdf: (x, y) => sdTriangle(x, y, a.head) },
    ]; })(),
  ],
  // 四色黑转单色黑：CMYK 四块 → 一块实心
  black: [
    { sdf: (x, y) => sdRoundRect(x, y, 230, 512, 95, 95, 44) - STROKE },
    { sdf: (x, y) => sdRoundRect(x, y, 480, 512, 95, 95, 44) - STROKE },
    { sdf: (x, y) => sdRoundRect(x, y, 230, 762, 95, 95, 44) - STROKE },
    { sdf: (x, y) => sdRoundRect(x, y, 480, 762, 95, 95, 44) - STROKE },
    { sdf: (x, y) => sdRoundRect(x, y, 1035, 637, 110, 110, 48) },
    (() => { const a = arrow(640, 637, 840, 637, 150, 95); return [
      { sdf: (x, y) => sdSegment(x, y, ...a.line, STROKE) }, { sdf: (x, y) => sdTriangle(x, y, a.head) },
    ]; })(),
  ],
  // 一键导出图片：图片框（太阳 + 山）+ 向外导出的粗箭头
  export: [
    { sdf: (x, y) => sdRoundRect(x, y, 470, 637, 352, 322, 66) - STROKE },
    { sdf: (x, y) => sdCircle(x, y, 648, 452, 74) },
    { sdf: (x, y) => sdSegment(x, y, 260, 790, 452, 598, STROKE) },
    { sdf: (x, y) => sdSegment(x, y, 452, 598, 592, 738, STROKE) },
    (() => { const a = arrow(742, 705, 1060, 388, 185, 110); return [
      { sdf: (x, y) => sdSegment(x, y, ...a.line, STROKE) }, { sdf: (x, y) => sdTriangle(x, y, a.head) },
    ]; })(),
  ],
};

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
});
const crc32 = buf => buf.reduce((c, b) => crcTable[(c ^ b) & 0xff] ^ (c >>> 8), 0xffffffff) >>> 0;
const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};
function encodePng(rgba) {
  const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
  for (let y = 0; y < SIZE; y++) {
    rgba.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0); ihdr.writeUInt32BE(SIZE, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const outDir = path.resolve(__dirname, '..', 'assets', 'toolbar-icons');
for (const [name, list] of Object.entries(shapes)) {
  const flat = list.flat();
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    let alpha = 0;
    for (const s of flat) alpha = Math.max(alpha, aa(s.sdf(x + 0.5, y + 0.5)));
    if (alpha > 0) {
      const i = (y * SIZE + x) * 4;
      rgba[i] = COLOR[0]; rgba[i + 1] = COLOR[1]; rgba[i + 2] = COLOR[2]; rgba[i + 3] = Math.round(alpha * 255);
    }
  }
  const file = path.join(outDir, name + '.png');
  fs.writeFileSync(file, encodePng(rgba));
  console.log('wrote', file);
}

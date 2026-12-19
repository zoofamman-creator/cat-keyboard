// The cat on the keyboard: draws one 1024x1024 picture to /output/entry.png.
// Pure TypeScript, no dependencies: a tiny signed-distance rasteriser plus a PNG writer.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const W = 1024;
const H = 1024;
type RGB = [number, number, number];
type Col = RGB | ((x: number, y: number) => RGB);
type SDF = (x: number, y: number) => number;

const px = new Float32Array(W * H * 3);

function hex(s: string): RGB {
  return [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
}

// Paint a shape: inside where sdf < 0, one pixel of anti-aliasing at the edge.
function paint(box: [number, number, number, number], sdf: SDF, col: Col, alpha = 1) {
  const x0 = Math.max(0, Math.floor(box[0])), x1 = Math.min(W - 1, Math.ceil(box[2]));
  const y0 = Math.max(0, Math.floor(box[1])), y1 = Math.min(H - 1, Math.ceil(box[3]));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = sdf(x + 0.5, y + 0.5);
      const a = Math.min(1, Math.max(0, 0.5 - d)) * alpha;
      if (a <= 0) continue;
      const c = typeof col === "function" ? col(x, y) : col;
      const i = (y * W + x) * 3;
      px[i] += (c[0] - px[i]) * a;
      px[i + 1] += (c[1] - px[i + 1]) * a;
      px[i + 2] += (c[2] - px[i + 2]) * a;
    }
  }
}

// ---- shapes (each returns [box, sdf]) ----
function ell(cx: number, cy: number, rx: number, ry: number, pad = 2) {
  const k = Math.min(rx, ry);
  const sdf: SDF = (x, y) => (Math.hypot((x - cx) / rx, (y - cy) / ry) - 1) * k;
  return [[cx - rx - pad, cy - ry - pad, cx + rx + pad, cy + ry + pad], sdf] as [[number, number, number, number], SDF];
}
function rrect(cx: number, cy: number, hw: number, hh: number, r: number, rot = 0, pad = 2) {
  const c = Math.cos(rot), s = Math.sin(rot);
  const sdf: SDF = (x, y) => {
    const dx = x - cx, dy = y - cy;
    const lx = dx * c + dy * s, ly = -dx * s + dy * c;
    const qx = Math.abs(lx) - hw + r, qy = Math.abs(ly) - hh + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
  const m = Math.hypot(hw, hh) + pad;
  return [[cx - m, cy - m, cx + m, cy + m], sdf] as [[number, number, number, number], SDF];
}
function capsule(ax: number, ay: number, bx: number, by: number, r: number) {
  const sdf: SDF = (x, y) => {
    const pax = x - ax, pay = y - ay, bax = bx - ax, bay = by - ay;
    const h = Math.min(1, Math.max(0, (pax * bax + pay * bay) / (bax * bax + bay * bay || 1)));
    return Math.hypot(pax - bax * h, pay - bay * h) - r;
  };
  return [[Math.min(ax, bx) - r - 2, Math.min(ay, by) - r - 2, Math.max(ax, bx) + r + 2, Math.max(ay, by) + r + 2], sdf] as
    [[number, number, number, number], SDF];
}
function poly(pts: [number, number][]) {
  const n = pts.length;
  const sdf: SDF = (x, y) => {
    let d = (x - pts[0][0]) ** 2 + (y - pts[0][1]) ** 2;
    let s = 1;
    for (let i = 0, j = n - 1; i < n; j = i, i++) {
      const ex = pts[j][0] - pts[i][0], ey = pts[j][1] - pts[i][1];
      const wx = x - pts[i][0], wy = y - pts[i][1];
      const t = Math.min(1, Math.max(0, (wx * ex + wy * ey) / (ex * ex + ey * ey)));
      const bx = wx - ex * t, by = wy - ey * t;
      d = Math.min(d, bx * bx + by * by);
      const c1 = y >= pts[i][1], c2 = y < pts[j][1], c3 = ex * wy > ey * wx;
      if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
    }
    return s * Math.sqrt(d);
  };
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [[Math.min(...xs) - 2, Math.min(...ys) - 2, Math.max(...xs) + 2, Math.max(...ys) + 2], sdf] as
    [[number, number, number, number], SDF];
}
function ring(cx: number, cy: number, rx: number, ry: number, thick: number) {
  const [b, e] = ell(cx, cy, rx, ry, thick);
  const k = Math.min(rx, ry);
  const sdf: SDF = (x, y) => Math.abs(e(x, y) * 1) - thick / 2 + 0 * k;
  return [[b[0] - thick, b[1] - thick, b[2] + thick, b[3] + thick], sdf] as [[number, number, number, number], SDF];
}
function line(pts: [number, number][], r: number, col: Col, alpha = 1) {
  for (let i = 0; i + 1 < pts.length; i++) {
    const [b, s] = capsule(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], r);
    paint(b, s, col, alpha);
  }
}
function fill(shape: [[number, number, number, number], SDF], col: Col, alpha = 1) {
  paint(shape[0], shape[1], col, alpha);
}

// ---- 5x7 pixel font for the gibberish and the speech bubble ----
const FONT: Record<string, string[]> = {
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
  D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
  F: ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
  J: ["..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."],
  K: ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  ";": [".....", "..#..", "..#..", ".....", "..#..", "..#..", ".#..."],
  Q: [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
  W: ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"],
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  Z: ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
  X: ["#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"],
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
  H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  G: [".###.", "#...#", "#....", "#.###", "#...#", "#...#", ".###."],
  T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  "!": ["..#..", "..#..", "..#..", "..#..", "..#..", ".....", "..#.."],
  " ": [".....", ".....", ".....", ".....", ".....", ".....", "....."],
};

function textWidth(s: string, scale: number) {
  return s.length * 6 * scale - scale;
}
function drawText(s: string, x: number, y: number, scale: number, col: Col, glow = 0) {
  let cx = x;
  for (const ch of s) {
    const g = FONT[ch];
    if (g) {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 5; c++) {
          if (g[r][c] !== "#") continue;
          const mx = cx + c * scale + scale / 2, my = y + r * scale + scale / 2;
          if (glow > 0) fill(rrect(mx, my, scale / 2 + glow, scale / 2 + glow, 3 + glow, 0, 3), col, 0.16);
          fill(rrect(mx, my, scale / 2 - 0.5, scale / 2 - 0.5, 2), col);
        }
      }
    }
    cx += 6 * scale;
  }
}

// ---- the scene ----
const ORANGE = hex("#e8903a");
const ORANGE_DARK = hex("#b8611f");
const CREAM = hex("#fbdfb4");
const OUTLINE = hex("#6b3a14");

function background() {
  for (let y = 0; y < H; y++) {
    const t = y / H;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      px[i] = 24 + 14 * t;
      px[i + 1] = 28 + 12 * t;
      px[i + 2] = 52 + 10 * t;
    }
  }
}

function monitor() {
  // green glow spilling onto the wall
  fill(ell(512, 270, 620, 430, 4), (x, y) => {
    const d = Math.hypot((x - 512) / 620, (y - 270) / 430);
    return [40 + 30 * (1 - d), 160 - 40 * d, 110 - 20 * d];
  }, 0.28);
  fill(rrect(512, 262, 452, 238, 34), hex("#1b1e27"));
  fill(rrect(512, 262, 430, 214, 22), (x, y) => {
    const d = Math.hypot((x - 512) / 430, (y - 262) / 214);
    return [6 + 14 * (1 - d), 40 + 46 * (1 - d), 34 + 30 * (1 - d)];
  });
  const green = hex("#6dffa4");
  const lines = ["ASDFJKL;QWPO", "ZXMNHGFDSAKJ", "QQWWPPZZ;;!"];
  const scale = 11;
  const x0 = 512 - textWidth(lines[0], scale) / 2;
  for (let i = 0; i < 3; i++) drawText(lines[i], x0, 82 + i * 98, scale, green, 3);
  // (the old fourth line was drawn on top of the third one; the third line now ends in the cursor)
  const cx = x0 + 11 * 6 * scale;
  fill(rrect(cx + 2.5 * scale, 82 + 2 * 98 + 3.5 * scale, 2.2 * scale, 3.5 * scale, 3), hex("#d7ffe6"), 0.95);
}

function keyboard() {
  fill(rrect(512, 900, 560, 215, 46), hex("#2c313d"));
  fill(rrect(512, 884, 540, 195, 40), hex("#1f232d"));
  const rows = [
    { y: 722, n: 12, off: 0 },
    { y: 792, n: 11, off: 42 },
    { y: 862, n: 12, off: 21 },
  ];
  for (const row of rows) {
    for (let k = 0; k < row.n; k++) {
      const x = 512 - (row.n - 1) * 44 + k * 88 + (row.off % 2 ? 0 : 0);
      // a few popped-off keys leave dark holes
      if ((row.y === 792 && (k === 2 || k === 3)) || (row.y === 722 && k === 9)) {
        fill(rrect(x, row.y + 4, 34, 28, 8), hex("#12151b"));
        continue;
      }
      fill(rrect(x, row.y + 9, 36, 30, 9), hex("#8e95a6"));
      fill(rrect(x, row.y, 36, 30, 9), (_x, yy) => (yy < row.y ? hex("#f2f4f8") : hex("#dfe3ea")));
    }
  }
  fill(rrect(512, 950, 330, 26, 9), hex("#8e95a6"));
  fill(rrect(512, 942, 330, 26, 9), hex("#eceff4"));
}

function flyingKeys() {
  const spots: [number, number, number][] = [
    [120, 640, -0.5],
    [196, 575, 0.45],
    [900, 700, 0.6],
    [838, 640, -0.35],
  ];
  for (const [x, y, r] of spots) {
    fill(rrect(x, y + 8, 36, 30, 9, r), hex("#8e95a6"));
    fill(rrect(x, y, 36, 30, 9, r), hex("#f2f4f8"));
  }
}

function catBody() {
  // tail curling up behind
  line([[780, 930], [880, 900], [930, 810], [900, 730], [850, 705]], 34, ORANGE_DARK);
  line([[780, 930], [880, 900], [930, 810], [900, 730], [850, 705]], 28, ORANGE);
  line([[905, 790], [930, 810]], 28, ORANGE_DARK);
  fill(ell(512, 905, 310, 235), OUTLINE);
  fill(ell(512, 905, 303, 228), ORANGE);
  fill(ell(512, 975, 175, 135), CREAM);
  // body stripes
  for (const [a, b] of [[[250, 840], [300, 865]], [[238, 900], [292, 915]], [[780, 840], [730, 862]], [[790, 900], [736, 914]]]) {
    line([a as [number, number], b as [number, number]], 8, ORANGE_DARK);
  }
  // right paw tucked on the keys
  fill(ell(712, 915, 78, 56), OUTLINE);
  fill(ell(712, 915, 72, 50), ORANGE);
  fill(ell(712, 935, 40, 20), CREAM);
}

function pawOnKeys() {
  // raised-then-planted left paw, pressing the keys
  line([[400, 870], [300, 810]], 60, OUTLINE);
  line([[400, 870], [300, 810]], 54, ORANGE);
  fill(ell(262, 790, 84, 66), OUTLINE);
  fill(ell(262, 790, 78, 60), ORANGE);
  for (const dx of [-34, -11, 12, 35]) line([[262 + dx, 770], [262 + dx, 800]], 3, ORANGE_DARK);
  const pink = hex("#f08a8a");
  fill(ell(262, 812, 26, 17), pink);
  for (const dx of [-42, -14, 14, 42]) fill(ell(262 + dx, 780, 9, 11), pink);
}

function head() {
  const cx = 512, cy = 590;
  // ears
  fill(poly([[322, 520], [296, 340], [462, 440]]), OUTLINE);
  fill(poly([[702, 520], [728, 340], [562, 440]]), OUTLINE);
  fill(poly([[330, 510], [307, 360], [448, 442]]), ORANGE);
  fill(poly([[694, 510], [717, 360], [576, 442]]), ORANGE);
  fill(poly([[340, 480], [324, 392], [418, 446]]), hex("#f4a6a0"));
  fill(poly([[684, 480], [700, 392], [606, 446]]), hex("#f4a6a0"));
  // head
  fill(ell(cx, cy, 222, 182), OUTLINE);
  fill(ell(cx, cy, 215, 175), ORANGE);
  // forehead stripes
  line([[512, 430], [512, 478]], 9, ORANGE_DARK);
  line([[466, 438], [474, 476]], 8, ORANGE_DARK);
  line([[558, 438], [550, 476]], 8, ORANGE_DARK);
  // muzzle
  fill(ell(cx, 668, 112, 74), CREAM);
  // eyes: wide, innocent, glancing away
  for (const ex of [435, 589]) {
    fill(ell(ex, 585, 66, 74), OUTLINE);
    fill(ell(ex, 585, 61, 69), hex("#ffffff"));
    fill(ell(ex + 33, 575, 22, 25), hex("#101010"));
    fill(ell(ex + 40, 565, 7, 8), hex("#ffffff"));
  }
  // worried raised brows
  line([[378, 508], [468, 474]], 8, hex("#7a3f10"));
  line([[646, 508], [556, 474]], 8, hex("#7a3f10"));
  // nose and tiny smile
  fill(poly([[490, 628], [534, 628], [512, 654]]), hex("#ee7f8f"));
  line([[512, 654], [512, 672]], 4, OUTLINE);
  line([[512, 672], [492, 688], [466, 676]], 4, OUTLINE);
  line([[512, 672], [532, 688], [558, 676]], 4, OUTLINE);
  // whiskers
  for (const [dy, ey] of [[-8, -34], [6, 8], [20, 50]]) {
    line([[428, 668 + dy], [300, 668 + ey]], 3, hex("#fff8ec"));
    line([[596, 668 + dy], [724, 668 + ey]], 3, hex("#fff8ec"));
  }
  // sweat drop
  const blue = hex("#6fc9ff");
  fill(poly([[268, 520], [246, 566], [290, 566]]), blue);
  fill(ell(268, 574, 23, 23), blue);
  fill(ell(260, 568, 6, 9), hex("#d8f1ff"));
  // halo
  fill(ring(512, 392, 92, 20, 9), hex("#ffd84a"));
  fill(ring(512, 392, 92, 20, 20), hex("#ffe98a"), 0.2);
}

function bubble() {
  const bx = 868, by = 622;
  fill(poly([[728, 650], [780, 600], [800, 666]]), hex("#ffffff"));
  fill(rrect(bx, by, 150, 64, 44), hex("#ffffff"));
  const t = "NOT ME";
  const sc = 7;
  drawText(t, bx - textWidth(t, sc) / 2, by - 3.5 * sc, sc, hex("#23232b"));
}

background();
monitor();
keyboard();
flyingKeys();
catBody();
pawOnKeys();
head();
bubble();

// ---- PNG writer ----
function crc32(buf: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(): Buffer {
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0;
    for (let x = 0; x < W * 3; x++) {
      raw[y * (W * 3 + 1) + 1 + x] = Math.max(0, Math.min(255, Math.round(px[y * W * 3 + x])));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const png = encodePng();
const MAX_BYTES = 1048576;
if (png.length > MAX_BYTES) throw new Error(`picture too large: ${png.length} bytes`);
const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "entry.png"), png);
console.log(`wrote entry.png ${W}x${H}, ${png.length} bytes`);

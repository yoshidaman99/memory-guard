// Draws the toolbar icons: a crescent moon on a graphite tile, amber when Memory Guard is on and
// grey when it is off. Run: node tools/make-icons.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "extension", "icons");
// sRGB copies of tokens.css: on uses --color-paper-3 and --color-accent; off greys both out.
const STATES = {
  on: { tile: [11, 13, 16], moon: [244, 183, 64] },
  off: { tile: [48, 52, 57], moon: [140, 146, 152] }
};

function crc32(buffer) {
  let crc = ~0;
  for (const byte of buffer) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size, pixel) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) raw.set(pixel(x, y), y * stride + 1 + x * 4);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

// Colour at a point in the unit square, or null outside the rounded tile.
function colourAt(u, v, { tile, moon }) {
  const r = 0.22;
  const cx = Math.min(Math.max(u, r), 1 - r);
  const cy = Math.min(Math.max(v, r), 1 - r);
  if ((u - cx) ** 2 + (v - cy) ** 2 > r * r) return null;
  const inMoon = (u - 0.5) ** 2 + (v - 0.5) ** 2 < 0.33 ** 2;
  const inBite = (u - 0.66) ** 2 + (v - 0.36) ** 2 < 0.27 ** 2;
  return inMoon && !inBite ? moon : tile;
}

function render(size, colours) {
  const samples = 4;
  return png(size, (x, y) => {
    const sum = [0, 0, 0, 0];
    for (let sy = 0; sy < samples; sy++) {
      for (let sx = 0; sx < samples; sx++) {
        const c = colourAt((x + (sx + 0.5) / samples) / size, (y + (sy + 0.5) / samples) / size, colours);
        if (!c) continue;
        sum[0] += c[0];
        sum[1] += c[1];
        sum[2] += c[2];
        sum[3] += 1;
      }
    }
    const n = sum[3] || 1;
    return [sum[0] / n, sum[1] / n, sum[2] / n, (sum[3] / samples ** 2) * 255].map(Math.round);
  });
}

mkdirSync(OUT, { recursive: true });
for (const [state, colours] of Object.entries(STATES)) {
  for (const size of [16, 32, 48, 128]) writeFileSync(join(OUT, `${state}-${size}.png`), render(size, colours));
}
console.log(`Wrote ${Object.keys(STATES).length * 4} icons to ${OUT}`);

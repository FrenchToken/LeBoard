import { crc32, deflateSync, inflateSync } from 'node:zlib';

/*
 * The pixel part of `npm run card:check`: a PNG reader for the captures Chromium writes (8 bits, RGB or RGBA, not
 * interlaced), a writer for tests, and the difference between two pictures. No dependency: only zlib.
 */

export interface Picture { width: number; height: number; /** RGBA, row by row. */ data: Uint8Array }

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function decodePng(file: Buffer): Picture {
  if (file.length < 8 || !file.subarray(0, 8).equals(SIGNATURE)) throw Error('Not a PNG file.');
  let width = 0, height = 0, depth = 0, color = 0, interlace = 0;
  const parts: Buffer[] = [];
  for (let at = 8; at + 8 <= file.length;) {
    const size = file.readUInt32BE(at), kind = file.toString('latin1', at + 4, at + 8), body = file.subarray(at + 8, at + 8 + size);
    if (kind === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); depth = body[8]; color = body[9]; interlace = body[12]; }
    else if (kind === 'IDAT') parts.push(body);
    else if (kind === 'IEND') break;
    at += 12 + size;
  }
  if (depth !== 8 || (color !== 2 && color !== 6) || interlace !== 0) throw Error(`Unsupported PNG (depth ${depth}, color type ${color}, interlace ${interlace}).`);
  const channels = color === 6 ? 4 : 3, stride = width * channels;
  const raw = inflateSync(Buffer.concat(parts));
  if (raw.length < (stride + 1) * height) throw Error('The PNG data is short.');
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), out = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? rows[out + x - channels] : 0, up = y ? rows[out - stride + x] : 0, upLeft = y && x >= channels ? rows[out - stride + x - channels] : 0;
      let guess = 0;
      if (filter === 1) guess = left; else if (filter === 2) guess = up; else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) { const p = left + up - upLeft, a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - upLeft); guess = a <= b && a <= c ? left : b <= c ? up : upLeft; }
      else if (filter !== 0) throw Error(`Unknown PNG filter ${filter}.`);
      rows[out + x] = (line[x] + guess) & 255;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = rows[i * channels]; data[i * 4 + 1] = rows[i * channels + 1]; data[i * 4 + 2] = rows[i * channels + 2]; data[i * 4 + 3] = channels === 4 ? rows[i * channels + 3] : 255;
  }
  return { width, height, data };
}

/** For tests: an RGBA PNG with filter 0. */
export function encodePng(picture: Picture): Buffer {
  const { width, height, data } = picture;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  const chunk = (kind: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(kind, 4, 'latin1');
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export interface Difference {
  /** The pictures have the same size. When false, they differ as a whole and the ratios are 1. */
  sameSize: boolean;
  /** The share of pixels (0 to 1) that differ by more than the tolerance in a channel. */
  changed: number;
  /** The same share, after removing thin lines: a changed pixel counts only when its whole 5 x 5 neighbourhood changed. An outline is thin, a screen is not. */
  filled: number;
}

/** A pixel differs when a channel moves by more than this: anti-aliasing and font smoothing stay under it. */
export const CHANNEL_TOLERANCE = 24;

export function diffPictures(a: Picture, b: Picture, tolerance = CHANNEL_TOLERANCE): Difference {
  if (a.width !== b.width || a.height !== b.height) return { sameSize: false, changed: 1, filled: 1 };
  const { width, height } = a, total = width * height, mask = new Uint8Array(total);
  let changed = 0;
  for (let i = 0; i < total; i += 1) {
    const o = i * 4;
    if (Math.abs(a.data[o] - b.data[o]) > tolerance || Math.abs(a.data[o + 1] - b.data[o + 1]) > tolerance || Math.abs(a.data[o + 2] - b.data[o + 2]) > tolerance) { mask[i] = 1; changed += 1; }
  }
  // Erosion with a 5 x 5 window, in two passes (rows, then columns).
  const rows = new Uint8Array(total);
  for (let y = 0; y < height; y += 1) for (let x = 2; x < width - 2; x += 1) {
    const i = y * width + x;
    rows[i] = mask[i - 2] & mask[i - 1] & mask[i] & mask[i + 1] & mask[i + 2];
  }
  let filled = 0;
  for (let y = 2; y < height - 2; y += 1) for (let x = 0; x < width; x += 1) {
    const i = y * width + x;
    if (rows[i - 2 * width] & rows[i - width] & rows[i] & rows[i + width] & rows[i + 2 * width]) filled += 1;
  }
  return { sameSize: true, changed: changed / total, filled: filled / total };
}

/** The part of a picture inside the box (inside the picture already). */
export function crop(picture: Picture, x: number, y: number, width: number, height: number): Picture {
  const x0 = Math.max(0, x), y0 = Math.max(0, y), w = Math.min(width, picture.width - x0), h = Math.min(height, picture.height - y0);
  const data = new Uint8Array(Math.max(w, 0) * Math.max(h, 0) * 4);
  for (let row = 0; row < h; row += 1) data.set(picture.data.subarray(((y0 + row) * picture.width + x0) * 4, ((y0 + row) * picture.width + x0 + w) * 4), row * w * 4);
  return { width: Math.max(w, 0), height: Math.max(h, 0), data };
}

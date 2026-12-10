/**
 * Compact binary codecs for world persistence: run-length encoding of typed arrays and base64
 * (works in browsers, workers and Node without Buffer). Chunk layers are mostly long runs of the
 * same tile, so RLE typically shrinks a 6 KB chunk to a few hundred bytes.
 */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INV = new Int16Array(128).fill(-1);
for (let i = 0; i < B64.length; i++) B64_INV[B64.charCodeAt(i)] = i;

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i]! << 16;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + '==';
  } else if (rem === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + '=';
  }
  return out;
}

export function base64ToBytes(s: string): Uint8Array {
  const clean = s.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_INV[clean.charCodeAt(i)]!, b = B64_INV[clean.charCodeAt(i + 1)]!;
    const c = i + 2 < clean.length ? B64_INV[clean.charCodeAt(i + 2)]! : 0;
    const d = i + 3 < clean.length ? B64_INV[clean.charCodeAt(i + 3)]! : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) throw new Error('invalid base64');
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** RLE as a flat list of [count, value] pairs (counts <= 65535). */
export function rleEncode(src: ArrayLike<number>): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < src.length) {
    const v = src[i]!;
    let n = 1;
    while (i + n < src.length && src[i + n] === v && n < 65535) n++;
    out.push(n, v);
    i += n;
  }
  return out;
}

export function rleDecode(pairs: ArrayLike<number>, into: { length: number; [i: number]: number }): void {
  let o = 0;
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const n = pairs[i]!, v = pairs[i + 1]!;
    for (let k = 0; k < n && o < into.length; k++) into[o++] = v;
  }
  if (o !== into.length) throw new Error(`RLE length mismatch: ${o} != ${into.length}`);
}

/** Pack several layers (each RLE'd into uint16 pairs) into one base64 string. */
export function packLayers(layers: ArrayLike<number>[]): string {
  const encoded = layers.map(rleEncode);
  let total = 1 + encoded.length;
  for (const e of encoded) total += e.length;
  const u16 = new Uint16Array(total);
  let o = 0;
  u16[o++] = encoded.length;
  for (const e of encoded) u16[o++] = e.length / 2;
  for (const e of encoded) for (const v of e) u16[o++] = v;
  return bytesToBase64(new Uint8Array(u16.buffer));
}

export function unpackLayers(s: string, targets: Array<{ length: number; [i: number]: number }>): void {
  const bytes = base64ToBytes(s);
  const copy = new Uint8Array(bytes.length + (bytes.length & 1));
  copy.set(bytes);
  const u16 = new Uint16Array(copy.buffer);
  const n = u16[0]!;
  if (n !== targets.length) throw new Error(`layer count mismatch: ${n} != ${targets.length}`);
  let o = 1 + n;
  for (let i = 0; i < n; i++) {
    const pairs = u16[1 + i]!;
    rleDecode(u16.subarray(o, o + pairs * 2), targets[i]!);
    o += pairs * 2;
  }
}

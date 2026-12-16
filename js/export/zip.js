// zip.js · writes ZIP files (stored, no compression) as a Blob made of pieces, so big files are not copied in memory.

const TABLES = (() => { // CRC-32, four bytes at a time
  const t = Array.from({ length: 4 }, () => new Uint32Array(256));
  for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; t[0][i] = c >>> 0; }
  for (let i = 0; i < 256; i++) for (let k = 1; k < 4; k++) t[k][i] = (t[k - 1][i] >>> 8) ^ t[0][t[k - 1][i] & 255];
  return t;
})();
export function crc32(bytes, crc = 0) {
  const [a, b, c, d] = TABLES; let v = ~crc, i = 0; const n = bytes.length - 3;
  for (; i < n; i += 4) { v ^= bytes[i] | bytes[i + 1] << 8 | bytes[i + 2] << 16 | bytes[i + 3] << 24; v = d[v & 255] ^ c[(v >>> 8) & 255] ^ b[(v >>> 16) & 255] ^ a[v >>> 24]; }
  for (; i < bytes.length; i++) v = a[(v ^ bytes[i]) & 255] ^ (v >>> 8);
  return ~v >>> 0;
}
export async function crcOfBlob(blob, onBytes) {
  const reader = blob.stream().getReader(); let crc = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) return crc; crc = crc32(value, crc); onBytes?.(value.length); }
}

const MAX = 0xffffffff;

export class ZipBuilder {
  constructor() { this.parts = []; this.size = 0; this.directory = []; this.count = 0; }
  #push(p) { this.parts.push(p); this.size += p.size ?? p.length; }

  /** data: Uint8Array or Blob. The CRC must be given for a Blob. */
  add(name, data, crc = crc32(data)) {
    const n = new TextEncoder().encode(name), size = data.size ?? data.length, at = this.size, bigSize = size >= MAX, bigAt = at >= MAX;
    const local = new DataView(new ArrayBuffer(30 + (bigSize ? 20 : 0)));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, bigSize ? 45 : 20, true); local.setUint16(6, 0x0800, true); local.setUint16(12, 0x21, true);
    local.setUint32(14, crc, true); local.setUint32(18, bigSize ? MAX : size, true); local.setUint32(22, bigSize ? MAX : size, true); local.setUint16(26, n.length, true); local.setUint16(28, bigSize ? 20 : 0, true);
    if (bigSize) { local.setUint16(30, 1, true); local.setUint16(32, 16, true); local.setBigUint64(34, BigInt(size), true); local.setBigUint64(42, BigInt(size), true); }
    const head = new Uint8Array(local.buffer);
    this.#push(head.subarray(0, 30)); this.#push(n); if (bigSize) this.#push(head.subarray(30)); this.#push(data);

    const values = [...(bigSize ? [size, size] : []), ...(bigAt ? [at] : [])], extra = values.length ? 4 + values.length * 8 : 0;
    const c = new DataView(new ArrayBuffer(46 + n.length + extra));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 45, true); c.setUint16(6, extra ? 45 : 20, true); c.setUint16(8, 0x0800, true); c.setUint16(14, 0x21, true);
    c.setUint32(16, crc, true); c.setUint32(20, bigSize ? MAX : size, true); c.setUint32(24, bigSize ? MAX : size, true); c.setUint16(28, n.length, true); c.setUint16(30, extra, true); c.setUint32(42, bigAt ? MAX : at, true);
    new Uint8Array(c.buffer).set(n, 46);
    if (extra) { let o = 46 + n.length; c.setUint16(o, 1, true); c.setUint16(o + 2, extra - 4, true); o += 4; for (const v of values) { c.setBigUint64(o, BigInt(v), true); o += 8; } }
    this.directory.push(new Uint8Array(c.buffer)); this.count++;
  }

  finish(type = 'application/zip') {
    const at = this.size, size = this.directory.reduce((s, d) => s + d.length, 0);
    for (const d of this.directory) this.#push(d);
    if (at >= MAX || size >= MAX || this.count >= 0xffff) { // ZIP64 end records
      const e = new DataView(new ArrayBuffer(76)), p = this.size;
      e.setUint32(0, 0x06064b50, true); e.setBigUint64(4, 44n, true); e.setUint16(12, 45, true); e.setUint16(14, 45, true);
      e.setBigUint64(24, BigInt(this.count), true); e.setBigUint64(32, BigInt(this.count), true); e.setBigUint64(40, BigInt(size), true); e.setBigUint64(48, BigInt(at), true);
      e.setUint32(56, 0x07064b50, true); e.setBigUint64(64, BigInt(p), true); e.setUint32(72, 1, true);
      this.#push(new Uint8Array(e.buffer));
    }
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, Math.min(this.count, 0xffff), true); e.setUint16(10, Math.min(this.count, 0xffff), true); e.setUint32(12, Math.min(size, MAX), true); e.setUint32(16, Math.min(at, MAX), true);
    this.#push(new Uint8Array(e.buffer));
    return new Blob(this.parts, { type });
  }
}

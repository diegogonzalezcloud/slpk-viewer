// archive.js · random access to the resources of an SLPK (a ZIP archive) without loading the whole file.
// Only the ZIP directory is kept in memory, so multi-gigabyte packages can be opened.

const MAX_RESOURCE = 1.5 * 2 ** 30;   // one decompressed resource
const MAX_DIRECTORY = 512 * 2 ** 20;

/** Bytes from a File/Blob (also used for data embedded in an exported page). */
export class BlobSource {
  constructor(blob) { this.blob = blob; this.size = blob.size; }
  read(start, end) { return this.blob.slice(start, end).arrayBuffer(); }
}

/** Bytes from a URL, using HTTP Range requests so only the visible parts are downloaded. */
export class HttpRangeSource {
  constructor(url, size) { this.url = url; this.size = size; }
  async read(start, end) {
    const r = await fetch(this.url, { headers: { Range: `bytes=${start}-${end - 1}` }, credentials: 'omit' });
    if (r.status !== 206) throw new Error(`HTTP ${r.status}`);
    return r.arrayBuffer();
  }
}

/** Opens a URL: streamed if the server supports ranges, otherwise downloaded completely. */
export async function openUrl(url, onProgress) {
  const r = await fetch(url, { headers: { Range: 'bytes=0-0' }, credentials: 'omit' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const total = /\/(\d+)$/.exec(r.headers.get('Content-Range') || '');
  if (r.status === 206 && total) { await r.arrayBuffer(); return new HttpRangeSource(url, +total[1]); }
  if (r.status === 206) { // the server hides Content-Range (CORS): ask again for everything
    await r.arrayBuffer();
    const full = await fetch(url, { credentials: 'omit' });
    if (!full.ok) throw new Error(`HTTP ${full.status}`);
    return new BlobSource(await readAll(full, onProgress));
  }
  return new BlobSource(await readAll(r, onProgress));
}

async function readAll(response, onProgress) {
  const size = +response.headers.get('Content-Length') || 0, reader = response.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length; onProgress?.(got, size);
  }
  return new Blob(parts);
}

/** Decompresses with a size limit, against malicious files. */
export async function inflate(buffer, format, limit = MAX_RESOURCE) {
  const reader = new Blob([buffer]).stream().pipeThrough(new DecompressionStream(format)).getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > limit) { reader.cancel(); throw new Error('Resource too large after decompression'); }
    parts.push(value);
  }
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}

export const isGzip = buf => { const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength)); return b[0] === 0x1f && b[1] === 0x8b; };

export class SlpkArchive {
  constructor(source) { this.source = source; this.entries = new Map(); }

  async open() {
    const { source } = this, tailStart = Math.max(0, source.size - 65557);
    const tail = new DataView(await source.read(tailStart, source.size));
    let p = tail.byteLength - 22;
    while (p >= 0 && tail.getUint32(p, true) !== 0x06054b50) p--;
    if (p < 0) throw new Error('NOT_ZIP');
    let count = tail.getUint16(p + 10, true), size = tail.getUint32(p + 12, true), offset = tail.getUint32(p + 16, true);
    if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) { // ZIP64
      const loc = new DataView(await source.read(tailStart + p - 20, tailStart + p));
      if (loc.getUint32(0, true) !== 0x07064b50) throw new Error('NOT_ZIP');
      const at = Number(loc.getBigUint64(8, true)), e = new DataView(await source.read(at, at + 56));
      if (e.getUint32(0, true) !== 0x06064b50) throw new Error('NOT_ZIP');
      count = Number(e.getBigUint64(32, true)); size = Number(e.getBigUint64(40, true)); offset = Number(e.getBigUint64(48, true));
    }
    if (size > MAX_DIRECTORY || offset + size > source.size) throw new Error('NOT_ZIP');
    const buf = await source.read(offset, offset + size), d = new DataView(buf), text = new TextDecoder();
    let o = 0;
    for (let i = 0; i < count; i++) {
      if (o + 46 > d.byteLength || d.getUint32(o, true) !== 0x02014b50) throw new Error('Damaged ZIP directory');
      const method = d.getUint16(o + 10, true), nameLen = d.getUint16(o + 28, true), extraLen = d.getUint16(o + 30, true), commentLen = d.getUint16(o + 32, true);
      const crc = d.getUint32(o + 16, true);
      let csize = d.getUint32(o + 20, true), usize = d.getUint32(o + 24, true), at = d.getUint32(o + 42, true);
      const name = text.decode(new Uint8Array(buf, o + 46, nameLen));
      if (csize === 0xffffffff || usize === 0xffffffff || at === 0xffffffff) {
        let x = o + 46 + nameLen; const end = x + extraLen;
        while (x + 4 <= end) {
          const id = d.getUint16(x, true), len = d.getUint16(x + 2, true); let y = x + 4;
          if (id === 1) {
            if (usize === 0xffffffff) { usize = Number(d.getBigUint64(y, true)); y += 8; }
            if (csize === 0xffffffff) { csize = Number(d.getBigUint64(y, true)); y += 8; }
            if (at === 0xffffffff) at = Number(d.getBigUint64(y, true));
          }
          x += 4 + len;
        }
      }
      this.entries.set(name.replace(/\\/g, '/').replace(/^\.?\//, ''), { at, csize, usize, method, nameLen, crc });
      o += 46 + nameLen + extraLen + commentLen;
    }
    return this;
  }

  /** First existing entry among path + extensions. */
  find(path, extensions) { for (const x of extensions) if (this.entries.has(path + x)) return path + x; return null; }

  /** Stored bytes of a resource (usually still gzip-compressed). */
  async bytes(name) {
    const e = this.entries.get(name);
    if (!e) return null;
    const guess = 30 + e.nameLen + 64;
    let start = e.at, buf = await this.source.read(start, Math.min(this.source.size, start + guess + e.csize));
    const h = new DataView(buf);
    if (h.getUint32(0, true) !== 0x04034b50) throw new Error('Damaged ZIP entry');
    const skip = 30 + h.getUint16(26, true) + h.getUint16(28, true);
    const data = skip + e.csize <= buf.byteLength ? buf.slice(skip, skip + e.csize) : await this.source.read(start + skip, start + skip + e.csize);
    if (e.method === 0) return data;
    if (e.method === 8) return inflate(data, 'deflate-raw');
    throw new Error('Unsupported ZIP compression');
  }

  /** Resource as stored, to copy it to another package: { data: Blob | Uint8Array, crc }. */
  async raw(name) {
    const e = this.entries.get(name), { blob } = this.source;
    if (e.method === 0 && blob) { // only points to the original file
      const h = new DataView(await this.source.read(e.at, e.at + 30)), start = e.at + 30 + h.getUint16(26, true) + h.getUint16(28, true);
      return { data: blob.slice(start, start + e.csize), crc: e.crc };
    }
    return { data: new Uint8Array(await this.bytes(name)), crc: e.method === 0 ? e.crc : undefined };
  }

  // Resource interface shared with RestSource
  async json(path) {
    const name = this.find(path, ['.json.gz', '.json', '']);
    if (!name) return null;
    let b = await this.bytes(name);
    if (isGzip(b)) b = await inflate(b, 'gzip', 256 * 2 ** 20);
    return JSON.parse(new TextDecoder().decode(b));
  }
  async binary(path) { const n = this.find(path, ['.bin.gz', '.bin', '.gz', '']); return n ? this.bytes(n) : null; }
  async image(path, format) {
    const n = this.find(path, format === 'png' ? ['.png', '.bin', '.jpg', '.jpeg', ''] : ['.jpg', '.jpeg', '.bin', '.png', '']);
    if (!n) return null;
    const b = await this.bytes(n);
    return new Blob([isGzip(b) ? await inflate(b, 'gzip') : b]);
  }
  root() { return this.json('3dSceneLayer'); }
}

/** Same resources served by a public Esri SceneServer layer. Used to test against real Esri data. */
export class RestSource {
  constructor(url) { this.url = url.replace(/\/+$/, ''); }
  async get(path) {
    const r = await fetch(this.url + (path ? '/' + path : ''), { credentials: 'omit' });
    return r.ok ? r : null;
  }
  async json(path) { const r = await this.get(path); return r && r.json(); }
  async binary(path) { const r = await this.get(path); return r && r.arrayBuffer(); }
  async image(path) { const r = await this.get(path); return r && r.blob(); }
  root() { return this.json(''); }
}

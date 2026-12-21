import { createHash, randomBytes } from 'node:crypto';
import { mkdir, open, link, unlink } from 'node:fs/promises';
import { mkdirSync, openSync, closeSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MAX = 32 * 1024 * 1024;
const POINTER = 8192;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const missing = error => error?.code === 'ENOENT';
const aborted = signal => signal?.throwIfAborted();
const conflict = () => Object.assign(new Error('Precondition failed'), {
  code: 'PRECONDITION_FAILED',
});

function checkBase(base) {
  if (typeof base !== 'string' || !/^[a-f0-9]{24}$/.test(base)) {
    throw new TypeError('Invalid base');
  }
}

function checkBytes(bytes, limit) {
  if (!Buffer.isBuffer(bytes) || bytes.length > limit) {
    throw new TypeError('Invalid bytes');
  }
}

async function diskRead(file, limit) {
  let handle;
  try {
    handle = await open(file, 'r');
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new Error('Invalid object size');
    // Read a bounded number of bytes even if the file grows after stat.
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new Error('Object size changed');
    return bytes.subarray(0, offset);
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

export function createDepot({ directory, token, client } = {}) {
  const local = directory !== undefined;
  if (local ? (typeof directory !== 'string' || !directory || token !== undefined || client !== undefined)
    : (typeof token !== 'string' || !token)) {
    throw new TypeError('Invalid depot configuration');
  }
  const sdk = async () => client ?? await import('@vercel/blob');
  const prefix = base => `map-supplements/v1/${base}/`;
  const path = (base, key) => join(directory, prefix(base), key);
  const options = signal => ({ token, access: 'private', abortSignal: signal });

  // SQLite serializes writers across processes and releases locks after a crash.
  function database(base) {
    const dir = path(base, '');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, 'pointer.sqlite');
    try {
      closeSync(openSync(file, 'wx', 0o600));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec('CREATE TABLE IF NOT EXISTS pointer (id INTEGER PRIMARY KEY, etag TEXT NOT NULL, bytes BLOB NOT NULL)');
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  function row(db) {
    const result = db.prepare('SELECT etag, bytes FROM pointer WHERE id = 1').get();
    if (!result) return null;
    if (typeof result.etag !== 'string' || !/^[a-f0-9]{32}$/.test(result.etag)
      || !(result.bytes instanceof Uint8Array) || result.bytes.length > POINTER) {
      throw new Error('Invalid pointer');
    }
    return { etag: result.etag, bytes: Buffer.from(result.bytes) };
  }

  async function blobRead(base, key, limit, signal) {
    aborted(signal);
    const result = await (await sdk()).get(prefix(base) + key, {
      // Request the stored representation. A Brotli response can be chunked,
      // in which case Blob reports zero bytes while fetch returns the entire
      // decoded object. Keep strict size, digest and signature checks below.
      ...options(signal), useCache: false, headers: { 'accept-encoding': 'identity' },
    });
    if (!result) return null;
    if (result.statusCode !== 200 || !result.stream || !result.blob
      || typeof result.blob.etag !== 'string' || !result.blob.etag
      || !Number.isSafeInteger(result.blob.size) || result.blob.size < 0
      || result.blob.size > limit) {
      // Release the connection even when the size check precedes getReader().
      try { await result.stream?.cancel(); } catch { /* already closed */ }
      throw new Error('Invalid object metadata');
    }
    const reader = result.stream.getReader();
    let size = 0;
    const chunks = [];
    try {
      while (true) {
        aborted(signal);
        const { done, value } = await reader.read();
        if (done) break;
        if (!(value instanceof Uint8Array)) throw new Error('Invalid stream chunk');
        size += value.byteLength;
        if (size > limit || size > result.blob.size) throw new Error('Object too large');
        chunks.push(Buffer.from(value));
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    if (size !== result.blob.size) throw new Error('Object size mismatch');
    return { bytes: Buffer.concat(chunks), etag: result.blob.etag };
  }

  async function latest(base, { signal } = {}) {
    checkBase(base);
    aborted(signal);
    if (!local) return blobRead(base, 'current', POINTER, signal);
    // A first inspection and a publisher dry run must not initialise the
    // mutable store. Only activate() opens a writer and creates the table.
    const file = path(base, 'pointer.sqlite');
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info) return null;
    if (!info.isFile() || info.nlink !== 1) throw new Error('Invalid pointer file');
    const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    try { return row(db); } finally { db.close(); }
  }

  async function activate(base, bytes, expectedETag, { signal } = {}) {
    checkBase(base);
    checkBytes(bytes, POINTER);
    if (expectedETag !== null && (typeof expectedETag !== 'string' || !expectedETag)) {
      throw new TypeError('Invalid ETag');
    }
    aborted(signal);
    if (!local) {
      // Do not retry an uncertain write: its response may have been lost.
      await (await sdk()).put(prefix(base) + 'current', bytes, {
        ...options(signal), addRandomSuffix: false, cacheControlMaxAge: 0,
        ...(expectedETag === null ? { allowOverwrite: false } : { ifMatch: expectedETag }),
      });
      return;
    }
    const db = database(base);
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        if ((row(db)?.etag ?? null) !== expectedETag) throw conflict();
        aborted(signal);
        db.prepare('INSERT OR REPLACE INTO pointer (id, etag, bytes) VALUES (1, ?, ?)')
          .run(randomBytes(16).toString('hex'), bytes);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    } finally {
      db.close();
    }
  }

  async function save(base, bytes, { signal } = {}) {
    checkBase(base);
    checkBytes(bytes, MAX);
    aborted(signal);
    const digest = hash(bytes);
    const key = `objects/${digest}`;
    if (!local) {
      try {
        await (await sdk()).put(prefix(base) + key, bytes, {
          ...options(signal), addRandomSuffix: false, allowOverwrite: false,
        });
      } catch (error) {
        // A failed response may follow a successful immutable write.
        const existing = await blobRead(base, key, MAX, signal);
        if (!existing || !existing.bytes.equals(bytes)) throw error;
      }
      return digest;
    }
    const file = path(base, key);
    await mkdir(join(directory, prefix(base), 'objects'), { recursive: true, mode: 0o700 });
    const temp = file + '.' + randomBytes(16).toString('hex');
    let created = false;
    try {
      const handle = await open(temp, 'wx', 0o600);
      created = true;
      try { await handle.writeFile(bytes); } finally { await handle.close(); }
      aborted(signal);
      try {
        await link(temp, file);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const existing = await diskRead(file, MAX);
        if (!existing || !existing.equals(bytes)) throw new Error('Digest collision');
      }
    } finally {
      if (created) {
        await unlink(temp).catch(error => { if (!missing(error)) throw error; });
      }
    }
    return digest;
  }

  async function load(base, digest, { signal } = {}) {
    checkBase(base);
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new TypeError('Invalid digest');
    }
    aborted(signal);
    const key = `objects/${digest}`;
    const bytes = local ? await diskRead(path(base, key), MAX)
      : (await blobRead(base, key, MAX, signal))?.bytes;
    if (!bytes) throw new Error('Object not found');
    if (hash(bytes) !== digest) throw new Error('Object digest mismatch');
    return bytes;
  }
  return { latest, activate, save, load };
}

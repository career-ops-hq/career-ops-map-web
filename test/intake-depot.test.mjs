import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDepot } from '../intake/depot.mjs';

const base = 'a'.repeat(24);
function mock() {
  const objects = new Map();
  let counter = 0;
  return {
    objects,
    async get(key, opts) {
      assert.equal(opts.access, 'private');
      assert.equal(opts.token, 'test');
      assert.equal(opts.useCache, false);
      assert.equal(opts.headers?.['accept-encoding'], 'identity');
      const item = objects.get(key);
      if (!item) return null;
      return {
        statusCode: 200,
        blob: { etag: item.etag, size: item.bytes.length },
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue(item.bytes);
            controller.close();
          },
        }),
      };
    },
    async put(key, bytes, opts) {
      assert.equal(opts.access, 'private');
      assert.equal(opts.token, 'test');
      const old = objects.get(key);
      if (opts.ifMatch ? old?.etag !== opts.ifMatch : old && !opts.allowOverwrite) {
        throw new Error('conflict');
      }
      objects.set(key, { bytes: Buffer.from(bytes), etag: String(++counter) });
    },
  };
}

for (const mode of ['disk', 'blob']) {
  test(`${mode}: immutable objects and conditional pointers`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'depot-'));
    const client = mock();
    try {
      const depot = mode === 'disk' ? createDepot({ directory }) : createDepot({ token: 'test', client });
      assert.equal(await depot.latest(base), null);
      const bytes = Buffer.from('opaque');
      const digest = await depot.save(base, bytes);
      assert.equal(await depot.save(base, bytes), digest);
      assert.deepEqual(await depot.load(base, digest), bytes);
      await depot.activate(base, bytes, null);
      const current = await depot.latest(base);
      assert.deepEqual(current.bytes, bytes);
      const results = await Promise.allSettled([
        depot.activate(base, Buffer.from('a'), current.etag),
        depot.activate(base, Buffer.from('b'), current.etag),
      ]);
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
      await assert.rejects(depot.activate(base, bytes, null));
      await assert.rejects(depot.load(base, '0'.repeat(64)));
      await assert.rejects(depot.save('../bad', bytes));
      await assert.rejects(depot.activate(base, Buffer.alloc(8193), null));
      const controller = new AbortController();
      controller.abort();
      await assert.rejects(depot.latest(base, { signal: controller.signal }));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test('blob rejects corrupted content and propagates upload failures', async () => {
  const client = mock(); const depot = createDepot({ token: 'test', client });
  const digest = await depot.save(base, Buffer.from('original'));
  client.objects.get(`map-supplements/v1/${base}/objects/${digest}`).bytes = Buffer.from('tampered');
  await assert.rejects(depot.load(base, digest), /digest mismatch/);
  client.put = async () => { throw new Error('offline'); };
  await assert.rejects(depot.save(base, Buffer.from('new')), /offline/);
});

test('lost Blob responses do not repeat pointer writes', async () => {
  const client = mock();
  const put = client.put;
  let calls = 0;
  client.put = async (...args) => {
    calls++;
    await put(...args);
    throw new Error('response lost');
  };
  const depot = createDepot({ token: 'test', client });
  await assert.rejects(depot.activate(base, Buffer.from('pointer'), null), /response lost/);
  assert.equal(calls, 1);
  assert.deepEqual((await depot.latest(base)).bytes, Buffer.from('pointer'));
  const digest = await depot.save(base, Buffer.from('object'));
  assert.deepEqual(await depot.load(base, digest), Buffer.from('object'));
  assert.equal(calls, 2);
});

test('rejects doubtful Blob sizes', async () => {
  const client = mock();
  const depot = createDepot({ token: 'test', client });
  await depot.activate(base, Buffer.from('x'), null);
  const get = client.get;
  client.get = async (...args) => {
    const result = await get(...args);
    result.blob.size = 0;
    return result;
  };
  await assert.rejects(depot.latest(base), /too large|size mismatch/);
});

test('disk serializes competing writers in separate processes', async () => {
  const { spawn } = await import('node:child_process');
  const directory = await mkdtemp(join(tmpdir(), 'depot-race-'));
  try {
    const depot = createDepot({ directory });
    await depot.activate(base, Buffer.from('initial'), null);
    const { etag } = await depot.latest(base);
    const moduleUrl = new URL('../intake/depot.mjs', import.meta.url).href;
    const script = `
      import { createDepot } from ${JSON.stringify(moduleUrl)};
      const depot = createDepot({ directory: process.argv[1] });
      process.stdout.write('ready\\n');
      process.stdin.once('data', async () => {
        try {
          await depot.activate(process.argv[2], Buffer.from(process.argv[4]), process.argv[3]);
          process.stdout.write('won\\n');
        } catch (error) {
          process.stdout.write(error.code === 'PRECONDITION_FAILED' ? 'lost\\n' : 'error\\n');
        }
      });
    `;
    const children = ['one', 'two'].map(value => spawn(process.execPath,
      ['--input-type=module', '-e', script, directory, base, etag, value],
      { stdio: ['pipe', 'pipe', 'pipe'] }));
    const outputs = children.map(child => new Promise((resolve, reject) => {
      let output = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => { output += chunk; });
      child.on('error', reject);
      child.on('exit', code => code === 0 ? resolve(output) : reject(new Error(`exit ${code}`)));
    }));
    await Promise.all(children.map(child => new Promise(resolve => {
      child.stdout.once('data', resolve);
    })));
    for (const child of children) child.stdin.end('go');
    const results = await Promise.all(outputs);
    assert.equal(results.filter(result => result.includes('won')).length, 1);
    assert.equal(results.filter(result => result.includes('lost')).length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

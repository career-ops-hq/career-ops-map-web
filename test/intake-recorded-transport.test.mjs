import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recordedTransport } from '../intake/recorded-transport.mjs'

const first = 'board\nlever\neu\nexample-orbit'
const second = 'board\nlever\neu\nexample-moon'
const page = 'https://example.invalid/list?a=1&b=2'
const next = 'https://example.invalid/list?a=2&b=2'
const frame = (url = page, status = 200) => ({
  url, method: 'GET', headers: {},
  answer: { status, headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.from([0, 255, 1, 2]) }
})
const single = (...rows) => recordedTransport(new Map([[first, rows]]))
const rejected = promise => assert.rejects(promise, { message: 'Unexpected recorded request' })
const unsealed = seal => assert.throws(seal, { message: 'Recorded transport did not close cleanly' })

test('two parallel readers keep independent positions and get recorded HTTP outcomes', async () => {
  const limited = frame(next, 429)
  limited.answer.headers = { 'Retry-After': '4' }
  const redirect = frame(page, 302)
  redirect.answer.headers = { Location: next }
  const submit = { ...frame(next, 201), method: 'POST', headers: { Accept: 'text/plain', 'X-View': 'public' } }
  const { transport, seal } = recordedTransport(new Map([
    [first, [frame(), limited]], [second, [redirect, submit]]
  ]))
  await Promise.all([
    (async () => {
      const initial = await transport.forSource(page, undefined, first)
      assert(initial.status === 200 && initial.headers['content-type'] === 'application/octet-stream')
      const last = await transport.forSource(next, {}, first)
      assert(last.status === 429 && last.headers['retry-after'] === '4')
    })(),
    (async () => {
      const initial = await transport.forSource(page, {}, second)
      assert(initial.status === 302 && initial.headers.location === next)
      const init = { method: 'POST', headers: { 'x-view': 'public', ACCEPT: 'text/plain' } }
      const pending = transport.forSource(next, init, second)
      init.headers.ACCEPT = 'changed'
      assert((await pending).status === 201)
    })()
  ])
  const counts = seal()
  assert.deepEqual(counts, { sources: 2, requests: 4 })
  counts.requests = 0
  assert.deepEqual(seal(), { sources: 2, requests: 4 })
})

test('a later match cannot skip a frame or erase a swallowed error', async () => {
  const { transport, seal } = single(frame(), frame(next))
  await transport.forSource(next, {}, first).catch(() => {})
  await transport.forSource(page, {}, first)
  await transport.forSource(next, {}, first)
  unsealed(seal)
})

test('only explicit repeats can be consumed, including concurrent duplicates', async () => {
  const { transport, seal } = single(frame(), frame(page, 204))
  const read = () => transport.forSource(page, {}, first)
  const [a, b] = await Promise.all([read(), read(), rejected(read())])
  assert(a.status === 200 && b.status === 204)
  unsealed(seal)
})

test('a generic request, missing key or unknown key poisons otherwise exact use', async () => {
  for (const send of [t => t(page, {}), t => t.forSource(page, {}), t => t.forSource(page, {}, second)]) {
    const { transport, seal } = single(frame())
    await rejected(send(transport))
    await transport.forSource(page, {}, first)
    unsealed(seal)
  }
})

test('URL spelling, method and every header value must match the next request', async () => {
  const headers = { Accept: 'text/plain' }
  for (const [url, init] of [
    [page.replace('a=1&b=2', 'b=2&a=1'), { headers }],
    [page.replace('.invalid', '.invalid:443'), { headers }],
    [page, { method: 'POST', headers }], [page, { method: 'get', headers }], [page, {}],
    [page, { headers: { accept: 'Text/plain' } }], [page, { headers: { ...headers, Extra: 'extra' } }],
    [page, { headers: { ...headers, accept: 'text/plain' } }]
  ]) {
    const { transport, seal } = single({ ...frame(), headers })
    await rejected(transport.forSource(url, init, first))
    await transport.forSource(page, { headers }, first)
    unsealed(seal)
  }
})

test('partial use closes all sources, including pending and untouched reads', async () => {
  const { transport, seal } = recordedTransport(new Map([[first, [frame()]], [second, [frame()]]]))
  await transport.forSource(page, {}, first)
  unsealed(seal)
  await rejected(transport.forSource(page, {}, second))
  unsealed(seal)

  const active = single(frame())
  const pending = active.transport.forSource(page, {}, first)
  unsealed(active.seal)
  await rejected(pending)
  unsealed(active.seal)
})

test('a pending extra request blocks closure even when every frame was consumed', async () => {
  const { transport, seal } = single(frame())
  await transport.forSource(page, {}, first)
  const extra = transport.forSource(page, {}, first)
  unsealed(seal)
  await rejected(extra)
  unsealed(seal)
})

test('a late attempt invalidates a successful seal even when the error is caught', async () => {
  for (const send of [t => t(page, {}), t => t.forSource(page, {}, first)]) {
    const { transport, seal } = single(frame())
    await transport.forSource(page, {}, first)
    assert.deepEqual(seal(), { sources: 1, requests: 1 })
    await rejected(send(transport))
    unsealed(seal)
    unsealed(seal)
  }
})

test('the prepared tape and every returned header and byte store are independent', async () => {
  const item = frame()
  item.headers.Accept = 'text/plain'
  const rows = [item, item]
  const tapes = new Map([[first, rows]])
  const { transport, seal } = recordedTransport(tapes)
  tapes.clear()
  rows.length = 0
  item.url = next
  item.method = 'POST'
  item.headers.Accept = 'changed'
  item.answer.status = 500
  item.answer.body.fill(9)
  item.answer.headers['Content-Type'] = 'changed'

  const read = maxBytes => transport.forSource(page, { headers: { accept: 'text/plain' }, maxBytes }, first)
  const a = await read(2)
  assert(a.cut === true && Buffer.isBuffer(a.body) && a.body.equals(Buffer.from([0, 255])))
  assert(a.body.buffer.byteLength === 2)
  a.body.fill(7)
  a.headers['content-type'] = 'changed'
  a.status = 503
  const b = await read()
  assert(b.status === 200 && b.headers['content-type'] === 'application/octet-stream')
  assert(Buffer.isBuffer(b.body) && b.body.equals(Buffer.from([0, 255, 1, 2])))
  assert(!('cut' in b) && b.body.buffer.byteLength === 4)
  assert.deepEqual(seal(), { sources: 1, requests: 2 })
})

test('preparation copies actual bytes without invoking caller-supplied buffer methods', async () => {
  const row = frame()
  row.answer.body.subarray = () => { throw Error('unexpected callback') }
  const { transport, seal } = single(row)
  const reply = await transport.forSource(page, { maxBytes: 1 }, first)
  assert(reply.cut && reply.body.equals(Buffer.from([0])))
  assert.deepEqual(seal(), { sources: 1, requests: 1 })
})

test('the byte limit includes zero and only reports actual truncation', async () => {
  const { transport, seal } = single(frame(), frame(), frame())
  for (const maxBytes of [0, 4, 5]) {
    const reply = await transport.forSource(page, { maxBytes }, first)
    assert(Buffer.isBuffer(reply.body) && reply.body.length === Math.min(maxBytes, 4))
    assert(maxBytes === 0 ? reply.cut === true : !('cut' in reply))
  }
  assert.deepEqual(seal(), { sources: 1, requests: 3 })
})

test('cancellation before or during a request is sticky and hides the reason', async () => {
  for (const early of [true, false]) {
    const { transport, seal } = single(frame())
    const controller = new AbortController()
    if (early) controller.abort(new Error('private reason'))
    const pending = transport.forSource(page, { signal: controller.signal }, first)
    if (!early) controller.abort('private reason')
    await assert.rejects(pending, { name: 'AbortError', message: 'Recorded request cancelled' })
    await transport.forSource(page, { signal: new AbortController().signal }, first)
    unsealed(seal)
  }
})

test('invalid options and exceptional input cannot leak details or advance the tape', async () => {
  for (const init of [
    null, { signal: { aborted: false } }, { signal: new Proxy(AbortSignal.abort(), {}) },
    { get method() { throw Error('private reason') } },
    { headers: { get Accept() { throw Error('private reason') } } },
    ...[-1, 0.5, NaN, Infinity, '2', null].map(maxBytes => ({ maxBytes }))
  ]) {
    const { transport, seal } = single(frame())
    await rejected(transport.forSource(page, init, first))
    await transport.forSource(page, {}, first)
    unsealed(seal)
  }
})

test('preparation rejects malformed tapes and non-public headers with a fixed error', () => {
  const invalid = fn => assert.throws(fn, { name: 'TypeError', message: 'Invalid recorded transport input' })
  invalid(() => recordedTransport({}))
  invalid(() => recordedTransport(new Map([['', []]])))
  invalid(() => recordedTransport(new Map([[first, new Array(2)]])))
  for (const url of ['http://example.invalid', '/relative', 'https://@example.invalid',
    'https://name:pass@example.invalid', page + '#', page + '#part', 'https:///example.invalid']) {
    invalid(() => single(frame(url)))
  }
  for (const headers of [{ Authorization: 'x' }, { Cookie: 'x' }, { 'X-Api-Key': 'x' }, { 'X-Token': 'x' },
    { 'Set-Cookie': 'x' }, { Accept: 'a', accept: 'a' }, { Accept: 1 },
    { 'Bad Name': 'x' }, { Accept: 'a\r\nb' }, { 'X-View': 'Bearer synthetic' },
    { 'X-Other': 'Basic synthetic' }, { 'Proxy-Authorization': 'x' }, { 'X-Authentication': 'x' }, []]) {
    invalid(() => single({ ...frame(), headers }))
    invalid(() => single({ ...frame(), answer: { ...frame().answer, headers } }))
  }
  for (const answer of [{ body: new Uint8Array(2) }, { body: Object.create(Buffer.prototype) },
    { body: new Proxy(Buffer.alloc(1), {}) }, { status: 99 }, { status: 600 }, { status: 200.1 }]) {
    invalid(() => single({ ...frame(), answer: { ...frame().answer, ...answer } }))
  }
  invalid(() => single({ ...frame(), method: 'DELETE' }))
  invalid(() => single({ ...frame(), get answer() { throw Error('private reason') } }))
})

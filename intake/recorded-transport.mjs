// Finite, local responses for a reader rehearsal. No live fallback.
import { isDeepStrictEqual } from 'node:util'
import { isProxy, isUint8Array } from 'node:util/types'

const aborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'aborted').get
const token = /^[a-zA-Z0-9!#$%&'*+.^_\x60|~-]+$/
const privateHeader = /cookie|authorization|authentication|credential|password|secret|session|signature|token|api[-_]?key|(?:^|[-_])(?:auth|key|csrf|xsrf)(?:$|[-_])/
const credential = /^\s*(?:basic|bearer)\s+[a-z0-9._~+\/-]+=*\s*$/i

function check(ok) {
  if (!ok) throw Error()
}

// Read own data fields only. Never include request or response data in errors.
function record(value, shape) {
  check(value !== null && typeof value === 'object' && !isProxy(value) &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value)))
  const keys = Reflect.ownKeys(value)
  if (shape) check(keys.length === shape.length && shape.every(key => Object.hasOwn(value, key)))
  const snapshot = Object.create(null)
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(value, key)
    check(typeof key === 'string' && field.enumerable && Object.hasOwn(field, 'value'))
    snapshot[key] = field.value
  }
  return snapshot
}

function headers(input) {
  const result = {}
  for (const [name, value] of Object.entries(record(input))) {
    const key = name.toLowerCase()
    check(token.test(name) && key !== '__proto__' && !privateHeader.test(key) && !Object.hasOwn(result, key))
    check(typeof value === 'string' && !/[\x00-\x08\x0a-\x1f\x7f]/.test(value) && !credential.test(value))
    result[key] = value
  }
  return result
}

// Give even a short reply its own exact-size backing store, outside the Buffer pool.
const copy = bytes => Buffer.from(new Uint8Array(bytes).buffer)

function step(input) {
  const { url, method, headers: expected, answer } = record(input, ['url', 'method', 'headers', 'answer'])
  check(typeof url === 'string' && url.isWellFormed() && /^https:\/\/[^/@?#]+(?:[/?]|$)/i.test(url) &&
    !/[\s\\#\p{Cc}]/u.test(url) && URL.canParse(url))
  check(method === 'GET' || method === 'POST')
  const { status, headers: response, body } = record(answer, ['status', 'headers', 'body'])
  check(Number.isInteger(status) && status >= 100 && status <= 599 && isUint8Array(body) && Buffer.isBuffer(body))
  return { url, method, headers: headers(expected), answer: { status, headers: headers(response), body: copy(body) } }
}

export function recordedTransport(tapes) {
  const sources = new Map()
  try {
    for (const [key, rows] of Map.prototype.entries.call(tapes)) {
      check(typeof key === 'string' && key.trim() && Array.isArray(rows) && !isProxy(rows))
      check(Reflect.ownKeys(rows).length === rows.length + 1)
      const steps = []
      for (let i = 0; i < rows.length; i++) steps.push(step(Object.getOwnPropertyDescriptor(rows, i)?.value))
      sources.set(key, { steps, next: 0 })
    }
  } catch {
    throw TypeError('Invalid recorded transport input')
  }

  let closed = false, failed = false, pending = 0
  async function transport() {
    failed = true
    throw Error('Unexpected recorded request')
  }

  transport.forSource = async (url, init = {}, key) => {
    pending++
    let cancelled = false
    try {
      check(!closed)
      const { method = 'GET', headers: fields = {}, maxBytes, signal } = record(init)
      const actual = headers(fields)
      check(maxBytes === undefined || (Number.isSafeInteger(maxBytes) && maxBytes >= 0))

      // Capture input before yielding, then check for cancellation or closure
      // before matching and consuming the next frame in one synchronous step.
      await Promise.resolve()
      check(!closed && !isProxy(signal))
      cancelled = signal !== undefined && aborted.call(signal)
      check(!cancelled)
      const source = sources.get(key)
      check(source && source.next < source.steps.length)
      const expected = source.steps[source.next]
      check(expected.url === url && expected.method === method && isDeepStrictEqual(expected.headers, actual))

      const answer = expected.answer
      const cut = maxBytes !== undefined && answer.body.length > maxBytes
      const result = cut ? { ...answer, body: copy(answer.body.subarray(0, maxBytes)), cut: true } : answer
      source.next++
      return result
    } catch {
      failed = true
      if (cancelled) throw new DOMException('Recorded request cancelled', 'AbortError')
      throw Error('Unexpected recorded request')
    } finally {
      pending--
    }
  }

  function seal() {
    closed = true
    let requests = 0
    for (const { steps, next } of sources.values()) {
      if (next !== steps.length) failed = true
      requests += next
    }
    if (failed || pending) throw Error('Recorded transport did not close cleanly')
    return { sources: sources.size, requests }
  }
  return { transport, seal }
}

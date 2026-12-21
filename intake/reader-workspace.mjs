// Read-only admission check. The launcher must hold exclusive ownership through the round.
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { isProxy } from 'node:util/types'

const stat = path => lstatSync(path, { bigint: true })
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const fields = ['workspace', 'stateDir', 'outDir', 'mode', 'expectedIndex']

function check(ok) {
  if (!ok) throw Error()
}

function optionsOf(input) {
  check(input && typeof input === 'object' && !isProxy(input) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(input)))
  const mode = Object.getOwnPropertyDescriptor(input, 'mode')?.value
  check(mode === 'detached' || mode === 'bound')
  const keys = mode === 'bound' ? [...fields, 'textDir', 'expectedStore'] : fields
  check(Reflect.ownKeys(input).length === keys.length)
  const options = Object.create(null)
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(input, key)
    check(field?.enumerable && Object.hasOwn(field, 'value') && typeof field.value === 'string')
    options[key] = field.value
  }
  check(/^[0-9a-f]{64}$/.test(options.expectedIndex))
  if (mode === 'bound') check(/^[0-9a-f]{32}$/.test(options.expectedStore))
  return options
}

function same(a, b) {
  check(a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs)
}

function control(path) {
  const before = stat(path)
  check(before.isFile() && before.nlink === 1n && before.size > 0n && realpathSync.native(path) === path)
  const fd = openSync(path, flags)
  try {
    same(before, fstatSync(fd, { bigint: true }))
    const bytes = readFileSync(fd)
    check(BigInt(bytes.length) === before.size)
    same(before, fstatSync(fd, { bigint: true }))
    same(before, stat(path))
    return bytes
  } finally {
    closeSync(fd)
  }
}

function json(path) {
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(control(path)))
  check(value && typeof value === 'object' && !Array.isArray(value))
  return value
}

// A round can open descendants by name. Inspect entries without following links.
function checkTree(dir, device) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const info = stat(path)
    check(info.dev === device)
    // The flock guard and archived dead markers persist between rounds.
    if (name === 'round.lock.take' || /^round\.lock\.dead-\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.000)?Z$/.test(name)) {
      check(info.isFile() && info.nlink === 1n && (name !== 'round.lock.take' || info.size === 0n))
      continue
    }
    check(!/^(?:STORE|collect-lists-prepare\.json)$/i.test(name) &&
      !/(?:^|\.)(?:lock|tmp|partial|pending|staging|next)(?:[.-]|$)/i.test(name))
    if (info.isDirectory()) checkTree(path, device)
    else check(info.isFile() && info.nlink === 1n)
  }
}

// Only STORE is opened. Shard names and file metadata must describe complete pairs.
function checkStore(dir, id, device) {
  // Refuse LOCK, LOCK.takeover, staging and other unfinished work before opening STORE.
  const entries = readdirSync(dir)
  check(entries.includes('STORE') && entries.every(name => name === 'STORE' || /^[0-9a-f]{2}$/.test(name)))
  const store = json(join(dir, 'STORE'))
  check(Object.hasOwn(store, 'v') && Object.hasOwn(store, 'id') && Object.keys(store).length === 2)
  check(store.v === 1 && store.id === id)
  let pairs = 0
  for (const shard of entries) {
    if (shard === 'STORE') continue
    const folder = join(dir, shard)
    const info = stat(folder)
    check(info.isDirectory() && info.dev === device)
    const names = new Set(readdirSync(folder))
    for (const name of names) {
      const match = /^([0-9a-f]{64})\.(meta\.json|texts\.json\.gz)$/.exec(name)
      check(match && match[1].startsWith(shard))
      const file = stat(join(folder, name))
      check(file.isFile() && file.nlink === 1n && file.size > 0n && file.dev === device)
      const meta = match[2] === 'meta.json'
      check(names.has(match[1] + (meta ? '.texts.json.gz' : '.meta.json')))
      if (meta) pairs++
    }
  }
  check(pairs > 0)
}

export function checkReaderWorkspace(options) {
  try {
    const { workspace, stateDir, outDir, mode, expectedIndex, textDir, expectedStore } = optionsOf(options)
    const dirs = mode === 'bound' ? [stateDir, outDir, textDir] : [stateDir, outDir]
    check(dirname(workspace) !== workspace)
    for (const path of [workspace, ...dirs]) {
      check(path.isWellFormed() && isAbsolute(path) && resolve(path) === path)
    }
    for (const [i, path] of dirs.entries()) {
      check(path.startsWith(workspace + sep))
      for (const other of dirs.slice(0, i)) {
        check(path !== other && !path.startsWith(other + sep) && !other.startsWith(path + sep))
      }
    }
    const roots = new Map()
    const seen = new Set()
    for (const path of [workspace, ...dirs]) {
      check(realpathSync.native(path) === path)
      const info = stat(path)
      check(info.isDirectory() && (path === workspace || info.dev === roots.get(workspace).dev))
      check(!seen.has(info.ino))
      seen.add(info.ino)
      roots.set(path, info)
    }

    const device = roots.get(workspace).dev
    checkTree(stateDir, device)
    checkTree(outDir, device)
    const state = json(join(stateDir, 'state.json'))
    check(Object.hasOwn(state, 'index_sha256') && state.index_sha256 === expectedIndex)
    check(!Object.hasOwn(state, 'collect_projection') && Object.hasOwn(state, 'texts_store') === (mode === 'bound'))
    check(createHash('sha256').update(control(join(outDir, 'index.json'))).digest('hex') === expectedIndex)
    if (mode === 'bound') {
      const link = state.texts_store
      check(link && Object.hasOwn(link, 'path') && Object.hasOwn(link, 'id') && Object.keys(link).length === 2)
      check(link.path === textDir && link.id === expectedStore)
      checkStore(textDir, expectedStore, device)
    }
    for (const [path, info] of roots) same(info, stat(path))
    return { mode, index: expectedIndex }
  } catch {
    const error = Error('Invalid reader workspace')
    error.stack = error.toString()
    throw error
  }
}

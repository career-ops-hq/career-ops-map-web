import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { checkReaderWorkspace } from '../intake/reader-workspace.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const id = 'ab'.repeat(16)
const indexBytes = '{"version":1}' + '\n'
const index = sha(indexBytes)
const json = (file, value) => writeFileSync(file, JSON.stringify(value) + '\n')

function fixture(t, mode = 'detached') {
  const parent = mkdtempSync(join(realpathSync.native(tmpdir()), 'reader-workspace-'))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const workspace = join(parent, 'trial')
  const stateDir = join(workspace, 'run', 'state')
  const outDir = join(workspace, 'run', 'state-output')
  const textDir = join(workspace, 'texts')
  const state = join(stateDir, 'state.json')
  const header = join(outDir, 'index.json')
  const store = join(textDir, 'STORE')
  const key = sha('synthetic-source')
  const shard = join(textDir, key.slice(0, 2))
  const meta = join(shard, key + '.meta.json')
  const body = join(shard, key + '.texts.json.gz')
  const options = { workspace, stateDir, outDir, mode, expectedIndex: index }
  const record = { index_sha256: index, sources: {} }
  mkdirSync(stateDir, { recursive: true })
  mkdirSync(outDir, { recursive: true })
  writeFileSync(header, indexBytes)
  if (mode === 'bound') {
    Object.assign(options, { textDir, expectedStore: id })
    record.texts_store = { path: textDir, id }
    mkdirSync(shard, { recursive: true })
    json(store, { v: 1, id })
    const bytes = gzipSync('{}')
    json(meta, { v: 1, texts_sha256: sha(bytes) })
    writeFileSync(body, bytes)
  }
  json(state, record)
  return { parent, options, record, state, header, store, shard, meta, body }
}

function rejected(options) {
  assert.throws(() => checkReaderWorkspace(options), error =>
    error instanceof Error && error.message === 'Invalid reader workspace' &&
    error.stack === error.toString() && !Object.hasOwn(error, 'cause'))
}

test('detached accepts a clean predecessor and the persistent flock guard', t => {
  const { options } = fixture(t)
  writeFileSync(join(options.stateDir, 'round.lock.take'), '')
  writeFileSync(join(options.stateDir, 'round.lock.dead-2026-12-01T10:00:00Z'), '{}')
  assert.deepEqual(checkReaderWorkspace(Object.freeze(options)), { mode: 'detached', index })
})

test('bound checks the identity without opening or changing source files', t => {
  const { options, meta, body, state, header, store } = fixture(t, 'bound')
  for (const path of [body, meta]) chmodSync(path, 0)
  const snapshot = () => [meta, body, state, header, store].map(path => {
    const { ino, size, ctimeNs, mtimeNs } = lstatSync(path, { bigint: true })
    return [ino, size, ctimeNs, mtimeNs]
  })
  const before = snapshot()
  assert.deepEqual(checkReaderWorkspace(options), { mode: 'bound', index })
  assert.deepEqual(snapshot(), before)
})

test('only exact own options are accepted and no input code is run', t => {
  const { options } = fixture(t)
  let calls = 0
  for (const bad of [
    null, [], Object.create(options), { ...options, unknown: undefined },
    { ...options, [Symbol()]: 'extra' }, { ...options, mode: 'other' },
    { ...options, mode: 'bound' }, { ...options, textDir: undefined },
    { ...options, expectedStore: id }, { ...options, textsOpened: {} },
    Object.defineProperty({ ...options }, 'extra', { value: true }),
    { ...options, get mode() { calls++; return 'detached' } },
    { ...options, get stateDir() { calls++; return options.stateDir } },
    new Proxy(options, { ownKeys() { calls++; return [] } })
  ]) rejected(bad)
  assert.equal(calls, 0)
})

test('the authorized digest covers the exact bytes as well as the state', t => {
  const { options, header, state } = fixture(t)
  for (const digest of [index.toUpperCase(), index.slice(1), sha('other'), [index]]) {
    rejected({ ...options, expectedIndex: digest })
  }
  writeFileSync(header, indexBytes.trim())
  rejected(options)
  writeFileSync(header, indexBytes)
  for (const value of [null, [], {}, { index_sha256: sha('other') }, { index_sha256: [index] }]) {
    json(state, value)
    rejected(options)
  }
  writeFileSync(state, '{')
  rejected(options)
  rmSync(header)
  json(state, { index_sha256: index })
  rejected(options)
})

test('detached refuses even null or unusable bindings and pending projection', t => {
  const { options, state, record, parent } = fixture(t)
  for (const link of [null, false, {}, { id, path: parent }]) {
    json(state, { ...record, texts_store: link })
    rejected(options)
  }
  json(state, { ...record, collect_projection: {} })
  rejected(options)
})

test('a later successor with a matching digest cannot restore a detached binding', t => {
  const { options, record, parent } = fixture(t)
  const successor = join(options.stateDir, 'state.json.next')
  assert.deepEqual(checkReaderWorkspace(options), { mode: 'detached', index })
  json(successor, { ...record, texts_store: { id, path: parent } })
  const before = lstatSync(successor, { bigint: true })
  rejected(options)
  const after = lstatSync(successor, { bigint: true })
  assert(before.ino === after.ino && before.ctimeNs === after.ctimeNs)
  rmSync(successor)
  assert.deepEqual(checkReaderWorkspace(options), { mode: 'detached', index })
})

test('bound matches the launcher, state and versioned STORE without adoption', t => {
  const { options, record, state, store, parent } = fixture(t, 'bound')
  const other = 'cd'.repeat(16)
  for (const expectedStore of [null, other, id.toUpperCase(), id.slice(1)]) {
    rejected({ ...options, expectedStore })
  }
  for (const link of [undefined, null, { id }, { id: other, path: options.textDir },
    { id, path: parent }, { id, path: options.textDir + '/.' }]) {
    json(state, { ...record, texts_store: link })
    rejected(options)
  }
  json(state, record)
  for (const value of [null, {}, { v: 2, id }, { v: 1, id: other }, { v: 1, id: id.toUpperCase() }]) {
    json(store, value)
    rejected(options)
  }
  rmSync(store)
  rejected(options)
  assert(!existsSync(store))
})

test('rejects indirect, missing, overlapping and prefix-sibling paths', t => {
  const { options, parent, state, record, header } = fixture(t, 'bound')
  const { workspace, stateDir, outDir, textDir } = options
  const sibling = join(parent, 'trial-copy')
  mkdirSync(sibling)
  writeFileSync(join(sibling, 'index.json'), indexBytes)
  for (const change of [
    { workspace: relative(process.cwd(), workspace) }, { workspace: workspace + sep },
    { stateDir: workspace }, { outDir: stateDir }, { textDir: outDir },
    { stateDir: join(workspace, 'run') }, { outDir: sibling },
    { outDir: join(workspace, 'absent') }, { stateDir: relative(workspace, stateDir) },
    { outDir: outDir + '/.' }, { outDir: stateDir + '/../state-output' },
    { textDir: textDir + '/' }, { stateDir: header }, { workspace: 'file://' + workspace }
  ]) rejected({ ...options, ...change })
  const nested = join(outDir, 'nested')
  renameSync(textDir, nested)
  json(state, { ...record, texts_store: { id, path: nested } })
  rejected({ ...options, textDir: nested })
})

test('the same store ID at a second physical path is not a matching binding', t => {
  const { options, state, record, parent } = fixture(t, 'bound')
  for (const root of [options.workspace, parent]) {
    const textDir = join(root, 'second')
    const key = sha('synthetic-source')
    const dir = join(textDir, key.slice(0, 2))
    mkdirSync(dir, { recursive: true })
    json(join(textDir, 'STORE'), { v: 1, id })
    json(join(dir, key + '.meta.json'), {})
    writeFileSync(join(dir, key + '.texts.json.gz'), gzipSync('{}'))
    rejected({ ...options, textDir })
    json(state, { ...record, texts_store: { id, path: textDir } })
    rejected(options)
    if (root === parent) rejected({ ...options, textDir })
    json(state, record)
  }
})

test('overlapping directories fail even if all control files are present', t => {
  const { options, record } = fixture(t)
  const { workspace, stateDir, outDir } = options
  for (const dir of [stateDir, workspace]) {
    writeFileSync(join(dir, 'index.json'), indexBytes)
    rejected({ ...options, outDir: dir })
  }
  json(join(workspace, 'run', 'state.json'), record)
  rejected({ ...options, stateDir: join(workspace, 'run'), outDir })
})

test('links in root, ancestors, input directories and descendants fail closed', t => {
  const { options, parent } = fixture(t, 'bound')
  for (const path of [options.workspace, join(options.workspace, 'run'),
    options.stateDir, options.outDir, options.textDir]) {
    const saved = join(parent, 'saved')
    renameSync(path, saved)
    symlinkSync(saved, path, 'dir')
    rejected(options)
    rmSync(path)
    renameSync(saved, path)
  }
  for (const dir of [options.outDir, options.stateDir]) {
    const link = join(dir, 'redirect')
    symlinkSync(parent, link, 'dir')
    rejected(options)
    rmSync(link)
  }
})

test('neither a symbolic nor a second hard link may stand in for any file', t => {
  const { options, state, header, store, meta, body, parent } = fixture(t, 'bound')
  for (const path of [state, header, store, meta, body]) {
    const saved = join(parent, 'saved')
    renameSync(path, saved)
    for (const connect of [symlinkSync, linkSync]) {
      connect(saved, path)
      rejected(options)
      rmSync(path)
    }
    renameSync(saved, path)
  }
})

test('owner markers and interrupted operations are refused without cleanup', t => {
  const { options, shard } = fixture(t, 'bound')
  for (const [dir, names] of [
    [options.stateDir, ['state.json.next', 'state.json.tmp-x', 'round.lock',
      'round.lock.abcd.tmp', 'collect-lists-prepare.json']],
    [options.outDir, ['index.json.next', 'index.json.tmp', '.partial-write']],
    [options.textDir, ['LOCK', 'LOCK.takeover', 'LOCK.42.x', '.staging']],
    [shard, [sha('synthetic-source') + '.texts.tmp-1', sha('synthetic-source') + '.meta.tmp-1']]
  ]) {
    for (const name of names) {
      const file = join(dir, name)
      if (name === '.staging') mkdirSync(file)
      else writeFileSync(file, '')
      rejected(options)
      assert(existsSync(file))
      rmSync(file, { recursive: true })
    }
  }
  symlinkSync(join(options.stateDir, 'absent'), join(options.stateDir, 'state.json.next'))
  rejected(options)
})

test('refuses empty, orphaned and misfiled pairs even with the correct STORE', t => {
  const { options, shard, body, meta, store } = fixture(t, 'bound')
  writeFileSync(body, '')
  rejected(options)
  rmSync(body)
  rejected(options)
  writeFileSync(body, gzipSync('{}'))
  rmSync(meta)
  rejected(options)
  json(meta, {})
  const misplaced = join(options.textDir, 'ff')
  renameSync(shard, misplaced)
  rejected(options)
  rmSync(misplaced, { recursive: true })
  rejected(options)
  rmSync(store)
  rejected(options)
  assert(!existsSync(store))
})

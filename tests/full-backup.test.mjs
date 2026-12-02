import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import backup from '../desktop/full-backup.cjs'

let root
before(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-full-test-')) })
after(async () => {
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()))
  assert.match(path.basename(root), /^historical-full-test-/)
  await fs.rm(root, { recursive: true, force: true })
})
async function profile(name) {
  const folder = path.join(root, name)
  await fs.mkdir(path.join(folder, 'IndexedDB', 'history.indexeddb.leveldb'), { recursive: true })
  await fs.writeFile(path.join(folder, 'IndexedDB', 'history.indexeddb.leveldb', '000001.log'), 'database-log-kept')
  await fs.mkdir(path.join(folder, 'Local Storage'))
  await fs.writeFile(path.join(folder, 'Local Storage', 'preferences'), 'default-date=-44-03-15')
  await fs.mkdir(path.join(folder, 'backups'))
  await fs.writeFile(path.join(folder, 'backups', 'one.json'), '{"events":[]}')
  await fs.writeFile(path.join(folder, '.storage.json'), '{"version":1}')
  await fs.mkdir(path.join(folder, 'Cache'))
  await fs.writeFile(path.join(folder, 'Cache', 'temporary'), 'not-user-data')
  return folder
}

test('完整 ZIP 保留数据库日志、偏好与旧备份，排除缓存并校验往返', async () => {
  const source = await profile('source')
  const archive = path.join(root, '完整备份.zip')
  const task = await backup.makeTask(source)
  await backup.createArchive(source, archive, '2.4.0', task)
  const check = await backup.makeTask(source)
  const { data, manifest } = await backup.inspectArchive(archive, check, '2.4.0')
  assert.equal(manifest.version, '2.4.0')
  assert.equal(await fs.readFile(path.join(data, 'IndexedDB', 'history.indexeddb.leveldb', '000001.log'), 'utf8'), 'database-log-kept')
  assert.equal(await fs.readFile(path.join(data, 'Local Storage', 'preferences'), 'utf8'), 'default-date=-44-03-15')
  assert.equal(await fs.readFile(path.join(data, 'backups', 'one.json'), 'utf8'), '{"events":[]}')
  assert.equal(manifest.entries.includes('Cache'), false)
  await backup.removeTask(source, task)
  await backup.removeTask(source, check)
})

test('完整备份拒绝保存在源数据目录内，拒绝未来版本或应用标识错误', async () => {
  const source = await profile('invalid-source')
  const task = await backup.makeTask(source)
  await assert.rejects(backup.createArchive(source, path.join(source, 'self.zip'), '2.4.0', task), /之外/)
  assert.throws(() => backup.validateManifest({ app: 'other' }, '2.4.0'), /不受支持/)
  assert.throws(() => backup.validateManifest({ app: 'historical-map', format: 1, version: '2.5.0', databaseVersion: 5, entries: ['IndexedDB'], files: [] }, '2.4.0'), /不受支持/)
})

test('损坏、未登记文件及路径越界压缩包均被拒绝', async () => {
  const source = await profile('corrupt-source')
  const task = await backup.makeTask(source)
  const corrupted = path.join(root, 'corrupted.zip')
  await fs.writeFile(corrupted, 'invalid zip')
  await assert.rejects(backup.inspectArchive(corrupted, task, '2.4.0'), /ZIP/)
  const payload = path.join(root, 'bad-payload')
  await fs.mkdir(path.join(payload, 'data', 'IndexedDB'), { recursive: true })
  await fs.writeFile(path.join(payload, 'backup-manifest.json'), JSON.stringify({ app: 'historical-map', format: 1, version: '2.4.0', databaseVersion: 5, entries: ['IndexedDB'], files: [] }))
  await fs.writeFile(path.join(payload, 'data', 'IndexedDB', 'unknown'), 'unregistered')
  const unregistered = path.join(root, 'unregistered.zip')
  await backup.zip('create', payload, unregistered)
  const check = await backup.makeTask(source)
  await assert.rejects(backup.inspectArchive(unregistered, check, '2.4.0'), /校验失败/)
  // A path in an otherwise valid ZIP is rewritten without changing its length;
  // rejection happens before extraction or CRC/manifest interpretation.
  const bytes = await fs.readFile(unregistered)
  const rewritten = bytes.toString('latin1').replaceAll('data/IndexedDB/unknown', '../x/IndexedDB/unknown').replaceAll('data\\IndexedDB\\unknown', '..\\x\\IndexedDB\\unknown')
  assert(rewritten.includes('../x/') || rewritten.includes('..\\x\\'))
  const malicious = Buffer.from(rewritten, 'latin1')
  const outside = path.join(root, 'outside.zip')
  await fs.writeFile(outside, malicious)
  const check2 = await backup.makeTask(source)
  await assert.rejects(backup.inspectArchive(outside, check2, '2.4.0'), /路径|ZIP/)
  await assert.rejects(fs.access(path.join(root, 'x')))
})

async function stagedRestore(name) {
  const current = await profile(name)
  const task = await backup.makeTask(current)
  const fresh = path.join(task, 'extracted', 'data')
  await fs.mkdir(path.join(fresh, 'IndexedDB'), { recursive: true })
  await fs.writeFile(path.join(fresh, 'IndexedDB', 'restored'), 'new-database')
  return { current, task, fresh }
}

test('完整恢复用整目录替换，首次健康确认后保留原数据回退副本', async () => {
  const { current, task } = await stagedRestore('replace')
  await backup.installRestoredProfile(current, task)
  await assert.rejects(fs.access(path.join(current, 'Cache')))
  assert.equal(await fs.readFile(path.join(current, 'IndexedDB', 'restored'), 'utf8'), 'new-database')
  assert.equal((await backup.prepareRestoreStartup(current)).pending, true)
  const result = await backup.acknowledgeRestore(current)
  assert.equal(result.restored, true)
  assert.equal(await fs.readFile(path.join(result.rollbackDirectory, 'IndexedDB', 'history.indexeddb.leveldb', '000001.log'), 'utf8'), 'database-log-kept')
  assert.deepEqual(await backup.prepareRestoreStartup(current), { pending: false })
})

test('未通过健康确认的恢复在下次启动自动回退，失败数据仍被保留', async () => {
  const { current, task } = await stagedRestore('failed-start')
  await backup.installRestoredProfile(current, task)
  await backup.prepareRestoreStartup(current)
  assert.deepEqual(await backup.prepareRestoreStartup(current), { pending: false, rolledBack: true })
  assert.equal(await fs.readFile(path.join(current, 'IndexedDB', 'history.indexeddb.leveldb', '000001.log'), 'utf8'), 'database-log-kept')
  assert((await fs.readdir(task)).some(name => name.startsWith('failed-data-')))
})

test('切换过程在旧目录移出后中断仍可回退', async () => {
  const { current, task, fresh } = await stagedRestore('interrupted')
  const rollback = path.join(task, 'previous-data')
  await backup.writeJSON(backup.journalPath(current), { format: 1, profile: current, task, data: fresh, rollback, state: 'prepared' })
  await fs.rename(current, rollback)
  await backup.prepareRestoreStartup(current)
  assert.equal(await fs.readFile(path.join(current, 'IndexedDB', 'history.indexeddb.leveldb', '000001.log'), 'utf8'), 'database-log-kept')
})

test('恢复日志中的越界回退路径被拒绝，不移动当前数据库', async () => {
  const { current, task, fresh } = await stagedRestore('bad-journal')
  await backup.writeJSON(backup.journalPath(current), { format: 1, profile: current, task, data: fresh, rollback: root, state: 'booting' })
  await assert.rejects(backup.prepareRestoreStartup(current), /路径无效/)
  assert.equal(await fs.readFile(path.join(current, 'IndexedDB', 'history.indexeddb.leveldb', '000001.log'), 'utf8'), 'database-log-kept')
})

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import storage from '../desktop/storage.cjs'

let directory
before(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-map-storage-')) })
after(async () => {
  const actual = await fs.realpath(directory)
  const relative = path.relative(await fs.realpath(os.tmpdir()), actual)
  assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  await fs.rm(actual, { recursive: true, force: true })
})

async function fixture() {
  const root = await fs.mkdtemp(path.join(directory, 'case-'))
  const source = path.join(root, '旧版资料'), target = path.join(root, '新程序', 'data')
  for (const name of ['IndexedDB/history.indexeddb.leveldb', 'Local Storage/leveldb', 'backups', 'Cache']) {
    await fs.mkdir(path.join(source, name), { recursive: true })
  }
  await fs.writeFile(path.join(source, 'IndexedDB/history.indexeddb.leveldb', '000001.ldb'), '事件、标记、记事本和库内快照')
  await fs.writeFile(path.join(source, 'Local Storage/leveldb', '000001.log'), 'activeNotebook=research')
  await fs.writeFile(path.join(source, 'backups', 'history-auto-2026-12-02.json'), '{"events":[{"id":"one"}]}')
  await fs.writeFile(path.join(source, 'window-state.json'), '{"width":1440}')
  await fs.writeFile(path.join(source, 'desktop.log'), 'old diagnostic')
  await fs.writeFile(path.join(source, 'Cache', 'discard-me'), 'cache')
  storage.prepareDataDirectory(target)
  const entries = storage.PROFILE_ENTRIES.filter(name => ['IndexedDB', 'Local Storage', 'backups', 'window-state.json', 'desktop.log'].includes(name))
  return { root, source, target, entries }
}

test('发行数据跟随 EXE，开发与 QA 使用隔离位置，QA 不提示读取个人旧库', () => {
  const root = path.join(directory, '应用')
  const settings = { isPackaged: true, executablePath: path.join(root, '历史地图标记系统.exe'),
    projectDirectory: path.join(directory, 'source'), appData: path.join(directory, 'Roaming'), env: { LOCALAPPDATA: path.join(directory, 'Local') } }
  assert.equal(storage.storagePaths(settings).dataDirectory, path.join(root, 'data'))
  assert.equal(storage.storagePaths(settings).offerLegacyMigration, true)
  assert.equal(storage.storagePaths({ ...settings, isPackaged: false }).dataDirectory, path.join(directory, 'source', '.dev-data'))
  const qa = storage.storagePaths({ ...settings, env: { HISTORY_MAP_USER_DATA: path.join(directory, 'qa') } })
  assert.equal(qa.dataDirectory, path.join(directory, 'qa'))
  assert.equal(qa.offerLegacyMigration, false)
})

test('数据目录不可创建时给出实际路径和可操作提示', async () => {
  const blocked = path.join(directory, 'not-a-directory')
  await fs.writeFile(blocked, 'file')
  assert.throws(() => storage.prepareDataDirectory(path.join(blocked, 'data')), /无法写入应用数据目录[\s\S]*可写/)
})

test('迁移完整复制资料、选择、快照和文件备份，校验通过后启用，原文件逐字节保留', async () => {
  const { source, target, entries } = await fixture()
  const before = await storage.profileManifest(source, entries)
  const result = await storage.migrateLegacyData(source, target)
  assert.equal(result.migrated, true)
  assert.deepEqual(await storage.profileManifest(source, entries), before)
  assert.deepEqual(await storage.profileManifest(target, entries), before)
  assert.equal(JSON.parse(await fs.readFile(path.join(target, storage.STORAGE_MARKER), 'utf8')).mode, 'migrated')
  await assert.rejects(fs.access(path.join(target, 'Cache')), { code: 'ENOENT' })
  assert.equal((await fs.readdir(target)).some(name => name.startsWith('.migration')), false)
  await assert.rejects(storage.migrateLegacyData(source, target), /已有数据/)
})

test('已有应用数据优先，拒绝覆盖；失败启动的本地日志也保留', async () => {
  const { source, target } = await fixture()
  await fs.writeFile(path.join(target, 'desktop.log'), 'new launch error')
  await storage.migrateLegacyData(source, target)
  assert.equal(await fs.readFile(path.join(target, 'desktop.log'), 'utf8'), 'new launch error')
  await assert.rejects(storage.migrateLegacyData(source, target), /已有数据/)
  const other = await fixture()
  await storage.markStorageInitialized(other.target, { mode: 'new' })
  await assert.rejects(storage.migrateLegacyData(other.source, other.target), /已有数据/)
})

test('旧库锁在复制后或提交中失效时回退，不发布部分数据库、不改动原数据', async () => {
  for (const failAt of [2, 4]) {
    const { source, target, entries } = await fixture()
    const before = await storage.profileManifest(source, entries)
    let checks = 0
    await assert.rejects(storage.migrateLegacyData(source, target, { assertHeld() {
      if (++checks === failAt) throw new Error('旧程序锁失效')
    } }), /旧程序锁失效/)
    assert.deepEqual(await fs.readdir(target), [])
    assert.deepEqual(await storage.profileManifest(source, entries), before)
    await storage.migrateLegacyData(source, target)
  }
})

test('检测复制内容损坏时停止迁移，原库保持完整', async () => {
  const { source, target, entries } = await fixture()
  const before = await storage.profileManifest(source, entries)
  const originalCopy = fs.cp
  fs.cp = async (sourceName, destinationName, options) => {
    await originalCopy(sourceName, destinationName, options)
    if (path.basename(sourceName) === 'window-state.json') await fs.writeFile(destinationName, 'damaged')
  }
  try { await assert.rejects(storage.migrateLegacyData(source, target), /复制校验失败/) }
  finally { fs.cp = originalCopy }
  assert.deepEqual(await fs.readdir(target), [])
  assert.deepEqual(await storage.profileManifest(source, entries), before)
})

test('进程在提交中被终止后，重开先回退部分迁移，然后可以重新迁移', async () => {
  const { source, target, entries } = await fixture()
  const id = randomUUID(), stage = `.migration-stage-${id}`
  const manifest = await storage.profileManifest(source, entries)
  await fs.mkdir(path.join(target, stage))
  for (const entry of entries) await fs.cp(path.join(source, entry), path.join(target, stage, entry), { recursive: true })
  await fs.writeFile(path.join(target, storage.MIGRATION_JOURNAL), JSON.stringify({ version: 1, id, stage, entries, manifest }))
  await fs.writeFile(path.join(target, 'startup-errors.log'), 'previous startup recovery was interrupted')
  await fs.rename(path.join(target, stage, entries[0]), path.join(target, entries[0]))
  await assert.rejects(storage.migrateLegacyData(source, target), /上次数据迁移/)
  assert.equal(await storage.recoverInterruptedMigration(target), true)
  assert.deepEqual(await fs.readdir(target), ['startup-errors.log'])
  await storage.migrateLegacyData(source, target)
  assert.deepEqual(await storage.profileManifest(target, entries), manifest)
})

test('已完成迁移在清理前退出，恢复时保留启用的数据', async () => {
  const { source, target, entries } = await fixture()
  await storage.migrateLegacyData(source, target)
  const marker = JSON.parse(await fs.readFile(path.join(target, storage.STORAGE_MARKER), 'utf8'))
  const stage = `.migration-stage-${marker.migrationId}`
  const manifest = await storage.profileManifest(target, entries)
  await fs.mkdir(path.join(target, stage))
  await fs.writeFile(path.join(target, storage.MIGRATION_JOURNAL), JSON.stringify({ version: 1, id: marker.migrationId, stage, entries, manifest }))
  await fs.appendFile(path.join(target, 'desktop.log'), '\nstartup cleanup failed')
  await storage.recoverInterruptedMigration(target)
  assert.deepEqual(await storage.profileManifest(target, entries.filter(name => name !== 'desktop.log')), manifest.filter(entry => entry.path !== 'desktop.log'))
  assert.equal(storage.hasProfileData(target), true)
})

test('拒绝链接来源和越界迁移记录，不读取或清理链接目标', async () => {
  const { source, target, root } = await fixture()
  const external = path.join(root, 'external')
  await fs.mkdir(external)
  await fs.writeFile(path.join(external, 'keep'), 'retained')
  await fs.symlink(external, path.join(source, 'backups', 'linked'), 'junction')
  await assert.rejects(storage.migrateLegacyData(source, target), /不能是链接/)
  assert.equal(await fs.readFile(path.join(external, 'keep'), 'utf8'), 'retained')
  await fs.writeFile(path.join(target, storage.MIGRATION_JOURNAL), JSON.stringify({ version: 1, id: 'abc', stage: '../../external', entries: ['backups'], manifest: [] }))
  await assert.rejects(storage.recoverInterruptedMigration(target), /迁移记录无效/)
  assert.equal(await fs.readFile(path.join(external, 'keep'), 'utf8'), 'retained')
})

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

// Keep the database, its snapshots, and application preferences together. Caches
// and Chromium's process locks are deliberately regenerated at the destination.
const PROFILE_ENTRIES = ['IndexedDB', 'Local Storage', 'Session Storage', 'backups', 'window-state.json', 'desktop.log']
const STORAGE_MARKER = '.storage.json'
const MIGRATION_JOURNAL = '.migration.json'

function storagePaths({ isPackaged, executablePath, projectDirectory, appData, env = process.env }) {
  return {
    dataDirectory: path.resolve(env.HISTORY_MAP_USER_DATA || (isPackaged
      ? path.join(path.dirname(executablePath), 'data') : path.join(projectDirectory, '.dev-data'))),
    legacyDirectory: path.resolve(path.join(env.LOCALAPPDATA || appData, 'HistoricalMap')),
    offerLegacyMigration: isPackaged && !env.HISTORY_MAP_USER_DATA,
  }
}

function exists(filename) {
  try { fs.lstatSync(filename); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

function assertOrdinary(filename) {
  const info = fs.lstatSync(filename)
  if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) {
    throw new Error(`数据路径必须是普通文件或文件夹，不能是链接：${filename}`)
  }
  return info
}

function prepareDataDirectory(directory) {
  try {
    fs.mkdirSync(directory, { recursive: true })
    if (!assertOrdinary(directory).isDirectory()) throw new Error('数据路径不是文件夹')
    const probe = path.join(directory, `.write-test-${randomUUID()}`)
    fs.writeFileSync(probe, '', { flag: 'wx' })
    fs.unlinkSync(probe)
  } catch (error) {
    throw new Error(`无法写入应用数据目录：${directory}\n请关闭程序，将完整程序文件夹移到可写的位置，或重新选择可写的安装位置后重试。\n\n${error.message}`, { cause: error })
  }
}

function hasProfileData(directory) {
  return exists(path.join(directory, STORAGE_MARKER))
    || ['IndexedDB', 'Local Storage', 'Session Storage', 'backups'].some(name => exists(path.join(directory, name)))
}

async function writeJSON(filename, value) {
  const temporary = `${filename}.tmp-${randomUUID()}`
  try {
    const handle = await fsp.open(temporary, 'wx')
    try { await handle.writeFile(JSON.stringify(value, null, 2)); await handle.sync() } finally { await handle.close() }
    await fsp.rename(temporary, filename)
  } finally { await fsp.rm(temporary, { force: true }) }
}

async function markStorageInitialized(directory, details = {}) {
  if (!exists(path.join(directory, STORAGE_MARKER))) {
    await writeJSON(path.join(directory, STORAGE_MARKER), { version: 1, initializedAt: new Date().toISOString(), ...details })
  }
}

async function profileManifest(directory, entries) {
  const result = []
  async function visit(relative) {
    const absolute = path.join(directory, relative)
    const info = assertOrdinary(absolute)
    if (info.isDirectory()) {
      result.push({ path: relative, directory: true })
      for (const name of (await fsp.readdir(absolute)).sort()) await visit(path.join(relative, name))
    } else {
      const hash = createHash('sha256')
      for await (const chunk of fs.createReadStream(absolute)) hash.update(chunk)
      result.push({ path: relative, size: info.size, sha256: hash.digest('hex') })
    }
  }
  for (const entry of [...entries].sort()) await visit(entry)
  return result
}

async function removeStage(directory, stage) {
  // Recursive removal is confined to a generated child of this profile.
  if (path.dirname(stage) !== path.resolve(directory) || !/^\.migration-stage-[\da-f-]+$/.test(path.basename(stage))) {
    throw new Error(`迁移临时目录无效：${stage}`)
  }
  if (exists(stage)) {
    if (!assertOrdinary(stage).isDirectory()) throw new Error(`迁移临时路径不是文件夹：${stage}`)
    const parent = await fsp.realpath(directory)
    const actual = await fsp.realpath(stage)
    if (path.dirname(actual) !== parent) throw new Error(`迁移临时目录超出数据文件夹：${stage}`)
    await fsp.rm(stage, { recursive: true, force: true })
  }
}

function validateJournal(journal) {
  if (journal?.version !== 1 || !/^[\da-f-]+$/.test(journal.id)
    || journal.stage !== `.migration-stage-${journal.id}` || !Array.isArray(journal.entries)
    || !journal.entries.length || new Set(journal.entries).size !== journal.entries.length
    || journal.entries.some(name => !PROFILE_ENTRIES.includes(name)) || !Array.isArray(journal.manifest)) {
    throw new Error('迁移记录无效，请保留数据文件夹并从原始数据或 JSON 备份恢复。')
  }
}

async function recoverInterruptedMigration(directory) {
  const journalPath = path.join(directory, MIGRATION_JOURNAL)
  if (!exists(journalPath)) return false
  assertOrdinary(journalPath)
  const journal = JSON.parse(await fsp.readFile(journalPath, 'utf8'))
  validateJournal(journal)
  const stage = path.join(directory, journal.stage)
  if (exists(stage)) assertOrdinary(stage)
  let marker
  try { marker = JSON.parse(await fsp.readFile(path.join(directory, STORAGE_MARKER), 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  if (marker?.migrationId === journal.id) {
    // Startup error reporting may append diagnostics after a committed copy.
    const actual = await profileManifest(directory, journal.entries.filter(name => name !== 'desktop.log'))
    const expected = journal.manifest.filter(entry => entry.path !== 'desktop.log')
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('迁移后的数据校验失败，请保留数据文件夹和原始数据。')
  } else {
    // A crash during the commit is rolled back before Chromium can open the DB.
    if (!exists(stage)) throw new Error(`迁移临时数据缺失，请保留并检查：${directory}`)
    for (const entry of journal.entries) {
      const staged = path.join(stage, entry), destination = path.join(directory, entry)
      if (exists(staged) && exists(destination)) throw new Error(`迁移恢复发现数据冲突，未覆盖任何文件：${destination}`)
      if (!exists(staged)) {
        assertOrdinary(destination)
        await fsp.rename(destination, staged)
      }
    }
  }
  await removeStage(directory, stage)
  await fsp.unlink(journalPath)
  return true
}

async function migrateLegacyData(sourceDirectory, dataDirectory, { assertHeld = () => {} } = {}) {
  const source = path.resolve(sourceDirectory), destination = path.resolve(dataDirectory)
  const sourceReal = await fsp.realpath(source), destinationReal = await fsp.realpath(destination)
  for (const [parent, child] of [[sourceReal, destinationReal], [destinationReal, sourceReal]]) {
    const relative = path.relative(parent, child)
    if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
      throw new Error('迁移来源与目标目录不能相同或互相包含。')
    }
  }
  assertOrdinary(source); assertOrdinary(destination)
  if (exists(path.join(destination, MIGRATION_JOURNAL))) throw new Error('上次数据迁移尚未恢复，请重新启动程序后重试。')
  if (hasProfileData(destination)) throw new Error('当前应用目录已有数据，不能用旧版数据覆盖。请使用 JSON 导入。')
  // Preserve diagnostics from an earlier failed launch at this destination.
  const entries = PROFILE_ENTRIES.filter(name => exists(path.join(source, name))
    && !(name === 'desktop.log' && exists(path.join(destination, name))))
  if (!entries.length) throw new Error('旧版目录中没有可迁移的数据。')
  assertHeld()
  const manifest = await profileManifest(source, entries)
  const id = randomUUID(), stage = path.join(destination, `.migration-stage-${id}`)
  const journalPath = path.join(destination, MIGRATION_JOURNAL)
  const journal = { version: 1, id, stage: path.basename(stage), entries, manifest }
  await fsp.mkdir(stage)
  try {
    for (const entry of entries) {
      await fsp.cp(path.join(source, entry), path.join(stage, entry), { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
    }
    const copied = await profileManifest(stage, entries)
    const current = await profileManifest(source, entries)
    if (JSON.stringify(manifest) !== JSON.stringify(copied) || JSON.stringify(manifest) !== JSON.stringify(current)) {
      throw new Error('复制校验失败或旧数据发生变化，未启用迁移数据。请关闭旧程序后重试。')
    }
    assertHeld()
    if (hasProfileData(destination)) throw new Error('目标目录已出现数据，迁移已停止。')
    for (const entry of entries) {
      if (exists(path.join(destination, entry))) throw new Error(`目标目录已有文件，未覆盖：${path.join(destination, entry)}`)
    }
    await writeJSON(journalPath, journal)
    for (const entry of entries) {
      assertHeld()
      await fsp.rename(path.join(stage, entry), path.join(destination, entry))
    }
    assertHeld()
    await markStorageInitialized(destination, { mode: 'migrated', migrationId: id, sourceDirectory: source })
    await removeStage(destination, stage)
    await fsp.unlink(journalPath)
    return { migrated: true, entries, files: manifest.filter(entry => !entry.directory).length }
  } catch (error) {
    try {
      if (exists(journalPath)) await recoverInterruptedMigration(destination)
      else await removeStage(destination, stage)
    } catch (recoveryError) {
      throw new Error(`${error.message}\n迁移回退尚未完成，程序已停止。请保留原始数据及 ${destination}。\n${recoveryError.message}`, { cause: error })
    }
    throw error
  }
}

module.exports = { storagePaths, prepareDataDirectory, hasProfileData, markStorageInitialized,
  migrateLegacyData, recoverInterruptedMigration, profileManifest, PROFILE_ENTRIES, STORAGE_MARKER, MIGRATION_JOURNAL }

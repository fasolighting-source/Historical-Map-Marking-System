import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { assertExportBoundary, desktopExportPaths, finalizeDesktopExport, recoverDesktopExport, programPermissionTargets } from '../scripts/export-layout.mjs'
import verifyPackage from '../desktop/verify-package.cjs'

let directory, projectRoot
before(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-map-export-'))
  projectRoot = path.join(directory, 'source')
  await fs.mkdir(projectRoot)
})
after(async () => {
  const resolved = await fs.realpath(directory)
  const relative = path.relative(await fs.realpath(os.tmpdir()), resolved)
  assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  await fs.rm(resolved, { recursive: true, force: true })
})

test('导出路径读取完整版本号，不同版本保存到独立目录', () => {
  const current = desktopExportPaths(projectRoot, '2.0.0')
  const next = desktopExportPaths(projectRoot, '3.1.2')
  assert.equal(path.basename(current.versionDirectory), '历史标记系统-版本V2.0.0')
  assert.equal(path.basename(next.versionDirectory), '历史标记系统-版本V3.1.2')
  assert.notEqual(current.versionDirectory, next.versionDirectory)
  assert.equal(path.dirname(current.portableDirectory), current.versionDirectory)
  assert.equal(path.dirname(current.installerDirectory), current.versionDirectory)
  for (const version of ['../other', '2.0', '2.0.0/../other', '02.0.0']) {
    assert.throws(() => desktopExportPaths(projectRoot, version), /X.X.X/)
  }
})

test('整理免安装目录时保留安装包和其他版本，只替换当前版本的旧输出', async () => {
  const current = desktopExportPaths(projectRoot, '2.0.0')
  const previous = desktopExportPaths(projectRoot, '1.0.0')
  await fs.mkdir(path.join(current.unpackedDirectory, 'resources'), { recursive: true })
  await fs.mkdir(current.portableDirectory)
  await fs.mkdir(previous.portableDirectory, { recursive: true })
  await fs.writeFile(path.join(current.unpackedDirectory, '历史地图标记系统.exe'), 'new-exe')
  await fs.writeFile(path.join(current.unpackedDirectory, 'resources', 'app.asar'), 'new-resources')
  await fs.writeFile(path.join(current.portableDirectory, 'obsolete.dll'), 'old-file')
  const installer = path.join(current.installerDirectory, 'setup.exe')
  const previousExe = path.join(previous.portableDirectory, '历史地图标记系统.exe')
  await fs.writeFile(installer, 'installer')
  await fs.writeFile(previousExe, 'previous-exe')
  await finalizeDesktopExport(current)
  assert.equal(await fs.readFile(current.executablePath, 'utf8'), 'new-exe')
  assert.equal(await fs.readFile(path.join(current.portableDirectory, 'resources', 'app.asar'), 'utf8'), 'new-resources')
  assert.equal(await fs.readFile(installer, 'utf8'), 'installer')
  assert.equal(await fs.readFile(previousExe, 'utf8'), 'previous-exe')
  await assert.rejects(fs.access(path.join(current.portableDirectory, 'obsolete.dll')), { code: 'ENOENT' })
  await assert.rejects(fs.access(current.unpackedDirectory), { code: 'ENOENT' })
})

test('新输出不完整时保留当前免安装程序，并拒绝工作区外的输出目标', async () => {
  const paths = desktopExportPaths(projectRoot, '4.0.0')
  await fs.mkdir(paths.portableDirectory, { recursive: true })
  await fs.writeFile(paths.executablePath, 'preserved-exe')
  await assert.rejects(finalizeDesktopExport(paths), { code: 'ENOENT' })
  assert.equal(await fs.readFile(paths.executablePath, 'utf8'), 'preserved-exe')
  await assert.rejects(assertExportBoundary({ ...paths, portableDirectory: path.dirname(directory) }), /超出工作区/)
})

async function prepareReplacement(version) {
  const paths = desktopExportPaths(projectRoot, version)
  await fs.mkdir(path.join(paths.unpackedDirectory, 'resources'), { recursive: true })
  await fs.writeFile(path.join(paths.unpackedDirectory, '历史地图标记系统.exe'), 'new-exe')
  await fs.writeFile(path.join(paths.unpackedDirectory, 'resources', 'app.asar'), 'new-resources')
  await fs.mkdir(path.join(paths.portableDirectory, 'data', 'IndexedDB'), { recursive: true })
  await fs.writeFile(paths.executablePath, 'old-exe')
  await fs.writeFile(path.join(paths.portableDirectory, 'data', 'IndexedDB', 'records'), 'precious-user-data')
  return paths
}

test('沙箱读取权限只配置程序资源，保留已有资料及回退目录的访问权限', async () => {
  const paths = await prepareReplacement('5.4.1')
  for (const name of ['.history-full-old', '.data.instance-lock', '.dev-data']) await fs.mkdir(path.join(paths.portableDirectory, name))
  await fs.writeFile(path.join(paths.portableDirectory, '.data.full-restore.json'), 'journal')
  await fs.mkdir(path.join(paths.portableDirectory, 'resources'))
  const targets = await programPermissionTargets(paths)
  assert.deepEqual(targets.map(target => path.relative(paths.portableDirectory, target.filename)).sort(), ['', 'resources', '历史地图标记系统.exe'].sort())
  assert.equal(targets.find(target => target.filename === paths.portableDirectory).directory, false, '不对整个程序根目录递归授权')
  assert.equal(targets.find(target => path.basename(target.filename) === 'resources').directory, true)
})

test('同版本重新导出保留完整 data，且新安装包的干净构建不带用户资料', async () => {
  const paths = await prepareReplacement('5.0.0')
  await verifyPackage({ appOutDir: paths.unpackedDirectory })
  await fs.mkdir(path.join(paths.portableDirectory, 'data', 'backups'))
  await fs.writeFile(path.join(paths.portableDirectory, 'data', 'backups', 'history.json'), 'backup')
  await finalizeDesktopExport(paths)
  assert.equal(await fs.readFile(paths.executablePath, 'utf8'), 'new-exe')
  assert.equal(await fs.readFile(path.join(paths.portableDirectory, 'data', 'IndexedDB', 'records'), 'utf8'), 'precious-user-data')
  assert.equal(await fs.readFile(path.join(paths.portableDirectory, 'data', 'backups', 'history.json'), 'utf8'), 'backup')
  assert.equal((await fs.readdir(paths.versionDirectory)).some(name => name.startsWith('.免安装版-previous-')), false)
})

test('重新导出保留完整恢复的原数据副本和恢复日志，干净打包拒绝夹带', async () => {
  const paths = await prepareReplacement('5.4.0')
  const name = '.history-full-restore-test'
  await fs.mkdir(path.join(paths.portableDirectory, name, 'previous-data'), { recursive: true })
  await fs.writeFile(path.join(paths.portableDirectory, name, 'previous-data', 'records'), 'original-profile')
  await fs.writeFile(path.join(paths.portableDirectory, '.data.full-restore.json'), 'journal')
  await finalizeDesktopExport(paths)
  assert.equal(await fs.readFile(path.join(paths.portableDirectory, name, 'previous-data', 'records'), 'utf8'), 'original-profile')
  assert.equal(await fs.readFile(path.join(paths.portableDirectory, '.data.full-restore.json'), 'utf8'), 'journal')
  await fs.mkdir(paths.unpackedDirectory, { recursive: true })
  await fs.mkdir(path.join(paths.unpackedDirectory, name))
  await assert.rejects(verifyPackage({ appOutDir: paths.unpackedDirectory }), /包含用户数据/)
  await assert.rejects(recoverDesktopExport(paths), /意外包含用户 data/)
})

test('新程序就位失败时回滚旧程序和 data，不删除用户资料', async t => {
  const paths = await prepareReplacement('5.0.1')
  const rename = fs.rename.bind(fs)
  t.mock.method(fs, 'rename', async (source, destination) => {
    if (source === paths.unpackedDirectory && destination === paths.portableDirectory) {
      throw Object.assign(new Error('simulated locked destination'), { code: 'EPERM' })
    }
    return rename(source, destination)
  })
  await assert.rejects(finalizeDesktopExport(paths), { code: 'EPERM' })
  assert.equal(await fs.readFile(paths.executablePath, 'utf8'), 'old-exe')
  assert.equal(await fs.readFile(path.join(paths.portableDirectory, 'data', 'IndexedDB', 'records'), 'utf8'), 'precious-user-data')
  assert.equal(await fs.readFile(path.join(paths.unpackedDirectory, '历史地图标记系统.exe'), 'utf8'), 'new-exe')
  await assert.rejects(fs.access(path.join(paths.unpackedDirectory, 'data')), { code: 'ENOENT' })
})

test('打包前发现 staging 中混入 data 时停止，原程序与原数据完整保留', async () => {
  const paths = await prepareReplacement('5.0.2')
  await fs.mkdir(path.join(paths.unpackedDirectory, 'data'))
  await assert.rejects(verifyPackage({ appOutDir: paths.unpackedDirectory }), /包含用户数据/)
  await assert.rejects(finalizeDesktopExport(paths), /意外包含用户 data/)
  assert.equal(await fs.readFile(paths.executablePath, 'utf8'), 'old-exe')
  assert.equal(await fs.readFile(path.join(paths.portableDirectory, 'data', 'IndexedDB', 'records'), 'utf8'), 'precious-user-data')
})

test('拒绝 data 内的目录链接，链接目标与旧程序均保留', async () => {
  const paths = await prepareReplacement('5.0.3')
  const external = path.join(directory, 'external-profile')
  await fs.mkdir(external)
  await fs.writeFile(path.join(external, 'untouched'), 'external')
  await fs.symlink(external, path.join(paths.portableDirectory, 'data', 'linked'), 'junction')
  await assert.rejects(finalizeDesktopExport(paths), /链接或特殊文件/)
  assert.equal(await fs.readFile(path.join(external, 'untouched'), 'utf8'), 'external')
  assert.equal(await fs.readFile(paths.executablePath, 'utf8'), 'old-exe')
  // Remove only the link itself; the shared after hook can then clean ordinary directories.
  await fs.unlink(path.join(paths.portableDirectory, 'data', 'linked'))
})

test('中断在旧目录改名后，下次构建前恢复原程序和数据', async () => {
  const paths = await prepareReplacement('5.1.0')
  const previous = path.join(paths.versionDirectory, `.免安装版-previous-${randomUUID()}`)
  await fs.rename(paths.portableDirectory, previous)
  await recoverDesktopExport(paths)
  assert.equal(await fs.readFile(paths.executablePath, 'utf8'), 'old-exe')
  assert.equal(await fs.readFile(path.join(paths.portableDirectory, 'data', 'IndexedDB', 'records'), 'utf8'), 'precious-user-data')
  await assert.rejects(fs.access(previous), { code: 'ENOENT' })
  await assert.rejects(fs.access(path.join(paths.unpackedDirectory, 'data')), { code: 'ENOENT' })
})

test('中断在新程序就位后，下次构建前补回数据并清理旧程序', async () => {
  const paths = await prepareReplacement('5.1.1')
  const previous = path.join(paths.versionDirectory, `.免安装版-previous-${randomUUID()}`)
  await fs.rename(paths.portableDirectory, previous)
  await fs.rename(paths.unpackedDirectory, paths.portableDirectory)
  await recoverDesktopExport(paths)
  assert.equal(await fs.readFile(paths.executablePath, 'utf8'), 'new-exe')
  assert.equal(await fs.readFile(path.join(paths.portableDirectory, 'data', 'IndexedDB', 'records'), 'utf8'), 'precious-user-data')
  await assert.rejects(fs.access(previous), { code: 'ENOENT' })
  await recoverDesktopExport(paths)
})

test('中断在数据归位后，下次构建只清理无数据的旧程序目录', async () => {
  const paths = await prepareReplacement('5.1.2')
  const previous = path.join(paths.versionDirectory, `.免安装版-previous-${randomUUID()}`)
  await fs.rename(paths.portableDirectory, previous)
  await fs.rename(paths.unpackedDirectory, paths.portableDirectory)
  await fs.rename(path.join(previous, 'data'), path.join(paths.portableDirectory, 'data'))
  await recoverDesktopExport(paths)
  assert.equal(await fs.readFile(path.join(paths.portableDirectory, 'data', 'IndexedDB', 'records'), 'utf8'), 'precious-user-data')
  await assert.rejects(fs.access(previous), { code: 'ENOENT' })
})

test('中断恢复发现两份 data 时停止且保留两份，不选择覆盖', async () => {
  const paths = await prepareReplacement('5.1.3')
  const previous = path.join(paths.versionDirectory, `.免安装版-previous-${randomUUID()}`)
  await fs.rename(paths.portableDirectory, previous)
  await fs.rename(paths.unpackedDirectory, paths.portableDirectory)
  await fs.mkdir(path.join(paths.portableDirectory, 'data'))
  await fs.writeFile(path.join(paths.portableDirectory, 'data', 'new-records'), 'new-user-data')
  await assert.rejects(recoverDesktopExport(paths), /新旧目录都含 data/)
  assert.equal(await fs.readFile(path.join(previous, 'data', 'IndexedDB', 'records'), 'utf8'), 'precious-user-data')
  assert.equal(await fs.readFile(path.join(paths.portableDirectory, 'data', 'new-records'), 'utf8'), 'new-user-data')
})

test('构建开始前拒绝 staging 中已有的用户数据，避免 builder 清空它', async () => {
  const paths = await prepareReplacement('5.1.4')
  await fs.mkdir(path.join(paths.unpackedDirectory, 'data'))
  await fs.writeFile(path.join(paths.unpackedDirectory, 'data', 'records'), 'interrupted-stage-data')
  await assert.rejects(recoverDesktopExport(paths), /意外包含用户 data/)
  assert.equal(await fs.readFile(path.join(paths.unpackedDirectory, 'data', 'records'), 'utf8'), 'interrupted-stage-data')
})

test('新程序就位后转移 data 失败，恢复原程序且 staging 始终不含用户资料', async t => {
  const paths = await prepareReplacement('5.1.5')
  const rename = fs.rename.bind(fs)
  t.mock.method(fs, 'rename', async (source, destination) => {
    if (path.basename(source) === 'data' && destination === path.join(paths.portableDirectory, 'data')) {
      throw Object.assign(new Error('simulated locked profile'), { code: 'EPERM' })
    }
    return rename(source, destination)
  })
  await assert.rejects(finalizeDesktopExport(paths), { code: 'EPERM' })
  assert.equal(await fs.readFile(paths.executablePath, 'utf8'), 'old-exe')
  assert.equal(await fs.readFile(path.join(paths.portableDirectory, 'data', 'IndexedDB', 'records'), 'utf8'), 'precious-user-data')
  assert.equal(await fs.readFile(path.join(paths.unpackedDirectory, '历史地图标记系统.exe'), 'utf8'), 'new-exe')
  await assert.rejects(fs.access(path.join(paths.unpackedDirectory, 'data')), { code: 'ENOENT' })
})

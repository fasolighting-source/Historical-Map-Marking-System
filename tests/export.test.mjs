import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { assertExportBoundary, desktopExportPaths, finalizeDesktopExport } from '../scripts/export-layout.mjs'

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

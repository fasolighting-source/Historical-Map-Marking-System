import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import asar from '@electron/asar'
import { desktopExportPaths } from './export-layout.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(await fs.readFile(path.join(project, 'package.json'), 'utf8'))
const paths = desktopExportPaths(project, manifest.version)
const archive = path.join(paths.portableDirectory, 'resources', 'app.asar')
const setup = path.join(paths.installerDirectory, `历史地图标记系统-${manifest.version}-安装.exe`)
async function hash(file, algorithm = 'sha256', encoding = 'hex') {
  const digest = createHash(algorithm)
  for await (const bytes of createReadStream(file)) digest.update(bytes)
  return digest.digest(encoding)
}
for (const name of (await fs.readdir(path.join(project, 'desktop'))).filter(name => name.endsWith('.cjs'))) {
  const relative = path.join('desktop', name)
  assert(asar.extractFile(archive, relative).equals(await fs.readFile(path.join(project, relative))), `桌面源码不一致：${relative}`)
}
for (const name of await fs.readdir(path.join(project, 'dist', 'assets'))) {
  const relative = path.join('dist', 'assets', name)
  assert(asar.extractFile(archive, relative).equals(await fs.readFile(path.join(project, relative))), `界面构建不一致：${relative}`)
}
assert(asar.extractFile(archive, path.join('dist', 'index.html')).equals(await fs.readFile(path.join(project, 'dist/index.html'))))
assert.equal(JSON.parse(asar.extractFile(archive, 'package.json')).version, manifest.version)
assert.equal(JSON.parse(await fs.readFile(path.join(project, 'package-lock.json'), 'utf8')).version, manifest.version)
const names = await fs.readdir(paths.portableDirectory)
const localProfileEntries = names.filter(name => /^(data|\.dev-data)$/i.test(name) || /^\.history-full-/.test(name) || name.endsWith('.instance-lock'))
assert(!localProfileEntries.length || process.argv.includes('--preserve-local-data'), '本地免安装目录存在用户数据；同版更新核对请显式传入 --preserve-local-data')
assert(!names.includes('.dev-data'), '发行目录夹带开发资料')
const map = path.join(paths.portableDirectory, 'resources', 'maps', 'world_z8.pmtiles')
assert.equal((await fs.stat(map)).size, 555796566)
const mapHash = await hash(map)
assert.equal(mapHash, await hash(path.join(project, 'public/world_z8.pmtiles')))
const yaml = await fs.readFile(path.join(paths.installerDirectory, 'latest.yml'), 'utf8')
assert.equal(await hash(setup, 'sha512', 'base64'), yaml.match(/sha512:\s*(\S+)/)[1])
console.log('PASS: 版本、所有桌面模块与界面资源匹配最终源码，离线地图及安装包校验一致' + (localProfileEntries.length ? '；本地免安装目录保留已有用户数据' : '，无个人数据'))

// Read the installer payload without running its registry/shortcut operations.
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-map-release-'))
try {
  const run = promisify(execFile)
  const seven = path.join(project, 'node_modules/electron-winstaller/vendor/7z.exe')
  await run(seven, ['x', setup, '-o' + temporary, '$PLUGINSDIR\\app-64.7z', '-y'], { windowsHide: true, maxBuffer: 1024 * 1024 })
  const payload = path.join(temporary, '$PLUGINSDIR', 'app-64.7z')
  const listing = await run(seven, ['l', '-slt', payload], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
  const payloadPaths = listing.stdout.split(/\r?\n/).filter(line => line.startsWith('Path = ')).map(line => line.slice(7).replaceAll('\\', '/'))
  assert(!payloadPaths.some(name => /^(data|\.dev-data|\.history-full-[^/]*|\.data\.instance-lock)(\/|$)/i.test(name)), '安装包夹带个人数据')
  const extracted = path.join(temporary, 'payload')
  await run(seven, ['x', payload, '-o' + extracted, 'resources\\app.asar', 'resources\\maps\\world_z8.pmtiles', '历史地图标记系统.exe', '使用说明.txt', '-y'], { windowsHide: true, maxBuffer: 1024 * 1024 })
  for (const relative of ['resources/app.asar', '历史地图标记系统.exe', '使用说明.txt']) {
    assert.equal(await hash(path.join(extracted, relative)), await hash(path.join(paths.portableDirectory, relative)), `安装版与免安装版不同：${relative}`)
  }
  assert.equal(await hash(path.join(extracted, 'resources/maps/world_z8.pmtiles')), mapHash)
  console.log('PASS: 实际解包安装程序，EXE、ASAR、说明与离线地图和免安装版逐字节一致')
} finally {
  const actual = await fs.realpath(temporary), parent = await fs.realpath(os.tmpdir())
  const relative = path.relative(parent, actual)
  assert(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  await fs.rm(actual, { recursive: true, force: true })
}

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ensureMap, splitMap } from '../scripts/map-assets.mjs'

const directories = []
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-map-parts-'))
  directories.push(root)
  await fs.mkdir(path.join(root, 'public'))
  const filename = path.join(root, 'public', 'world_z8.pmtiles')
  const original = Buffer.from(Array.from({ length: 511 }, (_, index) => index % 256))
  await fs.writeFile(filename, original)
  const manifest = await splitMap(root, { chunkBytes: 80 })
  return { root, filename, original, manifest, parts: path.join(root, 'map-data', 'world_z8') }
}

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    const resolved = await fs.realpath(directory)
    const relative = path.relative(await fs.realpath(os.tmpdir()), resolved)
    assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
    await fs.rm(resolved, { recursive: true, force: true })
  }
})

test('分片可物理还原完整地图，逐字节一致且有效地图不重复写入', async () => {
  const data = await fixture()
  assert.equal(data.manifest.parts.length, 7)
  assert.ok(data.manifest.parts.every((part) => part.size <= 80))
  await fs.unlink(data.filename)
  assert.equal((await ensureMap(data.root)).restored, true)
  assert.deepEqual(await fs.readFile(data.filename), data.original)
  const before = await fs.stat(data.filename)
  assert.equal((await ensureMap(data.root)).restored, false)
  assert.equal((await fs.stat(data.filename)).mtimeMs, before.mtimeMs)
})

test('完整地图被同长度内容损坏时也会通过哈希识别并恢复', async () => {
  const data = await fixture()
  await fs.writeFile(data.filename, Buffer.alloc(data.original.length, 1))
  assert.equal((await ensureMap(data.root)).restored, true)
  assert.deepEqual(await fs.readFile(data.filename), data.original)
})

test('缺少分片时明确报错，不用不完整结果覆盖原文件', async () => {
  const data = await fixture()
  await fs.writeFile(data.filename, 'preserve-existing-file')
  await fs.unlink(path.join(data.parts, data.manifest.parts[2].name))
  await assert.rejects(ensureMap(data.root), /缺少地图分片/)
  assert.equal(await fs.readFile(data.filename, 'utf8'), 'preserve-existing-file')
})

test('分片内容损坏时校验失败并保留原文件', async () => {
  const data = await fixture()
  await fs.writeFile(data.filename, 'preserve-existing-file')
  const part = data.manifest.parts[1]
  await fs.writeFile(path.join(data.parts, part.name), Buffer.alloc(part.size, 1))
  await assert.rejects(ensureMap(data.root), /分片校验失败/)
  assert.equal(await fs.readFile(data.filename, 'utf8'), 'preserve-existing-file')
})

test('清单中的目录穿越和无效分片大小被拒绝', async () => {
  const data = await fixture()
  data.manifest.parts[0].name = '../outside.bin'
  await fs.writeFile(path.join(data.parts, 'manifest.json'), JSON.stringify(data.manifest))
  await assert.rejects(ensureMap(data.root), /清单格式不正确/)
  await assert.rejects(splitMap(data.root, { chunkBytes: 25 * 1024 * 1024 }), /24 MiB/)
})

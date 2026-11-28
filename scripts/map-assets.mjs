import fs from 'node:fs/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

export const MAP_CHUNK_BYTES = 24 * 1024 * 1024
const MAP_NAME = 'world_z8.pmtiles'
const SHA256 = /^[a-f0-9]{64}$/
const preparations = new Map()

function pathsFor(projectRoot) {
  const root = path.resolve(projectRoot)
  return {
    root,
    map: path.join(root, 'public', MAP_NAME),
    parts: path.join(root, 'map-data', 'world_z8'),
    cache: path.join(root, '.cache', 'map-assets'),
  }
}

function inside(root, target) {
  const relative = path.relative(root, target)
  return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

async function assertLocalPath(root, target) {
  if (!inside(root, target)) throw new Error(`地图文件路径超出工程目录：${target}`)
  const realRoot = await fs.realpath(root)
  let existing = target
  while (true) {
    try {
      const resolved = await fs.realpath(existing)
      if (path.relative(realRoot, resolved) && !inside(realRoot, resolved)) {
        throw new Error(`地图文件路径指向工程目录之外：${target}`)
      }
      return
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      existing = path.dirname(existing)
    }
  }
}

async function removeLocal(root, directory) {
  await assertLocalPath(root, directory)
  await fs.rm(directory, { recursive: true, force: true })
}

async function makeStage(paths, prefix) {
  await assertLocalPath(paths.root, paths.cache)
  await fs.mkdir(paths.cache, { recursive: true })
  return fs.mkdtemp(path.join(paths.cache, prefix))
}

async function hashFile(filename) {
  const digest = createHash('sha256')
  for await (const bytes of createReadStream(filename)) digest.update(bytes)
  return digest.digest('hex')
}

function partName(index) {
  return `part-${String(index + 1).padStart(3, '0')}.bin`
}

function validateManifest(manifest) {
  if (!manifest || manifest.format !== 1 || manifest.filename !== MAP_NAME
    || !Number.isSafeInteger(manifest.size) || manifest.size <= 0 || !SHA256.test(manifest.sha256)
    || !Number.isSafeInteger(manifest.chunkSize) || manifest.chunkSize <= 0 || manifest.chunkSize > MAP_CHUNK_BYTES
    || !Array.isArray(manifest.parts) || manifest.parts.length !== Math.ceil(manifest.size / manifest.chunkSize)
    || !manifest.parts.every((part, index) => part && part.name === partName(index)
      && part.size === Math.min(manifest.chunkSize, manifest.size - index * manifest.chunkSize)
      && SHA256.test(part.sha256))) {
    throw new Error('地图分片清单格式不正确，请重新获取 map-data/world_z8')
  }
  return manifest
}

export async function splitMap(projectRoot, { chunkBytes = MAP_CHUNK_BYTES } = {}) {
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes <= 0 || chunkBytes > MAP_CHUNK_BYTES) {
    throw new Error('地图分片大小必须在 1 字节到 24 MiB 之间')
  }
  const paths = pathsFor(projectRoot)
  await assertLocalPath(paths.root, paths.map)
  await assertLocalPath(paths.root, paths.parts)
  const staging = await makeStage(paths, 'split-')
  let source
  let previous
  try {
    source = await fs.open(paths.map, 'r')
    const info = await source.stat()
    if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size <= 0) throw new Error('原始地图文件无效')
    const digest = createHash('sha256')
    const buffer = Buffer.alloc(Math.min(chunkBytes, info.size))
    const parts = []
    let position = 0
    while (position < info.size) {
      const size = Math.min(chunkBytes, info.size - position)
      let received = 0
      while (received < size) {
        const { bytesRead } = await source.read(buffer, received, size - received, position + received)
        if (!bytesRead) throw new Error('分片过程中原始地图发生变化，请重试')
        received += bytesRead
      }
      const bytes = buffer.subarray(0, size)
      const name = partName(parts.length)
      await fs.writeFile(path.join(staging, name), bytes)
      digest.update(bytes)
      parts.push({ name, size, sha256: createHash('sha256').update(bytes).digest('hex') })
      position += size
    }
    const finalInfo = await source.stat()
    if (finalInfo.size !== info.size || finalInfo.mtimeMs !== info.mtimeMs) throw new Error('分片过程中原始地图发生变化，请重试')
    const manifest = { format: 1, filename: MAP_NAME, size: info.size, sha256: digest.digest('hex'), chunkSize: chunkBytes, parts }
    await fs.writeFile(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
    await assertLocalPath(paths.root, paths.parts)
    await fs.mkdir(path.dirname(paths.parts), { recursive: true })
    try {
      await fs.lstat(paths.parts)
      previous = staging + '-previous'
      await assertLocalPath(paths.root, previous)
      await fs.rename(paths.parts, previous)
    } catch (error) { if (error.code !== 'ENOENT') throw error }
    try { await fs.rename(staging, paths.parts) }
    catch (error) {
      if (previous) await fs.rename(previous, paths.parts)
      throw error
    }
    if (previous) await removeLocal(paths.root, previous)
    return manifest
  } finally {
    await source?.close()
    await removeLocal(paths.root, staging)
  }
}

async function prepareMap(projectRoot) {
  const paths = pathsFor(projectRoot)
  const manifestPath = path.join(paths.parts, 'manifest.json')
  await assertLocalPath(paths.root, manifestPath)
  const manifest = validateManifest(JSON.parse(await fs.readFile(manifestPath, 'utf8')))
  await assertLocalPath(paths.root, paths.map)
  try {
    const info = await fs.stat(paths.map)
    if (info.isFile() && info.size === manifest.size && await hashFile(paths.map) === manifest.sha256) {
      return { ...manifest, path: paths.map, restored: false }
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error }

  const staging = await makeStage(paths, 'restore-')
  try {
    const digest = createHash('sha256')
    async function* readParts() {
      for (const part of manifest.parts) {
        const filename = path.join(paths.parts, part.name)
        await assertLocalPath(paths.root, filename)
        let info
        try { info = await fs.stat(filename) }
        catch (error) {
          if (error.code === 'ENOENT') throw new Error(`缺少地图分片：${part.name}`)
          throw error
        }
        if (!info.isFile() || info.size !== part.size) throw new Error(`地图分片大小不正确：${part.name}`)
        const partDigest = createHash('sha256')
        let received = 0
        for await (const bytes of createReadStream(filename)) {
          received += bytes.length
          digest.update(bytes)
          partDigest.update(bytes)
          yield bytes
        }
        if (received !== part.size || partDigest.digest('hex') !== part.sha256) throw new Error(`地图分片校验失败：${part.name}`)
      }
    }
    const temporaryMap = path.join(staging, MAP_NAME)
    await pipeline(Readable.from(readParts()), createWriteStream(temporaryMap, { flags: 'wx' }))
    if ((await fs.stat(temporaryMap)).size !== manifest.size || digest.digest('hex') !== manifest.sha256) {
      throw new Error('合并后的地图完整性校验失败')
    }
    await assertLocalPath(paths.root, paths.map)
    await fs.mkdir(path.dirname(paths.map), { recursive: true })
    await fs.rename(temporaryMap, paths.map)
    return { ...manifest, path: paths.map, restored: true }
  } finally { await removeLocal(paths.root, staging) }
}

export function ensureMap(projectRoot) {
  const root = path.resolve(projectRoot)
  if (!preparations.has(root)) {
    preparations.set(root, prepareMap(root).finally(() => preparations.delete(root)))
  }
  return preparations.get(root)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const projectRoot = fileURLToPath(new URL('../', import.meta.url))
  const action = process.argv[2] || 'prepare'
  const result = action === 'split' ? await splitMap(projectRoot)
    : action === 'prepare' ? await ensureMap(projectRoot)
      : (() => { throw new Error('地图命令仅支持 split 或 prepare') })()
  console.log(`地图${action === 'split' ? '分片完成' : result.restored ? '已无损合并' : '校验通过'}：${result.parts.length} 个分片，${result.size} 字节，SHA-256 ${result.sha256}`)
}

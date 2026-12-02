import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export function desktopExportPaths(projectRoot, version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error('导出版本号必须为 X.X.X 格式，例如 2.0.0')
  }
  const workspaceRoot = path.dirname(path.resolve(projectRoot))
  const exportRoot = path.join(workspaceRoot, '程序导出')
  const versionDirectory = path.join(exportRoot, `历史标记系统-版本V${version}`)
  const installerDirectory = path.join(versionDirectory, '安装版')
  const portableDirectory = path.join(versionDirectory, '免安装版')
  return {
    workspaceRoot, exportRoot, versionDirectory, installerDirectory, portableDirectory,
    unpackedDirectory: path.join(installerDirectory, 'win-unpacked'),
    executablePath: path.join(portableDirectory, '历史地图标记系统.exe'),
  }
}

export async function assertExportBoundary(paths) {
  const realWorkspace = await fs.realpath(paths.workspaceRoot)
  for (const directory of [paths.exportRoot, paths.versionDirectory, paths.installerDirectory,
    paths.unpackedDirectory, paths.portableDirectory]) {
    const relative = path.relative(paths.workspaceRoot, directory)
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error(`导出路径超出工作区：${directory}`)
    }
    try {
      const info = await fs.lstat(directory)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`导出路径必须是普通文件夹：${directory}`)
      const realDirectory = await fs.realpath(directory)
      const realRelative = path.relative(realWorkspace, realDirectory)
      if (!realRelative || realRelative === '..' || realRelative.startsWith('..' + path.sep) || path.isAbsolute(realRelative)) {
        throw new Error(`导出路径指向工作区之外：${directory}`)
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
}

async function ordinaryTree(directory) {
  const info = await fs.lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`导出目录必须是普通文件夹：${directory}`)
  for (const item of await fs.readdir(directory, { withFileTypes: true })) {
    const filename = path.join(directory, item.name)
    if (item.isSymbolicLink() || (!item.isDirectory() && !item.isFile())) {
      throw new Error(`导出目录包含链接或特殊文件，请先移除后重试：${filename}`)
    }
    if (item.isDirectory()) await ordinaryTree(filename)
  }
}

async function exists(filename) {
  try { await fs.lstat(filename); return true }
  catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

const isPersonalEntry = name => ['data', '.data.instance-lock'].includes(name.toLowerCase()) || /^\.history-full-/i.test(name) || /^\.data\.full-/i.test(name)
export async function programPermissionTargets(paths) {
  await assertExportBoundary(paths)
  const targets = [{ filename: paths.portableDirectory, directory: false }]
  for (const item of await fs.readdir(paths.portableDirectory, { withFileTypes: true })) {
    if (isPersonalEntry(item.name) || item.name === '.dev-data') continue
    if (item.isSymbolicLink()) throw new Error('程序资源不能是目录链接')
    targets.push({ filename: path.join(paths.portableDirectory, item.name), directory: item.isDirectory() })
  }
  return targets
}
async function personalEntries(directory) {
  if (!await exists(directory)) return []
  return (await fs.readdir(directory)).filter(isPersonalEntry)
}
async function transferPersonalEntries(previous, current) {
  for (const name of await personalEntries(previous)) {
    if (await exists(path.join(current, name))) throw new Error(`新旧目录都含 ${name}，已停止以防覆盖，请保留并核对：${previous}；${current}`)
    await fs.rename(path.join(previous, name), path.join(current, name))
  }
}

async function assertCleanStaging(paths) {
  if ((await personalEntries(paths.unpackedDirectory)).length) {
    throw new Error(`新构建目录意外包含用户 data，已停止导出，请保留该目录：${paths.unpackedDirectory}`)
  }
}

async function removePreviousProgram(paths, previous) {
  await assertExportBoundary({ ...paths, portableDirectory: previous })
  await ordinaryTree(previous)
  if ((await personalEntries(previous)).length) throw new Error(`旧目录仍含用户数据，已保留：${previous}`)
  await fs.rm(previous, { recursive: true, force: true })
}

export async function recoverDesktopExport(paths) {
  await assertExportBoundary(paths)
  // This runs before electron-builder is allowed to empty win-unpacked. Data
  // from any interrupted/older export must never be silently erased there.
  await assertCleanStaging(paths)
  if (!await exists(paths.versionDirectory)) return
  const interrupted = (await fs.readdir(paths.versionDirectory))
    .filter(name => /^\.免安装版-previous-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name))
  if (!interrupted.length) return
  if (interrupted.length !== 1) {
    throw new Error(`发现多份未完成的导出，已停止以保留全部资料，请核对：${interrupted.map(name => path.join(paths.versionDirectory, name)).join('；')}`)
  }
  const previous = path.join(paths.versionDirectory, interrupted[0])
  await assertExportBoundary({ ...paths, portableDirectory: previous })
  await ordinaryTree(previous)
  if (!await exists(paths.portableDirectory)) {
    // Interruption before promotion: put the original program + data back.
    await fs.rename(previous, paths.portableDirectory)
    return
  }
  await ordinaryTree(paths.portableDirectory)
  if ((await personalEntries(previous)).length) {
    // Interruption after promotion: only attach data to a complete new program.
    await fs.access(paths.executablePath)
    await fs.access(path.join(paths.portableDirectory, 'resources', 'app.asar'))
    await transferPersonalEntries(previous, paths.portableDirectory)
  }
  await removePreviousProgram(paths, previous)
}

export async function finalizeDesktopExport(paths) {
  await recoverDesktopExport(paths)
  await fs.access(path.join(paths.unpackedDirectory, '历史地图标记系统.exe'))
  await fs.access(path.join(paths.unpackedDirectory, 'resources', 'app.asar'))
  await ordinaryTree(paths.unpackedDirectory)
  // A clean build must never ship a developer's profile inside the installer.
  await assertCleanStaging(paths)
  const hadPrevious = await exists(paths.portableDirectory)
  if (hadPrevious) await ordinaryTree(paths.portableDirectory)
  const previous = path.join(paths.versionDirectory, `.免安装版-previous-${randomUUID()}`)
  const currentData = path.join(paths.portableDirectory, 'data')
  let movedPrevious = false
  let promoted = false
  try {
    if (hadPrevious) {
      await assertExportBoundary(paths)
      await fs.rename(paths.portableDirectory, previous)
      movedPrevious = true
    }
    await fs.rename(paths.unpackedDirectory, paths.portableDirectory)
    promoted = true
    // Keep the original profile outside builder staging until promotion. An
    // abrupt process exit can then be recovered before the next build starts.
    if (movedPrevious) await transferPersonalEntries(previous, paths.portableDirectory)
  } catch (error) {
    try {
      if (promoted) {
        if (await exists(currentData)) throw new Error(`新程序目录已有 data，已保留以防覆盖：${currentData}`)
        await fs.rename(paths.portableDirectory, paths.unpackedDirectory)
      }
      if (movedPrevious) await fs.rename(previous, paths.portableDirectory)
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], `导出未完成，原程序或数据已保留，请勿删除这些目录：${previous}；${paths.portableDirectory}；${paths.unpackedDirectory}`)
    }
    throw error
  }
  if (movedPrevious) {
    // This directory now contains program files only. Never recursively delete
    // the previous installation until its data is safely in the new one.
    await removePreviousProgram(paths, previous)
  }
}

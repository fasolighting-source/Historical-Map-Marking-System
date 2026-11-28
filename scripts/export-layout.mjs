import fs from 'node:fs/promises'
import path from 'node:path'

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

export async function finalizeDesktopExport(paths) {
  // Verify every resolved destination before replacing generated program files.
  await assertExportBoundary(paths)
  await fs.access(path.join(paths.unpackedDirectory, '历史地图标记系统.exe'))
  await fs.access(path.join(paths.unpackedDirectory, 'resources', 'app.asar'))
  await fs.rm(paths.portableDirectory, { recursive: true, force: true })
  await fs.rename(paths.unpackedDirectory, paths.portableDirectory)
}

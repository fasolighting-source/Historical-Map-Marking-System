import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { build as buildRenderer } from 'vite'
import builder from 'electron-builder'
import { assertExportBoundary, desktopExportPaths, finalizeDesktopExport, recoverDesktopExport, programPermissionTargets } from './export-layout.mjs'
import { ensureMap } from './map-assets.mjs'

const projectRoot = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
if (args.some((arg) => arg !== '--dir')) throw new Error('仅支持 --dir（只导出免安装版）选项')
const directoryOnly = args.includes('--dir')
const manifest = JSON.parse(await fs.readFile(path.join(projectRoot, 'package.json'), 'utf8'))
const paths = desktopExportPaths(projectRoot, manifest.version)

function run(executable, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: projectRoot, stdio: 'inherit', windowsHide: true,
    })
    child.once('error', reject)
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`导出步骤失败，退出码：${code}`)))
  })
}

await recoverDesktopExport(paths)
await ensureMap(projectRoot)
await run(process.execPath, [path.join(projectRoot, 'node_modules/typescript/bin/tsc'), '--noEmit'])
await buildRenderer({ root: projectRoot, mode: 'desktop' })
await fs.mkdir(paths.installerDirectory, { recursive: true })
await assertExportBoundary(paths)
await builder.build({
  projectDir: projectRoot,
  targets: builder.Platform.WINDOWS.createTarget(directoryOnly ? 'dir' : 'nsis', builder.Arch.x64),
  config: { directories: { output: paths.installerDirectory } },
  publish: 'never',
})
await finalizeDesktopExport(paths)
if (process.platform === 'win32') {
  await assertExportBoundary(paths)
  // Workspace-specific ACLs must still allow Electron's sandbox to read its
  // program files. Grant read/execute only, confined to the exported program.
  for (const target of await programPermissionTargets(paths)) {
    await run('icacls.exe', [target.filename, '/grant', target.directory ? '*S-1-15-2-1:(OI)(CI)(RX)' : '*S-1-15-2-1:(RX)', ...(target.directory ? ['/T'] : []), '/Q'])
  }
}
console.log(`\n免安装版：${paths.portableDirectory}`)
if (!directoryOnly) console.log(`安装包：${path.join(paths.installerDirectory, `历史地图标记系统-${manifest.version}-安装.exe`)}`)
console.log(`导出完成：${paths.versionDirectory}`)

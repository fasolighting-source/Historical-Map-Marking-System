import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

async function findCompiler() {
  if (process.env.HISTORY_MAP_MAKENSIS) return process.env.HISTORY_MAP_MAKENSIS
  const cache = path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache')
  try {
    for (const entry of await fs.readdir(cache)) {
      if (!/^nsis-\d/.test(entry)) continue
      const location = path.join(cache, entry)
      for (const directory of await fs.readdir(location)) {
        const candidate = path.join(location, directory, 'Bin', 'makensis.exe')
        try { await fs.access(candidate); return candidate } catch { /* Other cache entries. */ }
        const direct = path.join(location, directory, 'makensis.exe')
        try { await fs.access(direct); return direct } catch { /* Other cache entries. */ }
      }
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error }
}

test('实际 NSIS 卸载与升级保留 data，清理程序文件且不跟随目录链接', async t => {
  if (process.platform !== 'win32') return t.skip('需要 Windows NSIS 执行环境')
  const compiler = await findCompiler()
  if (!compiler) return t.skip('本机未缓存 makensis，可用 HISTORY_MAP_MAKENSIS 指定')
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-map-nsis-'))
  try {
    const include = fileURLToPath(new URL('../desktop/installer.nsh', import.meta.url))
    const script = path.join(directory, 'test.nsi')
    const harness = path.join(directory, 'harness.exe')
    const uninstaller = path.join(directory, 'uninstall.exe')
    await fs.writeFile(script, `\ufeffUnicode true
RequestExecutionLevel user
Name "HistoricalMap data preservation test"
OutFile "${harness}"
SilentInstall silent
!define BUILD_UNINSTALLER
!include "${include}"
Function .onInit
  WriteUninstaller "${uninstaller}"
  SetErrorLevel 0
  Quit
FunctionEnd
Section
SectionEnd
Section "Uninstall"
  !insertmacro customRemoveFiles
SectionEnd
`, 'utf8')
    await run(compiler, ['/V2', script], { windowsHide: true, timeout: 20000 })
    await run(harness, ['/S'], { windowsHide: true, timeout: 10000 })
    for (const mode of ['uninstall', 'updated']) {
      const target = path.join(directory, `${mode} with spaces`)
      const external = path.join(directory, `external-${mode}`)
      await fs.mkdir(path.join(target, 'data', 'IndexedDB'), { recursive: true })
      await fs.mkdir(path.join(target, 'resources', 'maps'), { recursive: true })
      await fs.mkdir(external)
      await fs.writeFile(path.join(target, 'data', 'IndexedDB', 'records'), 'keep-events')
      await fs.writeFile(path.join(target, 'data', 'window-state.json'), 'keep-settings')
      await fs.mkdir(path.join(target, '.history-full-test', 'previous-data'), { recursive: true })
      await fs.writeFile(path.join(target, '.history-full-test', 'previous-data', 'records'), 'keep-rollback')
      await fs.writeFile(path.join(target, '.data.full-restore.json'), 'keep-journal')
      await fs.mkdir(path.join(target, '.data.instance-lock'))
      await fs.writeFile(path.join(target, '.data.instance-lock', 'lock'), 'keep-lock')
      await fs.writeFile(path.join(target, 'resources', 'maps', 'map.pmtiles'), 'program-map')
      await fs.writeFile(path.join(target, 'app.exe'), 'program-executable')
      await fs.writeFile(path.join(external, 'keep'), 'outside-target')
      await fs.symlink(external, path.join(target, 'resources', 'linked'), 'junction')
      const executable = path.join(target, 'uninstall.exe')
      await fs.copyFile(uninstaller, executable)
      await run(executable, ['/S', ...(mode === 'updated' ? ['--updated'] : []), `_?=${target}`], {
        windowsHide: true, windowsVerbatimArguments: true, timeout: 10000,
      })
      assert.equal(await fs.readFile(path.join(target, 'data', 'IndexedDB', 'records'), 'utf8'), 'keep-events')
      assert.equal(await fs.readFile(path.join(target, 'data', 'window-state.json'), 'utf8'), 'keep-settings')
      assert.equal(await fs.readFile(path.join(target, '.history-full-test', 'previous-data', 'records'), 'utf8'), 'keep-rollback')
      assert.equal(await fs.readFile(path.join(target, '.data.full-restore.json'), 'utf8'), 'keep-journal')
      assert.equal(await fs.readFile(path.join(target, '.data.instance-lock', 'lock'), 'utf8'), 'keep-lock')
      assert.equal(await fs.readFile(path.join(external, 'keep'), 'utf8'), 'outside-target')
      await assert.rejects(fs.access(path.join(target, 'app.exe')), { code: 'ENOENT' })
      await assert.rejects(fs.access(path.join(target, 'resources', 'maps', 'map.pmtiles')), { code: 'ENOENT' })
      await fs.unlink(path.join(target, 'resources', 'linked'))
    }
  } finally {
    const real = await fs.realpath(directory)
    const relative = path.relative(await fs.realpath(os.tmpdir()), real)
    assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
    await fs.rm(real, { recursive: true, force: true })
  }
})

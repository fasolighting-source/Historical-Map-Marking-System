import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import backup from '../desktop/full-backup.cjs'
import lease from '../desktop/migration-lease.cjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const executable = path.resolve(process.argv[2] || path.join(project, 'node_modules/electron/dist/electron.exe'))
const packaged = process.argv.length > 2
const args = packaged ? [] : [project]
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-archive-smoke-'))
const profile = path.join(root, 'profile'), control = path.join(root, 'control')
const version = JSON.parse(await fs.readFile(path.join(project, 'package.json'), 'utf8')).version
await fs.mkdir(path.join(profile, 'IndexedDB'), { recursive: true })
await fs.mkdir(control)
await fs.writeFile(path.join(profile, 'IndexedDB', 'original.log'), 'profile-original')
await fs.mkdir(path.join(profile, 'Local Storage'))
await fs.writeFile(path.join(profile, 'Local Storage', 'settings'), 'default=1911-10-10')

async function run(kind, archive, task) {
  task ||= await backup.makeTask(profile)
  const resultMarker = path.join(task, 'relaunched')
  const jobFile = path.join(task, 'job.json')
  // The actual packaged Electron helper performs all profile work. The restart
  // target is an inert Node process so this test never creates a user window.
  await backup.writeJSON(jobFile, { format: 1, profile, kind, archive, task, parentPid: 2147483646,
    executable: process.execPath, arguments: ['-e', 'require("node:fs").writeFileSync(process.argv[1],"ok")', resultMarker], version })
  const env = { ...process.env, HISTORY_MAP_ARCHIVE_JOB: jobFile }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.HISTORY_MAP_MIGRATION_LEASE
  const child = spawn(executable, [...args, '--history-map-archive-worker'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let diagnostics = ''
  child.stdout.on('data', bytes => { diagnostics += bytes.toString() })
  child.stderr.on('data', bytes => { diagnostics += bytes.toString() })
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', resolve)
    const timer = setTimeout(() => { child.kill(); reject(new Error('完整备份辅助进程超时')) }, 45000)
    timer.unref()
    child.on('exit', () => clearTimeout(timer))
  })
  const result = await backup.readJSON(path.join(task, 'result.json')).catch(error => { throw new Error(`辅助进程退出 ${code}，结果缺失：${diagnostics || error.message}`) })
  for (let attempt = 0; attempt < 30; attempt++) {
    try { await fs.access(resultMarker); break } catch { await backup.pause(100) }
  }
  assert.equal(await fs.readFile(resultMarker, 'utf8'), 'ok')
  return { code, result, task }
}

try {
  const archive = path.join(root, 'full.zip')
  const saved = await run('backup', archive)
  assert.equal(saved.code, 0, saved.result.message)
  assert.equal(saved.result.success, true)
  const holder = { isPackaged: packaged, getPath: () => executable, getAppPath: () => project }
  await lease.withMigrationLease(holder, profile, control, async () => {
    const busy = await run('backup', path.join(root, 'busy.zip'))
    assert.equal(busy.result.success, false)
    assert.match(busy.result.message, /正在使用/)
  })
  await fs.writeFile(path.join(profile, 'IndexedDB', 'original.log'), 'changed-after-backup')
  const restoreTask = await backup.makeTask(profile)
  await backup.inspectArchive(archive, restoreTask, version)
  const restored = await run('restore', archive, restoreTask)
  assert.equal(restored.code, 0, restored.result.message)
  assert.equal(await fs.readFile(path.join(profile, 'IndexedDB', 'original.log'), 'utf8'), 'profile-original')
  assert.equal((await backup.prepareRestoreStartup(profile)).pending, true)
  const rolledBack = await run('rollback', path.join(root, 'unused.zip'))
  assert.equal(rolledBack.code, 1)
  assert.equal(await fs.readFile(path.join(profile, 'IndexedDB', 'original.log'), 'utf8'), 'changed-after-backup')
  console.log('PASS: actual Electron archive helper creates ZIP, refuses occupied profiles, restores whole directories, restarts and rolls back failed startup')
} finally {
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()))
  assert.match(path.basename(root), /^historical-archive-smoke-/)
  await fs.rm(root, { recursive: true, force: true })
}

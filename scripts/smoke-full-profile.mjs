import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { _electron } from 'playwright'
import backup from '../desktop/full-backup.cjs'
import { desktopExportPaths } from './export-layout.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const version = JSON.parse(await fs.readFile(path.join(project, 'package.json'), 'utf8')).version
const executable = path.resolve(process.argv[2] || desktopExportPaths(project, version).executablePath)
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-full-profile-'))
const profile = path.join(root, 'profile'), archive = path.join(root, 'complete.zip')
const errors = []
let application
const env = { ...process.env, HISTORY_MAP_USER_DATA: profile }
delete env.ELECTRON_RUN_AS_NODE
async function launch() {
  application = await _electron.launch({ executablePath: executable, env, timeout: 40000 })
  await application.evaluate(({ dialog }) => {
    globalThis.__archiveMessages = []
    dialog.showMessageBox = async (...args) => { globalThis.__archiveMessages.push(args.at(-1)); return { response: 0 } }
    dialog.showSaveDialog = async () => ({ canceled: true })
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
  })
  const page = await application.firstWindow({ timeout: 40000 })
  page.on('pageerror', error => errors.push(error.message))
  await page.locator('.app-shell').waitFor({ timeout: 40000 })
  return page
}
async function close() { if (application) await application.close(); application = undefined }
async function run(kind, task) {
  task ||= await backup.makeTask(profile)
  const jobFile = path.join(task, 'job.json')
  await backup.writeJSON(jobFile, { format: 1, profile, kind, archive, task, parentPid: 2147483646,
    executable: process.execPath, arguments: ['-e', ''], version })
  const workerEnv = { ...env, HISTORY_MAP_ARCHIVE_JOB: jobFile }
  const child = spawn(executable, ['--history-map-archive-worker'], { env: workerEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let diagnostics = ''
  child.stdout.on('data', bytes => { diagnostics += bytes.toString() })
  child.stderr.on('data', bytes => { diagnostics += bytes.toString() })
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject); child.on('exit', resolve)
    const timer = setTimeout(() => { child.kill(); reject(new Error('辅助进程超时')) }, 45000)
    timer.unref(); child.on('exit', () => clearTimeout(timer))
  })
  const result = await backup.readJSON(path.join(task, 'result.json')).catch(() => { throw new Error(diagnostics || '辅助进程结果缺失') })
  assert.equal(code, 0, result.message)
  return task
}
async function records(page, mutate = false) {
  return page.evaluate(async mutate => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('historical-map-db')
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
    })
    try {
      if (mutate) await new Promise((resolve, reject) => {
        const tx = database.transaction(['events', 'settings'], 'readwrite')
        tx.objectStore('events').delete('zip-event')
        tx.objectStore('settings').put({ key: 'application', value: { startupDate: { year: 2000, month: 1, day: 1 }, periodYears: 99 } })
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error)
      })
      const result = {}
      for (const [table, key] of [['events', 'zip-event'], ['annotations', 'zip-mark'], ['notebooks', 'zip-child'], ['settings', 'application']]) {
        result[table] = await new Promise((resolve, reject) => {
          const request = database.transaction(table).objectStore(table).get(key)
          request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
        })
      }
      return result
    } finally { database.close() }
  }, mutate)
}

try {
  let page = await launch()
  assert.deepEqual(await page.evaluate(() => window.historyDesktop.fullBackup()), { cancelled: true })
  assert.deepEqual(await page.evaluate(() => window.historyDesktop.fullRestore()), { cancelled: true })
  const info = await page.evaluate(() => window.historyDesktop.storageInfo())
  assert.equal(path.resolve(info.dataDirectory), profile)
  assert.equal(info.version, version)
  const invalid = path.join(root, 'invalid.zip')
  await fs.writeFile(invalid, 'invalid archive')
  await application.evaluate(({ dialog }, invalid) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [invalid] }) }, invalid)
  const invalidResult = await page.evaluate(async () => { try { await window.historyDesktop.fullRestore(); return 'accepted' } catch (error) { return error.message } })
  assert.match(invalidResult, /ZIP/)
  await page.evaluate(async () => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('historical-map-db')
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
    })
    await new Promise((resolve, reject) => {
      const tx = database.transaction(['notebooks', 'events', 'annotations', 'settings'], 'readwrite')
      tx.objectStore('notebooks').put({ id: 'zip-parent', name: 'ZIP 父本', sortOrder: 1 })
      tx.objectStore('notebooks').put({ id: 'zip-child', name: 'ZIP 子本', parentId: 'zip-parent', sortOrder: 0 })
      const date = { year: 1911, month: 10, day: 10, precision: 'day' }
      const common = { notebookId: 'zip-child', startDate: date, endDate: date, createdAt: 1, updatedAt: 1 }
      tx.objectStore('events').put({ ...common, id: 'zip-event', title: 'ZIP 完整资料', locations: [], tags: ['完整备份'], description: '正文与来源一起保留', sources: [{ title: '测试史料', page: '42' }] })
      tx.objectStore('annotations').put({ ...common, id: 'zip-mark', title: 'ZIP 独立标记', notes: '标记备注', drawing: { kind: 'pin', color: '#112233', points: [{ latitude: 30, longitude: 110 }] } })
      tx.objectStore('settings').put({ key: 'application', value: { startupDate: { year: 1911, month: 10, day: 10 }, timeMode: 'period', periodYears: 33, startupNotebook: 'all', sidebar: 'expanded' } })
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error)
    })
    database.close()
    localStorage.setItem('activeNotebook', 'zip-parent')
  })
  const before = await records(page)
  await close()
  await run('backup')
  page = await launch()
  await records(page, true)
  await close()
  const task = await backup.makeTask(profile)
  await backup.inspectArchive(archive, task, version)
  await run('restore', task)
  page = await launch()
  assert.deepEqual(await records(page), before)
  let health
  for (let attempt = 0; attempt < 100; attempt++) {
    health = await page.evaluate(() => window.historyDesktop.storageInfo())
    if (!health.pendingRestore) break
    await backup.pause(100)
  }
  assert.equal(health.pendingRestore, false, '恢复健康检查未确认：' + JSON.stringify({ health, errors, messages: await application.evaluate(() => globalThis.__archiveMessages) }))
  assert.equal(await page.evaluate(() => localStorage.getItem('activeNotebook')), 'zip-parent')
  assert.match(await page.locator('.current-time').textContent(), /1911/)
  assert.equal(errors.length, 0, errors.join('\n'))
  console.log('PASS: packaged native IPC cancellation/corrupt-archive rejection; actual IndexedDB notebooks, hierarchy, event, annotation, settings and Local Storage survive ZIP restore and healthy restart')
} finally {
  await close()
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()))
  assert.match(path.basename(root), /^historical-full-profile-/)
  await fs.rm(root, { recursive: true, force: true })
}

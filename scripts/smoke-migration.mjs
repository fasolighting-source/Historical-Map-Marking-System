import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'
import { desktopExportPaths } from './export-layout.mjs'
import storage from '../desktop/storage.cjs'
import lease from '../desktop/migration-lease.cjs'

const projectRoot = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(await fs.readFile(path.join(projectRoot, 'package.json'), 'utf8'))
const executablePath = path.resolve(process.argv[2] || desktopExportPaths(projectRoot, manifest.version).executablePath)
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-map-migration-smoke-'))
const source = path.join(directory, 'old-profile'), target = path.join(directory, 'new-profile')
await fs.mkdir(source)
await fs.mkdir(target)
const host = { isPackaged: true, getPath: () => executablePath }
const notebook = { id: 'migration-book', name: '迁移验收记事本' }
const eventTitle = '迁移验收事件', annotationId = 'migration-annotation'
const pageErrors = []
let application

async function close() {
  if (application) await application.close()
  application = null
}

async function launch(profile) {
  const environment = { ...process.env, HISTORY_MAP_USER_DATA: profile }
  delete environment.ELECTRON_RUN_AS_NODE
  delete environment.HISTORY_MAP_MIGRATION_LEASE
  application = await _electron.launch({ executablePath, env: environment, timeout: 40000 })
  const page = await application.firstWindow({ timeout: 40000 })
  page.setDefaultTimeout(20000)
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.locator('.app-shell').waitFor()
  await page.locator('[data-notebook-id="default"]').waitFor()
  const actual = await application.evaluate(({ app }) => ({ version: app.getVersion(),
    userData: app.getPath('userData'), sessionData: app.getPath('sessionData') }))
  assert.equal(actual.version, manifest.version)
  assert.equal(path.resolve(actual.userData), profile)
  assert.equal(path.resolve(actual.sessionData), profile)
  return page
}

async function readRecords(page) {
  return page.evaluate(async () => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('historical-map-db')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const result = {}
      for (const table of ['notebooks', 'events', 'annotations', 'backups']) {
        result[table] = await new Promise((resolve, reject) => {
          const request = database.transaction(table).objectStore(table).getAll()
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
      }
      return result
    } finally { database.close() }
  })
}

async function assertMigratedProfile(page) {
  assert.equal(await page.locator('[data-notebook-id="migration-book"]').getAttribute('aria-selected'), 'true')
  await page.getByRole('link', { name: '资料管理器', exact: true }).click()
  await page.getByText(eventTitle, { exact: true }).waitFor()
  const records = await readRecords(page)
  assert(records.notebooks.some(book => book.id === notebook.id && book.name === notebook.name))
  assert(records.events.some(event => event.title === eventTitle && event.notebookId === notebook.id))
  assert(records.annotations.some(mark => mark.id === annotationId && mark.notebookId === notebook.id))
  assert(records.backups.some(snapshot => snapshot.kind === 'recovery'
    && snapshot.events.some(event => event.title === eventTitle)
    && snapshot.annotations?.some(mark => mark.id === annotationId)))
  const backup = JSON.parse(await fs.readFile(path.join(target, 'backups', 'migration-check.json'), 'utf8'))
  assert.equal(backup.app, 'historical-map')
  assert(backup.events.some(event => event.title === eventTitle))
  assert(backup.annotations.some(mark => mark.id === annotationId))
}

try {
  let page = await launch(source)
  await page.evaluate(async ({ notebook, eventTitle, annotationId }) => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('historical-map-db')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const initial = await new Promise((resolve, reject) => {
        const request = database.transaction('events').objectStore('events').getAll()
        request.onsuccess = () => resolve(request.result[0])
        request.onerror = () => reject(request.error)
      })
      if (!initial) throw new Error('Fresh profile has no seed event')
      const event = { ...initial, title: eventTitle, notebookId: notebook.id, updatedAt: Date.now() }
      const annotation = { id: annotationId, notebookId: notebook.id, title: '迁移验收独立标记',
        startDate: event.startDate, endDate: event.endDate, notes: 'Migration smoke test',
        drawing: { kind: 'pin', color: '#dc2626', points: [{ latitude: 48.8566, longitude: 2.3522 }] },
        createdAt: Date.now(), updatedAt: Date.now() }
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(['notebooks', 'events', 'annotations', 'backups'], 'readwrite')
        transaction.oncomplete = resolve
        transaction.onabort = () => reject(transaction.error || new Error('Seed transaction aborted'))
        transaction.objectStore('notebooks').put(notebook)
        transaction.objectStore('events').put(event)
        transaction.objectStore('annotations').put(annotation)
        transaction.objectStore('backups').add({ kind: 'recovery', createdAt: Date.now(),
          notebooks: [notebook], events: [event], annotations: [annotation] })
      })
      localStorage.setItem('activeNotebook', notebook.id)
    } finally { database.close() }
  }, { notebook, eventTitle, annotationId })
  await page.reload()
  await page.locator('[data-notebook-id="migration-book"][aria-selected="true"]').waitFor()
  assert.equal(await page.locator('[data-notebook-id="migration-book"]').getAttribute('aria-selected'), 'true')
  let called = false
  await assert.rejects(lease.withMigrationLease(host, source, target, async () => { called = true }), /关闭旧版程序后/)
  assert.equal(called, false)
  assert.deepEqual(await fs.readdir(target), [])
  const seeded = await readRecords(page)
  await close()
  await fs.mkdir(path.join(source, 'backups'), { recursive: true })
  await fs.writeFile(path.join(source, 'backups', 'migration-check.json'), JSON.stringify({
    app: 'historical-map', version: 3, scope: 'all', notebooks: seeded.notebooks,
    events: seeded.events, annotations: seeded.annotations,
  }))
  console.log('PASS: actual packaged helper refuses migration while the source application holds its profile')

  const names = await fs.readdir(source)
  const entries = storage.PROFILE_ENTRIES.filter(name => names.includes(name))
  const before = await storage.profileManifest(source, entries)
  const result = await lease.withMigrationLease(host, source, target, async ({ assertHeld }) =>
    storage.migrateLegacyData(source, target, { assertHeld }))
  assert.equal(result.migrated, true)
  assert.deepEqual(await storage.profileManifest(source, entries), before)
  assert.deepEqual(await storage.profileManifest(target, entries), before)
  console.log('PASS: released-profile migration uses the real packaged helper; copied files match SHA-256 and source core files stay unchanged')

  page = await launch(target)
  await assertMigratedProfile(page)
  await close()
  page = await launch(target)
  await assertMigratedProfile(page)
  await close()
  assert.deepEqual(await storage.profileManifest(source, entries), before)
  assert.deepEqual(pageErrors, [])
  console.log('PASS: migrated notebook selection, event, annotation, recovery snapshot and JSON backup survive target restart')
  console.log(`Migration smoke test passed. Disposable QA profiles: ${directory}`)
} catch (error) {
  console.error(`Migration smoke test failed. Disposable QA profiles: ${directory}`)
  console.error(error)
  process.exitCode = 1
} finally {
  if (application) await application.close().catch(() => {})
}

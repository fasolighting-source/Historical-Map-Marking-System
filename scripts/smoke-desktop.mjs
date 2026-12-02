import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'
import { desktopExportPaths } from './export-layout.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
const executablePath = path.resolve(process.argv[2] || desktopExportPaths(root, manifest.version).executablePath)
const testDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-map-smoke-'))
const profile = path.join(testDirectory, 'profile')
const exportPath = path.join(testDirectory, 'export.json')
const eventTitle = '桌面验收：离线保存事件'
const annotationTitle = '桌面验收：独立标记'
const localEventTitle = '桌面验收：应用文件夹保存'
const duplicateEventTitle = '桌面验收：复制副本独有'
const errors = []
const networkRequests = new Set()
const env = { ...process.env, HISTORY_MAP_USER_DATA: profile }
delete env.ELECTRON_RUN_AS_NODE
let application

async function waitForFile(filename) {
  for (let i = 0; i < 100; i++) {
    try { return await fs.readFile(filename, 'utf8') } catch (error) { if (error.code !== 'ENOENT') throw error }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`File not written: ${filename}`)
}

async function launch(launchPath = executablePath, launchEnvironment = env) {
  application = await _electron.launch({ executablePath: launchPath, env: launchEnvironment, timeout: 40000 })
  const page = await application.firstWindow({ timeout: 40000 })
  page.setDefaultTimeout(20000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    if (/^https?:/.test(request.url())) networkRequests.add(request.url())
  })
  await page.locator('.app-shell').waitFor()
  await application.context().setOffline(true)
  await page.reload()
  await page.locator('.app-shell').waitFor()
  return page
}

async function closeApplication() {
  if (application) await application.close()
  application = null
}

async function assertDataPaths(expectedDirectory) {
  const paths = await application.evaluate(({ app }) => ({
    userData: app.getPath('userData'), sessionData: app.getPath('sessionData'),
  }))
  assert.equal(path.resolve(paths.userData), path.resolve(expectedDirectory))
  assert.equal(path.resolve(paths.sessionData), path.resolve(expectedDirectory))
}

async function addEvent(page, title) {
  await page.getByRole('button', { name: '+ 添加事件', exact: true }).click()
  await page.getByPlaceholder('例如：法国大革命', { exact: true }).fill(title)
  await page.getByPlaceholder('例如：法国巴黎', { exact: true }).fill('法国巴黎')
  await page.getByPlaceholder('48.8566', { exact: true }).fill('48.8566')
  await page.getByPlaceholder('2.3522', { exact: true }).fill('2.3522')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByRole('dialog', { name: '新建历史事件' }).waitFor({ state: 'detached' })
}

async function assertSavedRecords(page, titles) {
  await page.getByRole('link', { name: '资料管理器', exact: true }).click()
  for (const title of titles) await page.getByText(title, { exact: true }).waitFor()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '数据与备份', exact: true }).click()
  const annotationCount = await page.locator('.data-stats div')
    .filter({ has: page.locator('dt', { hasText: '独立标记' }) }).locator('dd').textContent()
  assert.equal(annotationCount, '1')
  await page.getByRole('button', { name: '关闭设置', exact: true }).click()
}

function assertQAPath(directory) {
  const relative = path.relative(testDirectory, path.resolve(directory))
  assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative),
    `QA destination must stay inside ${testDirectory}: ${directory}`)
}

async function copyProgram(source, destination) {
  assertQAPath(destination)
  await fs.mkdir(destination)
  async function copyDirectory(from, to, isRoot = false) {
    for (const name of await fs.readdir(from)) {
      // A supplied EXE may belong to an already-used application. Its personal
      // data is never read or copied; only the disposable QA profile is seeded.
      if (isRoot && name.toLowerCase() === 'data') continue
      const original = path.join(from, name), copied = path.join(to, name)
      const information = await fs.lstat(original)
      if (information.isSymbolicLink()) throw new Error(`QA program resources must not be links: ${original}`)
      if (information.isDirectory()) {
        await fs.mkdir(copied)
        await copyDirectory(original, copied)
      } else if (information.isFile()) {
        // Program files are immutable during the test. Copies on the same
        // volume share them; the initial cross-volume copy falls back safely.
        try { await fs.link(original, copied) } catch (error) {
          if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EACCES', 'EMLINK'].includes(error.code)) throw error
          await fs.copyFile(original, copied)
        }
      } else throw new Error(`Unsupported QA program resource: ${original}`)
    }
  }
  await copyDirectory(source, destination, true)
}

async function copyQAProfile(source, destination) {
  assertQAPath(source)
  assertQAPath(destination)
  await fs.cp(source, destination, { recursive: true, errorOnExist: true, force: false })
  // Seed the marker before starting without an override. The test also points
  // LOCALAPPDATA at a disposable directory, so no real legacy profile is used.
  await fs.writeFile(path.join(destination, '.storage.json'), JSON.stringify({
    version: 1, mode: 'desktop-smoke', initializedAt: new Date().toISOString(),
  }))
}

async function verifyApplicationLocalData() {
  const executableName = path.basename(executablePath)
  const firstDirectory = path.join(testDirectory, '应用原目录')
  const windowsUserDirectory = path.join(testDirectory, 'disposable-windows-user')
  await fs.mkdir(windowsUserDirectory)
  const localEnvironment = { ...process.env, LOCALAPPDATA: windowsUserDirectory }
  delete localEnvironment.ELECTRON_RUN_AS_NODE
  delete localEnvironment.HISTORY_MAP_USER_DATA
  delete localEnvironment.HISTORY_MAP_MIGRATION_LEASE

  // All applications have been closed before any profile is copied or moved.
  await copyProgram(path.dirname(executablePath), firstDirectory)
  await copyQAProfile(profile, path.join(firstDirectory, 'data'))
  let page = await launch(path.join(firstDirectory, executableName), localEnvironment)
  assert.equal(await application.evaluate(() => process.env.HISTORY_MAP_USER_DATA), undefined)
  await assertDataPaths(path.join(firstDirectory, 'data'))
  await assertSavedRecords(page, [eventTitle])
  await addEvent(page, localEventTitle)
  await closeApplication()

  page = await launch(path.join(firstDirectory, executableName), localEnvironment)
  await assertDataPaths(path.join(firstDirectory, 'data'))
  await assertSavedRecords(page, [eventTitle, localEventTitle])
  await closeApplication()
  console.log('PASS: default EXE-sibling data directory saves and survives restart without an environment override')

  const movedParent = path.join(testDirectory, '移动后的父文件夹')
  const movedDirectory = path.join(movedParent, '已重命名的应用')
  await fs.mkdir(movedParent)
  assertQAPath(firstDirectory)
  assertQAPath(movedDirectory)
  await fs.rename(firstDirectory, movedDirectory)
  page = await launch(path.join(movedDirectory, executableName), localEnvironment)
  await assertDataPaths(path.join(movedDirectory, 'data'))
  await assertSavedRecords(page, [eventTitle, localEventTitle])
  await closeApplication()
  console.log('PASS: moving and renaming the complete application folder carries saved records and annotations')

  const duplicateDirectory = path.join(testDirectory, '独立应用副本')
  await copyProgram(movedDirectory, duplicateDirectory)
  await copyQAProfile(path.join(movedDirectory, 'data'), path.join(duplicateDirectory, 'data'))
  page = await launch(path.join(duplicateDirectory, executableName), localEnvironment)
  await assertDataPaths(path.join(duplicateDirectory, 'data'))
  await assertSavedRecords(page, [eventTitle, localEventTitle])
  await addEvent(page, duplicateEventTitle)
  await closeApplication()

  page = await launch(path.join(duplicateDirectory, executableName), localEnvironment)
  await assertDataPaths(path.join(duplicateDirectory, 'data'))
  await assertSavedRecords(page, [eventTitle, localEventTitle, duplicateEventTitle])
  await closeApplication()
  page = await launch(path.join(movedDirectory, executableName), localEnvironment)
  await assertDataPaths(path.join(movedDirectory, 'data'))
  await assertSavedRecords(page, [eventTitle, localEventTitle])
  assert.equal(await page.getByText(duplicateEventTitle, { exact: true }).count(), 0)
  await closeApplication()
  await assert.rejects(fs.access(path.join(windowsUserDirectory, 'HistoricalMap')), { code: 'ENOENT' })
  console.log('PASS: copied application carries the QA database; edits persist independently from the original copy')
}

try {
  let page = await launch()
  assert.equal(await application.evaluate(({ app }) => app.isPackaged), true)
  assert.equal(await application.evaluate(({ app }) => app.getVersion()), manifest.version)
  await assertDataPaths(profile)
  assert.equal(new URL(page.url()).protocol, 'history:')
  console.log('PASS: packaged EXE opens an independent window with an isolated data directory')

  const map = await page.evaluate(async () => {
    const result = await fetch('history://app/world_z8.pmtiles', { headers: { Range: 'bytes=0-15' } })
    return { status: result.status, range: result.headers.get('Content-Range'),
      bytes: Array.from(new Uint8Array(await result.arrayBuffer())) }
  })
  assert.equal(map.status, 206)
  assert.match(map.range, /^bytes 0-15\/555796566$/)
  assert.equal(Buffer.from(map.bytes.slice(0, 7)).toString(), 'PMTiles')
  await page.waitForFunction(() => [...document.querySelectorAll('canvas.leaflet-tile-loaded')].some((canvas) => {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    const colors = new Set()
    for (let i = 0; i < pixels.length; i += 400) {
      if (pixels[i + 3]) colors.add(`${pixels[i]},${pixels[i + 1]},${pixels[i + 2]}`)
      if (colors.size > 8) return true
    }
    return false
  }), undefined, { timeout: 30000 })
  console.log('PASS: offline PMTiles range reads and nonempty rendered map tiles')

  await addEvent(page, eventTitle)

  await page.getByRole('button', { name: '独立标记', exact: true }).click()
  await page.getByRole('button', { name: '图钉', exact: true }).click()
  await page.locator('.history-map').click({ position: { x: 440, y: 280 } })
  await page.getByPlaceholder('例如：古道遗址', { exact: true }).fill(annotationTitle)
  await page.getByRole('button', { name: '保存标记', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.getByRole('link', { name: '资料管理器', exact: true }).click()
  await page.getByText(eventTitle, { exact: true }).waitFor()
  console.log('PASS: event and independent annotation created through the actual UI while offline')

  // Redirect only the test download, avoiding a blocking native Save dialog.
  await application.evaluate(({ session }, destination) => {
    session.defaultSession.once('will-download', (_event, item) => item.setSavePath(destination))
  }, exportPath)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '数据与备份', exact: true }).click()
  await page.getByRole('button', { name: '导出 JSON 资料', exact: true }).click()
  await page.getByRole('button', { name: '关闭设置', exact: true }).click()
  const exported = JSON.parse(await waitForFile(exportPath))
  assert.equal(exported.app, 'historical-map')
  assert(exported.events.some((row) => row.title === eventTitle))
  assert(exported.annotations.some((row) => row.title === annotationTitle))
  const snapshotFiles = (await fs.readdir(path.join(profile, 'backups'))).filter((name) => name.endsWith('.json'))
  assert(snapshotFiles.length >= 1)
  const snapshot = JSON.parse(await fs.readFile(path.join(profile, 'backups', snapshotFiles[0]), 'utf8'))
  assert.equal(snapshot.app, 'historical-map')
  console.log('PASS: JSON export contains both record types; independent daily file backup exists')

  await closeApplication()
  page = await launch()
  await assertDataPaths(profile)
  await assertSavedRecords(page, [eventTitle])
  await page.getByRole('link', { name: '地图主页', exact: true }).click()
  await page.screenshot({ path: path.join(testDirectory, 'desktop.png') })
  console.log('PASS: EXE restart preserves event and annotation')
  await closeApplication()
  await verifyApplicationLocalData()
  assert.deepEqual(errors, [])
  assert.deepEqual([...networkRequests], [])
  console.log('PASS: all application copies stay offline without page errors')
  console.log(`Desktop smoke test passed. Isolated QA files: ${testDirectory}`)
} catch (error) {
  console.error(`Desktop smoke test failed. QA files: ${testDirectory}`)
  console.error(error)
  if (application) {
    try { console.error(await application.firstWindow().then((page) => page.locator('body').innerText())) } catch {}
  }
  process.exitCode = 1
} finally {
  if (application) await application.close().catch(() => {})
}

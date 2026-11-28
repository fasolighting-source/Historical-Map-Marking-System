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

async function launch() {
  application = await _electron.launch({ executablePath, env, timeout: 40000 })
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

try {
  let page = await launch()
  assert.equal(await application.evaluate(({ app }) => app.isPackaged), true)
  assert.equal(await application.evaluate(({ app }) => app.getVersion()), manifest.version)
  assert.equal(await application.evaluate(({ app }) => app.getPath('userData')), profile)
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

  await page.getByRole('button', { name: '+ 添加事件', exact: true }).click()
  await page.getByPlaceholder('例如：法国大革命', { exact: true }).fill(eventTitle)
  await page.getByPlaceholder('例如：法国巴黎', { exact: true }).fill('法国巴黎')
  await page.getByPlaceholder('48.8566', { exact: true }).fill('48.8566')
  await page.getByPlaceholder('2.3522', { exact: true }).fill('2.3522')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByRole('dialog', { name: '新建历史事件' }).waitFor({ state: 'detached' })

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
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const exported = JSON.parse(await waitForFile(exportPath))
  assert.equal(exported.app, 'historical-map')
  assert(exported.events.some((row) => row.title === eventTitle))
  assert(exported.annotations.some((row) => row.title === annotationTitle))
  const snapshotFiles = (await fs.readdir(path.join(profile, 'backups'))).filter((name) => name.endsWith('.json'))
  assert(snapshotFiles.length >= 1)
  const snapshot = JSON.parse(await fs.readFile(path.join(profile, 'backups', snapshotFiles[0]), 'utf8'))
  assert.equal(snapshot.app, 'historical-map')
  console.log('PASS: JSON export contains both record types; independent daily file backup exists')

  await application.close()
  application = null
  page = await launch()
  await page.getByRole('link', { name: '资料管理器', exact: true }).click()
  await page.getByText(eventTitle, { exact: true }).waitFor()
  await page.getByRole('button', { name: '数据管理', exact: true }).click()
  const annotationCount = await page.locator('.data-stats div').filter({ has: page.locator('dt', { hasText: '独立标记' }) }).locator('dd').textContent()
  assert.equal(annotationCount, '1')
  await page.getByRole('button', { name: '关闭数据管理', exact: true }).click()
  await page.getByRole('link', { name: '地图主页', exact: true }).click()
  await page.screenshot({ path: path.join(testDirectory, 'desktop.png') })
  assert.deepEqual(errors, [])
  assert.deepEqual([...networkRequests], [])
  console.log('PASS: EXE restart preserves event and annotation; no remote resource requests or page errors')
  await application.close()
  application = null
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

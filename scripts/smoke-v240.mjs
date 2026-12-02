import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import { chromium } from 'playwright'

const output = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-map-v240-'))
const server = await createServer({ server: { host: '127.0.0.1', port: 0 } })
let browser
const errors = []
try {
  await server.listen()
  browser = await chromium.launch({ channel: process.env.HISTORY_TEST_BROWSER || 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } })
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('dialog', dialog => dialog.accept())
  await page.goto(server.resolvedUrls.local[0])
  await page.locator('.app-shell').waitFor()
  const ids = await page.evaluate(async () => {
    const { db } = await import('/src/data/database.ts')
    const { createNotebook } = await import('/src/services/notebookService.ts')
    await db.events.clear(); await db.annotations.clear()
    const b = await createNotebook('汇总 B'), a = await createNotebook('子本 A', b), c = await createNotebook('子本 C', b)
    const d = await createNotebook('外部 D'), g = await createNotebook('下级 G', a)
    const date = { year: 1789, month: 1, day: 1, precision: 'day' }
    const rows = [b, a, c, d, g].map((notebookId, index) => ({
      id: `qa-${index}`, notebookId, title: `资料 ${index}`, startDate: date, endDate: date,
      locations: [{ name: '巴黎', latitude: 48.8, longitude: 2.3 }],
      tags: index < 2 ? ['旧称', ...(index ? ['目标'] : [])] : [], createdAt: 1, updatedAt: 1,
    }))
    await db.events.bulkAdd(rows)
    await db.annotations.add({ id: 'qa-mark', notebookId: c, title: '子本标记', startDate: date, endDate: date,
      drawing: { kind: 'pin', color: '#aa1122', points: [{ latitude: 0, longitude: 0 }] }, notes: '', createdAt: 1, updatedAt: 1 })
    return { b, a, c, d, g }
  })
  await page.getByRole('treeitem', { name: '汇总 B', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.event-count')?.textContent === '4 个事件')
  await page.getByRole('link', { name: '资料管理器', exact: true }).click()
  assert.equal(await page.locator('.event-row').count(), 4)
  assert(await page.locator('.book-name').filter({ hasText: '子本 A' }).count())
  await page.getByRole('link', { name: '地图主页', exact: true }).click()
  await page.getByRole('button', { name: '时间段', exact: true }).click()
  await page.getByRole('spinbutton', { name: '前后各多少年', exact: true }).fill('50')
  await page.getByRole('button', { name: '应用时间段', exact: true }).click()
  await page.evaluate(() => { window.__qaMapElement = document.querySelector('.leaflet-container') })
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByLabel('启动默认日期', { exact: true }).fill('1911-10-10')
  await page.getByLabel('启动显示方式', { exact: true }).selectOption('period')
  await page.getByRole('spinbutton', { name: /默认前后各多少年/ }).fill('20')
  await page.getByLabel('启动记事本', { exact: true }).selectOption('book:' + ids.b)
  await page.getByRole('button', { name: '保存基础设置', exact: true }).click()
  await page.getByText('已保存。默认值将在下次启动时采用，当前浏览范围保持不变。', { exact: true }).waitFor()
  await page.getByRole('button', { name: '关闭设置', exact: true }).click()
  assert.equal(await page.getByRole('spinbutton', { name: '前后各多少年', exact: true }).inputValue(), '50')
  assert(await page.evaluate(() => window.__qaMapElement === document.querySelector('.leaflet-container')))
  console.log('PASS: parent aggregation, source paths, settings preserve mounted map and temporary period')
  await page.reload()
  await page.locator('.app-shell').waitFor()
  assert((await page.locator('.current-time').textContent()).includes('1911'))
  assert.equal(await page.getByRole('spinbutton', { name: '前后各多少年', exact: true }).inputValue(), '20')
  assert.equal(await page.locator(`[data-notebook-id="${ids.b}"]`).getAttribute('aria-selected'), 'true')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '标签管理', exact: true }).click()
  await page.locator('.tag-list button').filter({ hasText: '旧称' }).click()
  await page.getByLabel('新名称／合并到标签', { exact: true }).fill('目标')
  await page.getByRole('button', { name: '改名／合并', exact: true }).click()
  await page.getByText(/已更新 2 条事件/).waitFor()
  const merge = await page.evaluate(async () => {
    const { db } = await import('/src/data/database.ts')
    return { rows: await db.events.where('id').anyOf(['qa-0', 'qa-1']).toArray(), snapshots: await db.backups.where('kind').equals('recovery').count() }
  })
  assert(merge.rows.every(row => JSON.stringify(row.tags) === '["目标"]'))
  assert(merge.snapshots > 0)
  await page.getByRole('button', { name: '移除标签', exact: true }).click()
  await page.getByText(/标签已移除/).waitFor()
  assert.equal(await page.evaluate(async () => {
    const { db } = await import('/src/data/database.ts'); return (await db.events.toArray()).filter(row => row.tags.length).length
  }), 0)
  await page.getByRole('button', { name: '基础设置', exact: true }).click()
  await page.getByLabel('启动默认日期', { exact: true }).fill('-44-03-15')
  await page.getByRole('button', { name: '保存基础设置', exact: true }).click()
  await page.getByText('已保存。默认值将在下次启动时采用，当前浏览范围保持不变。', { exact: true }).waitFor()
  await page.screenshot({ path: path.join(output, 'settings.png') })
  await page.getByRole('button', { name: '关闭设置', exact: true }).click()
  await page.reload()
  await page.locator('.app-shell').waitFor()
  assert((await page.locator('.current-time').textContent()).includes('44'))
  await page.screenshot({ path: path.join(output, 'tree.png') })
  // Check the fixed footer and compact tree popup at the supported minimum desktop size.
  await page.setViewportSize({ width: 1024, height: 720 })
  const entry = await page.getByRole('button', { name: '设置', exact: true }).boundingBox()
  assert(entry && entry.y >= 0 && entry.y + entry.height <= 720)
  await page.getByRole('button', { name: '收起侧栏', exact: true }).click()
  await page.screenshot({ path: path.join(output, 'compact.png') })
  assert.deepEqual(errors, [])
  console.log('PASS: startup defaults and BCE dates, tag merge/removal with snapshot, sidebar footer; no page errors')
  console.log(`V2.4.0 UI smoke passed. Screenshots: ${output}`)
} finally {
  await browser?.close()
  await server.close()
}

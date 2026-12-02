import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import { chromium } from 'playwright'

const output = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-map-json-ui-'))
const server = await createServer({ server: { host: '127.0.0.1', port: 0 } })
let browser
const errors = []
try {
  await server.listen()
  browser = await chromium.launch({ channel: process.env.HISTORY_TEST_BROWSER || 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('dialog', dialog => dialog.accept())
  await page.goto(server.resolvedUrls.local[0])
  await page.locator('.app-shell').waitFor()
  const ids = await page.evaluate(async () => {
    const { db } = await import('/src/data/database.ts')
    const { createNotebook } = await import('/src/services/notebookService.ts')
    await db.events.clear(); await db.annotations.clear()
    const b = await createNotebook('导出父本'), a = await createNotebook('导出子本', b), empty = await createNotebook('空子本', b)
    const date = { year: 1789, month: 1, day: 1, precision: 'day' }
    const make = (id, notebookId) => ({ id, notebookId, title: id, startDate: date, endDate: date, tags: [], locations: [], createdAt: 1, updatedAt: 1 })
    await db.events.bulkAdd([make('original-parent', b), make('original-child', a)])
    await db.annotations.add({ id: 'parent-mark', notebookId: b, title: '保留的父本标记', startDate: date, endDate: date, notes: '', drawing: { kind: 'pin', color: '#112233', points: [{ latitude: 0, longitude: 0 }] }, createdAt: 1, updatedAt: 1 })
    return { b, a, empty }
  })
  await page.getByRole('treeitem', { name: '导出父本', exact: true }).click()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '数据与备份', exact: true }).click()
  async function download() {
    const waiting = page.waitForEvent('download')
    await page.getByRole('button', { name: '导出 JSON 资料', exact: true }).click()
    const file = await waiting
    return JSON.parse(await fs.readFile(await file.path(), 'utf8'))
  }
  const subtree = await download()
  assert.equal(subtree.version, 4); assert.equal(subtree.scope, 'subtree')
  assert.equal(subtree.rootId, ids.b)
  assert.equal(subtree.events.length, 2)
  assert.equal(subtree.notebooks.length, 3)
  assert(subtree.notebooks.some(book => book.id === ids.empty))
  assert(!subtree.notebooks.find(book => book.id === ids.b).parentId)
  await page.getByLabel('导出范围', { exact: true }).selectOption('single')
  const single = await download()
  assert.equal(single.scope, 'single'); assert.equal(single.events.length, 1); assert.equal(single.notebooks.length, 1)
  await page.getByLabel('导出记事本', { exact: true }).selectOption('')
  const all = await download()
  assert.equal(all.scope, 'all'); assert.equal(all.notebooks.length, 4)
  console.log('PASS: actual JSON downloads distinguish direct/subtree/all, preserve empty books and detach exported roots')

  const date = { year: 1800, precision: 'year' }
  const childEvent = { id: 'incoming-event', notebookId: 'incoming-child', title: '整支导入事件', startDate: date, endDate: date, tags: [], locations: [], createdAt: 1, updatedAt: 1 }
  const incoming = { app: 'historical-map', version: 4, scope: 'subtree', rootId: 'incoming-root', notebooks: [
    { id: 'incoming-root', name: '导入根本', sortOrder: 0 }, { id: 'incoming-child', name: '导入子本', parentId: 'incoming-root', sortOrder: 0 },
  ], events: [childEvent], annotations: [] }
  async function upload(name, data) {
    await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) })
    await page.getByText(name, { exact: true }).waitFor()
    await page.getByRole('button', { name: '合并导入', exact: true }).waitFor({ state: 'visible' })
  }
  await upload('subtree-import.json', incoming)
  await page.getByLabel('子树挂接位置', { exact: true }).selectOption('')
  await page.getByText('整支记事本，挂接到 · 顶层', { exact: false }).waitFor()
  await page.getByLabel('子树挂接位置', { exact: true }).selectOption(ids.b)
  await page.getByRole('button', { name: '合并导入', exact: true }).click()
  await page.getByText(/已新增 1 条/).waitFor()
  assert.deepEqual(await page.evaluate(async () => {
    const { db } = await import('/src/data/database.ts')
    return { parent: (await db.notebooks.get('incoming-root')).parentId, child: (await db.notebooks.get('incoming-child')).parentId, owner: (await db.events.get('incoming-event')).notebookId }
  }), { parent: ids.b, child: 'incoming-root', owner: 'incoming-child' })

  const oldSingle = { app: 'historical-map', version: 3, scope: 'single', notebooks: [{ id: 'old-file-book', name: '旧单本文件目录' }], events: [{ ...childEvent, id: 'old-single-event', notebookId: 'old-file-book' }], annotations: [] }
  await upload('old-single.json', oldSingle)
  await page.getByLabel('单本或旧版资料的目标记事本', { exact: true }).selectOption('default')
  await page.getByRole('button', { name: '合并导入', exact: true }).click()
  await page.getByText(/已新增 1 条/).waitFor()
  assert.deepEqual(await page.evaluate(async () => {
    const { db } = await import('/src/data/database.ts')
    return { owner: (await db.events.get('old-single-event')).notebookId, spuriousDirectory: !!await db.notebooks.get('old-file-book') }
  }), { owner: 'default', spuriousDirectory: false })

  const { notebookId, tags, ...legacyEvent } = { ...childEvent, id: 'legacy-restored', title: '旧版恢复事件' }
  await upload('legacy-v1.json', { app: 'historical-map', version: 1, events: [legacyEvent] })
  await page.getByLabel('单本或旧版资料的目标记事本', { exact: true }).selectOption(ids.b)
  await page.getByRole('button', { name: '恢复目标记事本', exact: true }).click()
  await page.getByText('已恢复 1 条事件。', { exact: true }).waitFor()
  const restored = await page.evaluate(async ids => {
    const { db } = await import('/src/data/database.ts')
    return { parentOriginal: !!await db.events.get('original-parent'), childOriginal: !!await db.events.get('original-child'), markRetained: !!await db.annotations.get('parent-mark'), legacyOwner: (await db.events.get('legacy-restored')).notebookId, descendants: (await db.notebooks.get('incoming-root')).parentId === ids.b, settings: await db.settings.count() }
  }, ids)
  assert.deepEqual(restored, { parentOriginal: false, childOriginal: true, markRetained: true, legacyOwner: ids.b, descendants: true, settings: 0 })
  console.log('PASS: subtree attachment and preserved owners; old single import maps target; v1 restore affects direct book only and retains marks/descendants')

  await page.setViewportSize({ width: 1024, height: 720 })
  await page.screenshot({ path: path.join(output, 'settings-data-min.png') })
  await page.getByRole('button', { name: '基础设置', exact: true }).click()
  await page.screenshot({ path: path.join(output, 'settings-general-min.png') })
  assert(await page.getByRole('button', { name: '关闭设置', exact: true }).isVisible())
  await page.getByRole('button', { name: '关闭设置', exact: true }).click()
  const entry = await page.getByRole('button', { name: '设置', exact: true }).boundingBox()
  assert(entry && entry.y + entry.height <= 720)
  await page.getByRole('button', { name: '收起侧栏', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().width < 65)
  await page.getByRole('button', { name: '选择记事本', exact: true }).click()
  const chooser = page.getByRole('dialog', { name: '选择记事本', exact: true })
  await chooser.waitFor()
  const popup = await chooser.boundingBox()
  assert(popup && popup.x >= 62 && popup.x + popup.width <= 1024)
  await page.screenshot({ path: path.join(output, 'compact-tree-popup.png') })
  await page.keyboard.press('Escape')
  await chooser.waitFor({ state: 'detached' })
  assert(await page.getByRole('button', { name: '选择记事本', exact: true }).evaluate(element => document.activeElement === element))
  await page.getByRole('button', { name: '选择记事本', exact: true }).click()
  await chooser.getByRole('treeitem', { name: '默认记事本', exact: true }).click()
  await chooser.waitFor({ state: 'detached' })
  assert.equal(await page.getByRole('button', { name: '选择记事本', exact: true }).getAttribute('title'), '当前：默认记事本')
  await page.screenshot({ path: path.join(output, 'compact-min.png') })
  assert.deepEqual(errors, [])
  console.log(`JSON GUI smoke passed. Screenshots: ${output}`)
} finally {
  await browser?.close()
  await server.close()
}

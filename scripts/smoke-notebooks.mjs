import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { chromium } from 'playwright'

// Chromium's disposable profile keeps the real desktop database untouched.
const server = await createServer({ server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: process.env.HISTORY_TEST_BROWSER || 'msedge' })
  const page = await browser.newPage()
  page.setDefaultTimeout(12000)
  const origin = server.resolvedUrls.local[0]
  await page.route('**/prepare-profile', r => r.fulfill({ contentType: 'text/html', body: '<title>Migration fixture</title>' }))
  await page.goto(origin + 'prepare-profile')
  await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('historical-map-db', 30)
    open.onupgradeneeded = () => {
      const events = open.result.createObjectStore('events', { keyPath: 'id' })
      for (const index of ['title','category','updatedAt','tags']) events.createIndex(index,index,{multiEntry:index === 'tags'})
      const annotations = open.result.createObjectStore('annotations',{keyPath:'id'})
      annotations.createIndex('updatedAt','updatedAt')
      const backups = open.result.createObjectStore('backups',{keyPath:'id',autoIncrement:true})
      for (const index of ['kind','createdAt']) backups.createIndex(index,index)
      const date = {year:1789,precision:'year'}
      const common = {startDate:date,endDate:date,createdAt:1,updatedAt:1}
      events.add({...common,id:'legacy-event',title:'旧库事件',locations:[]})
      annotations.add({...common,id:'legacy-mark',title:'旧库标记',notes:'',drawing:{kind:'pin',color:'#aa1122',points:[{latitude:0,longitude:0}]}})
    }
    open.onsuccess = () => {open.result.close(); resolve()}
    open.onerror = () => reject(open.error)
  }))
  await page.goto(origin)
  const scope = page.getByLabel('当前记事本',{exact:true})
  await page.getByRole('link',{name:'资料管理器'}).click()
  await page.getByText('旧库事件',{exact:true}).waitFor()
  await page.getByRole('button',{name:'管理记事本'}).click()
  await page.getByLabel('记事本名称',{exact:true}).fill('经济史')
  await page.getByRole('button',{name:'新建记事本'}).click()
  await page.getByText('暂无匹配的事件').waitFor()
  const newId = await scope.inputValue()
  assert(newId && newId !== 'default')
  await page.reload()
  await page.waitForFunction(id => document.querySelector('[aria-label="当前记事本"]')?.value === id,newId)
  await scope.selectOption('default')
  await page.locator('.event-row input').check()
  await page.getByLabel('移入记事本').selectOption(newId)
  await page.getByRole('button',{name:'移动所选事件'}).click()
  await page.getByText('暂无匹配的事件').waitFor()
  await scope.selectOption('')
  await page.getByText('旧库事件',{exact:true}).waitFor()
  await page.getByRole('link',{name:'地图主页'}).click()
  const markOptions = page.getByLabel('定位独立标记',{exact:true})
  await page.waitForFunction(() => document.querySelector('[aria-label="定位独立标记"]')?.options.length === 2)
  await scope.selectOption(newId)
  await markOptions.waitFor({state:'detached'})
  const search = page.getByRole('searchbox')
  await search.fill('旧库事件')
  await page.getByText('找到 1 条事件').waitFor()
  await scope.selectOption('default')
  await search.fill('旧库事件')
  await page.getByText('没有匹配的事件').waitFor()
  await search.fill('')
  // Restore a legacy file through the preview UI. The event in the other book must survive.
  const legacy = {app:'historical-map',version:1,events:[]}
  await page.locator('input[type=file]').setInputFiles({name:'legacy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(legacy))})
  await page.getByRole('button',{name:'恢复目标记事本'}).waitFor()
  page.once('dialog', d => d.accept())
  await page.getByRole('button',{name:'恢复目标记事本'}).click()
  await page.getByText('已恢复 0 条事件。').waitFor()
  await page.getByRole('button',{name:'关闭数据管理'}).click()
  await markOptions.waitFor()
  const report = await page.evaluate(async newId => {
    const {db} = await import('/src/data/database.ts')
    const {parseEventFile, exportAll, restoreImport, mergeImport} = await import('/src/data/importExport.ts')
    const all = parseEventFile(await exportAll())
    const single = parseEventFile(await exportAll(newId))
    const migrated = await db.backups.where('kind').equals('recovery').first()
    const originalMark = await db.annotations.get('legacy-mark')
    await db.events.delete('legacy-event')
    await restoreImport(single,newId)
    const restored = await db.events.get('legacy-event')
    // A collision in another book must roll back the scoped delete.
    let rejected = false
    try { await restoreImport(single,'default') } catch { rejected = true }
    const afterCollision = await db.annotations.get('legacy-mark')
    await mergeImport({...parseEventFile(JSON.stringify([{...restored,id:'ordinary',locations:[{name:'Paris',latitude:48,longitude:2}]}])),events:[{...restored,id:'ordinary',notebookId:'default'}]})
    await restoreImport(all)
    const roundTrip = parseEventFile(await exportAll())
    return {migrated: migrated.events[0].id, markSame:JSON.stringify(originalMark)===JSON.stringify(afterCollision),
      owner:restored.notebookId, rejected, markOwner:originalMark.notebookId, singleScope:single.scope,
      allCount:all.notebooks.length, emptyAfterRestore: !(await db.events.get('ordinary')),
      consistent:JSON.stringify(all)===JSON.stringify(roundTrip)}
  },newId)
  assert.deepEqual(report,{migrated:'legacy-event',markSame:true,owner:newId,rejected:true,markOwner:'default',singleScope:'single',allCount:2,emptyAfterRestore:true,consistent:true})
  console.log('PASS: legacy database migration and snapshot, notebook creation, switch and reload, bulk move, total view, scoped restore, collision rollback and full backup round trip')
} finally {
  await browser?.close()
  await server.close()
}

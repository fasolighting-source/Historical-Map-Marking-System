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
  const scope = id => page.locator(`[role="treeitem"][data-notebook-id="${id}"]`)
  await page.getByRole('link',{name:'资料管理器'}).click()
  await page.getByText('旧库事件',{exact:true}).waitFor()
  await page.getByRole('button',{name:'设置',exact:true}).click()
  await page.getByRole('button',{name:'记事本管理',exact:true}).click()
  await page.getByLabel('记事本名称',{exact:true}).fill('经济史')
  await page.getByRole('button',{name:'新建记事本'}).click()
  await page.getByRole('status').filter({hasText:'已保存。'}).waitFor()
  await page.getByRole('button',{name:'关闭设置'}).click()
  await page.getByText('暂无匹配的事件').waitFor()
  const newId = await page.evaluate(() => localStorage.getItem('activeNotebook'))
  assert(newId && newId !== 'default')
  await page.reload()
  await scope(newId).waitFor()
  assert.equal(await scope(newId).getAttribute('aria-selected'), 'true')
  await scope('default').click()
  await page.locator('.event-row input').check()
  await page.getByLabel('移入记事本').selectOption(newId)
  await page.getByRole('button',{name:'移动所选事件'}).click()
  await page.getByText('暂无匹配的事件').waitFor()
  await scope('').click()
  await page.getByText('旧库事件',{exact:true}).waitFor()
  await page.getByRole('link',{name:'地图主页'}).click()
  const markOptions = page.getByLabel('定位独立标记',{exact:true})
  await page.waitForFunction(() => document.querySelector('[aria-label="定位独立标记"]')?.options.length === 2)
  await scope(newId).click()
  await markOptions.waitFor({state:'detached'})
  const search = page.getByRole('searchbox')
  await search.fill('旧库事件')
  await page.getByText('找到 1 条事件').waitFor()
  await scope('default').click()
  await search.fill('旧库事件')
  await page.getByText('没有匹配的事件').waitFor()
  await search.fill('')
  // An old event-only restore is scoped to the target and preserves independent marks.
  await page.evaluate(async () => {
    const {parseEventFile,restoreImport} = await import('/src/data/importExport.ts')
    await restoreImport(parseEventFile(JSON.stringify({app:'historical-map',version:1,events:[]})), 'default')
  })
  const report = await page.evaluate(async newId => {
    const {db} = await import('/src/data/database.ts')
    const {parseEventFile, exportAll, restoreImport, mergeImport} = await import('/src/data/importExport.ts')
    const all = parseEventFile(await exportAll())
    const single = parseEventFile(await exportAll(newId, 'single'))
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
  const hierarchy = await page.evaluate(async () => {
    const { db } = await import('/src/data/database.ts')
    const svc = await import('/src/services/notebookService.ts')
    const data = await import('/src/data/importExport.ts')
    const b = await svc.createNotebook('父本 B'), a = await svc.createNotebook('子本 A',b), c = await svc.createNotebook('子本 C',b)
    const grandchild = await svc.createNotebook('孙本',a)
    const original = await db.events.get('legacy-event')
    await db.events.add({...original,id:'child-event',title:'下级资料',notebookId:grandchild})
    const direct = data.parseEventFile(await data.exportAll(b,'single'))
    const subtree = data.parseEventFile(await data.exportAll(b))
    let cycle = false
    try { await svc.changeNotebookParent(b,grandchild) } catch { cycle = true }
    const before = await db.notebooks.get(b)
    // The root is detached from its external parent while descendant ownership remains intact.
    await svc.changeNotebookParent(b,'default')
    const detached = data.parseEventFile(await data.exportAll(b))
    const childOwner = detached.events.find(row => row.id === 'child-event').notebookId
    await svc.deleteNotebook(a)
    const promoted = await db.notebooks.get(grandchild)
    const surviving = await db.events.get('child-event')
    const beforeCollision = await db.notebooks.count()
    let nameCollision = false
    try { await data.mergeImport({...subtree,notebooks:[{id:'conflicting-directory',name:'父本 B',sortOrder:0}],events:[],annotations:[]}) } catch { nameCollision = true }
    const unchanged = beforeCollision === await db.notebooks.count()
    // Import a genuinely new subtree under C and retain its internal structure and empty books.
    const ids = new Map(detached.notebooks.map(book => [book.id,'import-'+book.id]))
    const incoming = {...detached, rootId:ids.get(b),
      notebooks:detached.notebooks.map(book => ({...book,id:ids.get(book.id),name:book.name+'（导入）',...(book.parentId ? {parentId:ids.get(book.parentId)} : {})})),
      events:detached.events.map(row => ({...row,id:'import-'+row.id,notebookId:ids.get(row.notebookId)})),annotations:[]}
    const prepared = await data.prepareSubtreeImport(incoming,c)
    await data.mergeImport(prepared)
    const attached = await db.notebooks.get(ids.get(b))
    const imported = await db.events.get('import-child-event')
    const snapshot = data.parseEventFile(await data.exportAll())
    await db.settings.put({key:'preserve-on-json-restore',value:{test:true}})
    await data.restoreImport(snapshot)
    const after = data.parseEventFile(await data.exportAll())
    return {cycle, directCount:direct.notebooks.length, subtreeCount:subtree.notebooks.length,
      rootDetached:!detached.notebooks.find(book => book.id === b).parentId,
      ownerPreserved:childOwner===grandchild, promoted:promoted.parentId===b,
      eventSurvives:surviving.notebookId===grandchild, nameCollision, unchanged,
      attached:attached.parentId===c, importedOwner:imported.notebookId===ids.get(grandchild),
      settingsPreserved:!!(await db.settings.get('preserve-on-json-restore'))?.value.test,
      roundTrip:JSON.stringify(snapshot)===JSON.stringify(after), bWasRoot:!before.parentId}
  })
  assert.deepEqual(hierarchy,{cycle:true,directCount:1,subtreeCount:4,rootDetached:true,ownerPreserved:true,promoted:true,eventSurvives:true,nameCollision:true,unchanged:true,attached:true,importedOwner:true,settingsPreserved:true,roundTrip:true,bWasRoot:true})
  const oldContext = await browser.newContext()
  const oldPage = await oldContext.newPage()
  await oldPage.route('**/prepare-profile',r=>r.fulfill({contentType:'text/html',body:'<title>V2.3 migration</title>'}))
  await oldPage.goto(origin+'prepare-profile')
  await oldPage.evaluate(() => new Promise((resolve,reject) => {
    const open = indexedDB.open('historical-map-db',40)
    open.onupgradeneeded = () => {
      const database=open.result
      const notebooks=database.createObjectStore('notebooks',{keyPath:'id'})
      notebooks.createIndex('name','name',{unique:true})
      notebooks.add({id:'research',name:'V2.3课题'})
      for (const table of ['events','annotations']) {
        const store=database.createObjectStore(table,{keyPath:'id'})
        store.createIndex('notebookId','notebookId');store.createIndex('updatedAt','updatedAt')
        if(table==='events') {
          store.createIndex('title','title');store.createIndex('category','category');store.createIndex('tags','tags',{multiEntry:true})
          store.add({id:'v23-record',notebookId:'research',title:'V2.3资料',startDate:{year:1911,precision:'year'},endDate:{year:1911,precision:'year'},tags:[],locations:[],createdAt:1,updatedAt:1})
        }
      }
      const backups=database.createObjectStore('backups',{keyPath:'id',autoIncrement:true})
      backups.createIndex('kind','kind');backups.createIndex('createdAt','createdAt')
    }
    open.onsuccess=()=>{open.result.close();resolve()};open.onerror=()=>reject(open.error)
  }))
  await oldPage.goto(origin)
  await oldPage.getByRole('treeitem',{name:'V2.3课题',exact:true}).waitFor()
  const migratedV23=await oldPage.evaluate(async()=>{
    const {db}=await import('/src/data/database.ts')
    const book=await db.notebooks.get('research'),record=await db.events.get('v23-record')
    const prior=await db.backups.where('kind').equals('recovery').first()
    return {version:db.verno,sortOrder:book.sortOrder,root:!book.parentId,owner:record.notebookId,originalSnapshot:prior.notebooks[0].sortOrder===undefined && prior.events[0].id==='v23-record',settings:db.tables.some(table=>table.name==='settings')}
  })
  assert.deepEqual(migratedV23,{version:5,sortOrder:0,root:true,owner:'research',originalSnapshot:true,settings:true})
  await oldContext.close()
  console.log('PASS: legacy v3→v5 migration with prior snapshots, tree switch/reload, bulk move, scoped restore rollback, multi-level hierarchy, cycle rejection, parent deletion/promotion, subtree attach, conflicts, settings isolation and JSON v4 round trip')
} finally {
  await browser?.close()
  await server.close()
}

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server, tree, data
before(async () => {
  server = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, hmr: false } })
  tree = await server.ssrLoadModule('/src/services/notebookTree.ts')
  data = await server.ssrLoadModule('/src/data/importExport.ts')
})
after(async () => { await server?.close() })

const books = [
  { id: 'B', name: '父本', sortOrder: 1 }, { id: 'A', name: '甲', parentId: 'B', sortOrder: 0 },
  { id: 'C', name: '丙', parentId: 'B', sortOrder: 1 }, { id: 'E', name: '孙本', parentId: 'A', sortOrder: 0 },
  { id: 'D', name: '旁本', sortOrder: 0 },
]

test('多层目录范围、路径及同级顺序一致，保留直接归属', () => {
  const directory = tree.normalizeNotebooks(books)
  assert.deepEqual([...tree.notebookScope(directory, 'B')].sort(), ['A','B','C','E'])
  assert.deepEqual([...tree.notebookScope(directory, 'A')].sort(), ['A','E'])
  assert.equal(tree.notebookScope(directory, '').size, 5)
  assert.equal(tree.notebookPath(directory, 'E'), '父本 / 甲 / 孙本')
  assert.deepEqual(tree.flattenNotebooks(directory).map(({ book, depth }) => [book.id, depth]), [['D',0],['B',0],['A',1],['E',2],['C',1]])
  assert.equal(directory.find(book => book.id === 'E').parentId, 'A')
})

test('目录拒绝循环、悬空上级、重名及无效排序，旧平级目录可归一化', () => {
  assert.throws(() => tree.normalizeNotebooks([{ id: 'a', name: '甲', parentId: 'a' }]), /循环/)
  assert.throws(() => tree.normalizeNotebooks([{ id: 'a', name: '甲', parentId: 'b' }, { id: 'b', name: '乙', parentId: 'a' }]), /循环/)
  assert.throws(() => tree.normalizeNotebooks([{ id: 'a', name: '甲', parentId: 'missing' }]), /缺少上级/)
  assert.throws(() => tree.normalizeNotebooks([{ id: 'a', name: '甲' }, { id: 'b', name: ' 甲 ' }]), /重复/)
  assert.throws(() => tree.normalizeNotebooks([{ id: 'a', name: '甲', sortOrder: NaN }]), /排序/)
  assert.deepEqual(tree.normalizeNotebooks([{ id: 'a', name: '甲' }]), [{ id: 'a', name: '甲', sortOrder: 0 }])
})

test('JSON 第四版保存层级与空本，子树必须有唯一完整的根', () => {
  const full = data.parseEventFile(data.serializeBackup([], undefined, [], books))
  assert.equal(full.scope, 'all')
  assert.deepEqual(full.notebooks, books)
  const subtree = books.filter(book => ['A','B','C','E'].includes(book.id))
  const parsed = data.parseEventFile(data.serializeBackup([], undefined, [], subtree, 'subtree', 'B'))
  assert.equal(parsed.rootId, 'B')
  assert.equal(parsed.notebooks.find(book => book.id === 'E').parentId, 'A')
  assert.throws(() => data.parseEventFile(data.serializeBackup([], undefined, [], books, 'subtree', 'B')), /根记事本|目录不完整/)
  assert.throws(() => data.parseEventFile(data.serializeBackup([], undefined, [], subtree, 'subtree', 'A')), /根记事本|目录不完整/)
})

test('旧 JSON 平级目录继续读取，非法版本及悬空资料归属被拒绝', () => {
  const file = { app: 'historical-map', version: 3, scope: 'all', notebooks: [{ id: 'old', name: '旧本' }], events: [], annotations: [] }
  assert.deepEqual(data.parseEventFile(JSON.stringify(file)).notebooks, [{ id: 'old', name: '旧本', sortOrder: 0 }])
  assert.throws(() => data.parseEventFile(JSON.stringify({ ...file, version: '4' })), /版本不受支持/)
  assert.throws(() => data.parseEventFile(JSON.stringify({ ...file, version: 4, events: [{ id: 'e', notebookId: 'missing' }] })), /所属记事本/)
  assert.throws(() => data.parseEventFile(JSON.stringify({ ...file, version: 4, notebooks: [{ id: 'old', name: '旧本', parentId: 'missing' }] })), /缺少上级/)
})

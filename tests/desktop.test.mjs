import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import resources from '../desktop/resources.cjs'
import backups from '../desktop/backups.cjs'

let directory, options
const bytes = Buffer.from('PMTiles-test-data')
before(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-map-desktop-'))
  const webRoot = path.join(directory, 'dist')
  const mapPath = path.join(directory, 'world_z8.pmtiles')
  await fs.mkdir(path.join(webRoot, 'assets'), { recursive: true })
  await fs.writeFile(path.join(webRoot, 'index.html'), '<main>历史地图</main>')
  await fs.writeFile(path.join(webRoot, 'assets', 'app.js'), 'export default 1')
  await fs.writeFile(mapPath, bytes)
  options = { webRoot, mapPath }
})
after(async () => { await fs.rm(directory, { recursive: true, force: true }) })

function get(url, init) {
  return resources.createAssetResponse(new Request(url, init), options)
}

test('桌面协议提供页面、脚本和地图，支持 HEAD 并限制脚本来源', async () => {
  const home = await get('history://app/')
  assert.equal(home.status, 200)
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'/)
  assert.match(await home.text(), /历史地图/)
  const js = await get('history://app/assets/app.js')
  assert.match(js.headers.get('content-type'), /text\/javascript/)
  assert.equal(await js.text(), 'export default 1')
  const head = await get('history://app/world_z8.pmtiles', { method: 'HEAD' })
  assert.equal(head.headers.get('content-length'), String(bytes.length))
  assert.equal(await head.text(), '')
})

test('PMTiles 按请求分段读取，支持末尾范围并拒绝无效范围', async () => {
  for (const [range, start, end] of [['bytes=0-6', 0, 6], ['bytes=8-', 8, bytes.length - 1],
    ['bytes=-4', bytes.length - 4, bytes.length - 1], ['bytes=5-999', 5, bytes.length - 1]]) {
    const result = await get('history://app/world_z8.pmtiles', { headers: { Range: range } })
    assert.equal(result.status, 206)
    assert.equal(result.headers.get('content-range'), `bytes ${start}-${end}/${bytes.length}`)
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes.subarray(start, end + 1))
  }
  for (const range of ['bytes=999-', 'bytes=8-1', 'bytes=-0', 'bytes=0-1,3-4', 'bytes=-', 'garbage']) {
    const result = await get('history://app/world_z8.pmtiles', { headers: { Range: range } })
    assert.equal(result.status, 416, range)
    assert.equal(result.headers.get('content-range'), `bytes */${bytes.length}`)
  }
})

test('桌面协议拒绝外部来源、目录穿越、内部代码访问和写入请求', async () => {
  assert.equal((await get('https://example.com/index.html')).status, 403)
  assert.equal((await get('history://other/index.html')).status, 403)
  assert.equal((await get('history://app/assets/%2e%2e%2fsecret')).status, 403)
  assert.equal((await get('history://app/assets/%5csecret')).status, 403)
  assert.equal((await get('history://app/desktop/main.cjs')).status, 404)
  assert.equal((await get('history://app/assets/missing.js')).status, 404)
  assert.equal((await get('history://app/', { method: 'POST' })).status, 405)
})

test('独立文件备份每天一次，并发请求不覆盖已有快照', async () => {
  const location = path.join(directory, 'concurrent-backups')
  const save = backups.createBackupWriter(location)
  const json = JSON.stringify({ app: 'historical-map', version: 2, events: [{ id: 'one' }], annotations: [] })
  const now = new Date(2026, 10, 28, 12)
  const results = await Promise.all(Array.from({ length: 5 }, () => save(json, now)))
  assert.equal(results.filter((row) => row.created).length, 1)
  const changed = json.replace('one', 'two')
  assert.equal((await save(changed, now)).created, false)
  assert.equal(await fs.readFile(path.join(location, 'history-auto-2026-11-28.json'), 'utf8'), json)
  await assert.rejects(save('{"events":[]}', now), /有效的历史地图数据/)
})

test('文件备份保留最近七天，其他用户文件不会被清理', async () => {
  const location = path.join(directory, 'retention-backups')
  const save = backups.createBackupWriter(location)
  const json = JSON.stringify({ app: 'historical-map', version: 2, events: [], annotations: [] })
  for (let i = 0; i < 10; i++) await save(json, new Date(2026, 10, 1 + i, 12))
  await fs.writeFile(path.join(location, 'my-manual-backup.json'), json)
  const files = await fs.readdir(location)
  assert.equal(files.filter((name) => name.startsWith('history-auto-')).length, 7)
  assert.equal(files.includes('history-auto-2026-11-01.json'), false)
  assert.equal(files.includes('history-auto-2026-11-10.json'), true)
  assert.equal(files.includes('my-manual-backup.json'), true)
})

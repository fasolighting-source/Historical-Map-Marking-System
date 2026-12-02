import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { createServer } from 'vite'

let server, settings, tags
before(async () => {
  server = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, hmr: false } })
  settings = await server.ssrLoadModule('/src/data/settingsService.ts')
  tags = await server.ssrLoadModule('/src/services/tagService.ts')
})
after(async () => { await server?.close() })

test('启动偏好支持公元前日期，拒绝零年、无效日期和不可计算的时间段', () => {
  const original = structuredClone(settings.DEFAULT_SETTINGS)
  const bce = settings.validateSettings({ ...original, startupDate: { year: -44, month: 3, day: 15 }, timeMode: 'period', periodYears: 50 })
  assert.equal(bce.startupDate.year, -44)
  assert.equal(bce.periodYears, 50)
  for (const startupDate of [{ year: 0, month: 1, day: 1 }, { year: 1900, month: 2, day: 29 }, { year: 2020, month: 13, day: 1 }]) {
    assert.throws(() => settings.validateSettings({ ...original, startupDate }), /有效/)
  }
  for (const periodYears of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER]) assert.throws(() => settings.validateSettings({ ...original, periodYears }))
  assert.deepEqual(settings.DEFAULT_SETTINGS, original)
})

test('损坏的偏好逐项回退，合法字段不被其他错误字段丢弃', () => {
  const result = settings.normalizeSettings({ startupDate: { year: 0, month: 1, day: 1 }, timeMode: 'period', periodYears: -30, sidebar: 'compact', startupNotebook: 'book:research' })
  assert.deepEqual(result.startupDate, { year: 1789, month: 1, day: 1 })
  assert.equal(result.periodYears, 20)
  assert.equal(result.timeMode, 'period')
  assert.equal(result.sidebar, 'compact')
  assert.equal(result.startupNotebook, 'book:research')
  assert.deepEqual(settings.normalizeSettings(null), settings.DEFAULT_SETTINGS)
})

test('启动记事本选择尊重上次选择、总本与删除回退，并支持与保留字同名的 ID', () => {
  const books = [{ id: 'default' }, { id: 'research' }, { id: 'all' }]
  const value = settings.DEFAULT_SETTINGS
  assert.equal(settings.resolveStartupNotebook(value, books, 'research'), 'research')
  assert.equal(settings.resolveStartupNotebook(value, books, 'deleted'), '')
  assert.equal(settings.resolveStartupNotebook({ ...value, startupNotebook: 'all' }, books), '')
  assert.equal(settings.resolveStartupNotebook({ ...value, startupNotebook: 'book:all' }, books), 'all')
  assert.equal(settings.resolveStartupNotebook({ ...value, startupNotebook: 'book:deleted' }, books), '')
})

test('标签使用数按事件去重并保留不同记事本，合并和移除不损失无关标签', () => {
  const events = [{ tags: ['战争', '战争', '欧洲'], notebookId: 'a' }, { tags: ['战争'], notebookId: 'b' }, { tags: [], notebookId: 'a' }]
  const summary = tags.summarizeTags(events)
  assert.deepEqual(summary.find(tag => tag.name === '战争'), { name: '战争', count: 2, notebookIds: ['a', 'b'] })
  assert.deepEqual(tags.changedTags(['战争', '欧洲', '军事', '欧洲'], '战争', '军事'), ['军事', '欧洲'])
  assert.deepEqual(tags.changedTags(['战争', '欧洲', '军事'], '战争'), ['欧洲', '军事'])
  assert.deepEqual(events[0].tags, ['战争', '战争', '欧洲'])
})

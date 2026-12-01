import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let dates, locations, geography, source, data, events
let calendar, scale, geometry

before(async () => {
  server = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, hmr: false } })
  dates = await server.ssrLoadModule('/src/services/dateService.ts')
  locations = await server.ssrLoadModule('/src/services/locationService.ts')
  geography = await server.ssrLoadModule('/src/services/mapRegions.ts')
  source = await server.ssrLoadModule('/src/services/sourceService.ts')
  data = await server.ssrLoadModule('/src/data/importExport.ts')
  events = await server.ssrLoadModule('/src/services/eventService.ts')
  calendar = await server.ssrLoadModule('/src/services/calendar.ts')
  scale = await server.ssrLoadModule('/src/services/timelineScale.ts')
  geometry = await server.ssrLoadModule('/src/models/drawings.ts')
})

after(async () => { await server?.close() })

function event(overrides = {}) {
  return {
    id: 'test-record', title: '验收事件',
    startDate: { year: 1789, precision: 'year' }, endDate: { year: 1799, precision: 'year' },
    locations: [{ name: '法国巴黎', latitude: 48.8566, longitude: 2.3522 }],
    category: 'politics', tags: [], createdAt: 1, updatedAt: 1, ...overrides,
  }
}

test('按年和按月显示精确到日的事件', () => {
  const day = { year: 1815, month: 6, day: 18, precision: 'day' }
  assert.equal(dates.isActiveAt(day, day, { year: 1815 }), true)
  assert.equal(dates.isActiveAt(day, day, { year: 1815, month: 6 }), true)
  assert.equal(dates.isActiveAt(day, day, { year: 1815, month: 7 }), false)
  const { startDate, endDate } = event()
  assert.equal(dates.isActiveAt(startDate, endDate, { year: 1799, month: 12 }), true)
  assert.equal(dates.isActiveAt(startDate, endDate, { year: 1800 }), false)
})

test('校验公历闰年和跨公元前后的日期顺序', () => {
  const leapDay = { year: 2024, month: 2, day: 29, precision: 'day' }
  assert.equal(dates.isValidHistoricalDate(leapDay), true)
  assert.equal(dates.isValidHistoricalDate({ ...leapDay, year: 1900 }), false)
  assert.equal(dates.isValidHistoricalDate({ ...leapDay, year: 0 }), false)
  assert.equal(dates.isDateRangeOrdered({ year: -1, precision: 'year' }, { year: 1, precision: 'year' }), true)
  assert.equal(dates.isDateRangeOrdered(leapDay, { ...leapDay, day: 28 }), false)
})

test('坐标校验和更新主要地点时保留其他地点', () => {
  assert.equal(locations.parseCoordinates('95abc', '2'), undefined)
  assert.equal(locations.parseCoordinates('20', '181'), undefined)
  assert.deepEqual(locations.parseCoordinates('-90', '180'), { latitude: -90, longitude: 180 })
  const first = { name: '甲', latitude: 1, longitude: 2 }
  const second = { name: '乙', latitude: 3, longitude: 4 }
  const replacement = { name: '丙', latitude: 5, longitude: 6 }
  assert.deepEqual(locations.updatePrimaryLocation([first, second], replacement), [replacement, second])
})

test('地区范围支持跨日期变更线定位', () => {
  const europe = geography.MAP_REGIONS.find((region) => region.id === 'europe')
  const oceania = geography.MAP_REGIONS.find((region) => region.id === 'oceania')
  assert.equal(geography.withinRegion(event().locations[0], europe), true)
  assert.equal(geography.withinRegion({ name: '北京', latitude: 39.9, longitude: 116.4 }, europe), false)
  assert.equal(geography.withinRegion({ name: '斐济东侧', latitude: -17.7, longitude: -178 }, oceania), true)
})

test('资料检索涵盖别名、章节、网址及备注，来源链接只接受 HTTP(S)', () => {
  const row = event({ aliases: ['别名样例'], sources: [{ title: '史料', chapter: '第三章', url: 'https://example.invalid/archive', note: '释文' }] })
  for (const term of ['别名样例', '第三章', 'archive', '释文']) assert.deepEqual(events.searchEvents([row], term), [row])
  assert.equal(source.sourceHref(row.sources[0].url), row.sources[0].url)
  assert.equal(source.sourceHref('ftp://example.invalid'), undefined)
  assert.equal(source.sourceHref('来源档案'), undefined)
})

test('JSON 普通导入区分有效、异常及文件内重复记录', () => {
  const row = event()
  const { tags, ...invalid } = event({ id: 'missing-tags' })
  const prepared = data.parseEventFile(JSON.stringify([row, { ...row, title: '重复记录' }, invalid]))
  assert.deepEqual(prepared, { events: [row], invalid: 1, duplicates: 1, isBackup: false })
  assert.throws(() => data.parseEventFile('null'), /缺少 events 数组/)
  assert.throws(() => data.parseEventFile('{"app":"historical-map","version":3,"events":[]}'), /版本不受支持/)
  assert.throws(() => data.parseEventFile('{"app":"historical-map","version":2,"events":[]}'), /annotations/)
})

test('连续日序覆盖跨公元、月末和公历闰日，正反转换一致', () => {
  for (const [before, after] of [['-1-12-31', '1-01-01'], ['1900-02-28', '1900-03-01'],
    ['2000-02-28', '2000-02-29'], ['2000-02-29', '2000-03-01'], ['-1-02-28', '-1-02-29']]) {
    const from = calendar.parseCalendarInput(before), to = calendar.parseCalendarInput(after)
    assert.deepEqual(calendar.calendarDay(calendar.dayNumber(from) + 1), to)
  }
  for (let n = -1100000; n < 1500000; n += 337) assert.equal(calendar.dayNumber(calendar.calendarDay(n)), n)
  assert.equal(calendar.parseCalendarInput('1900-02-29'), undefined)
  assert.equal(calendar.parseCalendarInput('0-01-01'), undefined)
  assert.deepEqual(calendar.parseCalendarInput('2000-02', true), { year: 2000, month: 2, day: 29 })
})

test('地图逐日包含两个端点，年、月、世纪精度仍覆盖整个区间', () => {
  const from = { ...calendar.parseCalendarInput('-1-12-30'), precision: 'day' }
  const to = { ...calendar.parseCalendarInput('1-01-02'), precision: 'day' }
  for (const [d, expected] of [['-1-12-29', false], ['-1-12-30', true], ['1-01-01', true], ['1-01-02', true], ['1-01-03', false]]) {
    assert.equal(dates.isActiveAt(from, to, calendar.parseCalendarInput(d)), expected)
  }
  const month = { year: 2024, month: 2, precision: 'month' }
  assert.equal(dates.isActiveAt(month, month, calendar.parseCalendarInput('2024-02-29')), true)
  assert.equal(dates.isActiveAt(month, month, calendar.parseCalendarInput('2024-03-01')), false)
  assert.deepEqual(dates.boundaryDay({ year: -44, precision: 'century' }), { year: -100, month: 1, day: 1 })
  assert.deepEqual(dates.boundaryDay({ year: -44, precision: 'century' }, true), { year: -1, month: 12, day: 31 })
})

test('刻度随日期范围和可用宽度自动切换，跨纪年没有零年刻度', () => {
  const index = (text) => calendar.dayNumber(calendar.parseCalendarInput(text))
  const ticks = (from, to, width) => scale.timelineTicks({ min: index(from), max: index(to) }, width)
  assert.ok(ticks('2024-02-25', '2024-03-02', 780).some((tick) => tick.label === '2月29日'))
  assert.ok(ticks('2024-01-01', '2024-12-31', 780).some((tick) => tick.label === '3月'))
  const wide = ticks('-500', '500', 1000), narrow = ticks('-500', '500', 320)
  assert.ok(wide.length > narrow.length && narrow.length >= 2)
  assert.ok(wide.every((tick) => tick.label.endsWith('年') && tick.label !== '0年'))
})

test('时间段按公历年份平移，跨公元没有零年，闰日回退到有效日期', () => {
  const parse = calendar.parseCalendarInput
  assert.deepEqual(dates.dateWindow(parse('1900-06-15'), 20), {
    start: parse('1880-06-15'), end: parse('1920-06-15'),
  })
  assert.deepEqual(dates.dateWindow(parse('1-01-01'), 1), {
    start: parse('-1-01-01'), end: parse('2-01-01'),
  })
  assert.deepEqual(dates.dateWindow(parse('2000-02-29'), 1), {
    start: parse('1999-02-28'), end: parse('2001-02-28'),
  })
})

test('时间段显示所有相交事件，包含边界、跨越整个时段的事件及旧记录日期精度', () => {
  const parse = calendar.parseCalendarInput
  const day = (text) => ({ ...parse(text), precision: 'day' })
  const period = dates.dateWindow(parse('1900-06-15'), 20)
  for (const [start, end, expected] of [
    ['1880-06-15', '1880-06-15', true], ['1920-06-15', '1920-06-15', true],
    ['1870-01-01', '1930-12-31', true], ['1875-01-01', '1885-01-01', true],
    ['1915-01-01', '1925-01-01', true], ['1880-06-14', '1880-06-14', false],
    ['1920-06-16', '1920-06-16', false], ['1910-01-01', '1890-01-01', false],
  ]) {
    assert.equal(dates.isActiveDuring(day(start), day(end), period), expected, start + ' – ' + end)
  }
  for (const precision of ['year', 'decade', 'century', 'approximate']) {
    const old = { year: 1880, precision }
    assert.equal(dates.isActiveDuring(old, old, period), true)
  }
  const month = { year: 1880, month: 6, precision: 'month' }
  assert.equal(dates.isActiveDuring(month, month, period), true)
  const near = day('1910-01-01')
  assert.equal(dates.isActiveDuring(near, near, period), true)
  assert.equal(dates.isActiveDuring(near, near, dates.dateWindow(parse('1900-06-15'))), false)
  assert.equal(dates.isActiveDuring(near, near, { start: period.end, end: period.start }), false)
})

test('事件附图与独立标记完整往返，损坏和重复标记阻止完整恢复', async () => {
  const p = { latitude: 20, longitude: 15 }, q = { latitude: 23, longitude: 16 }
  const drawing = { kind: 'arrow', points: [p, q], color: '#2563eb' }
  const row = event({ drawings: [drawing] })
  const mark = { id: row.id, title: '古道', startDate: row.startDate, endDate: row.endDate, drawing, notes: '', createdAt: 1, updatedAt: 1 }
  const snapshot = data.parseEventFile(data.serializeBackup([row], undefined, [mark]))
  assert.deepEqual(snapshot, { events: [row], annotations: [mark], invalid: 0, duplicates: 0, isBackup: true })
  const broken = { ...mark, drawing: { ...drawing, points: [p, p] } }
  const bad = data.parseEventFile(data.serializeBackup([], undefined, [mark, mark, broken]))
  assert.equal(bad.duplicates, 1)
  assert.equal(bad.invalid, 1)
  await assert.rejects(() => data.restoreImport(bad), /无效或重复/)
  for (const kind of ['curve', 'area', 'flag', 'pin']) assert.equal(geometry.isMapDrawing({ ...drawing, kind }), false)
  assert.equal(geometry.isMapDrawing({ ...drawing, color: 'red' }), false)
  assert.equal(geometry.isMapDrawing({ ...drawing, points: [p, { latitude: 91, longitude: 15 }] }), false)
  assert.deepEqual(geometry.alignFirstDrawing([drawing], { latitude: 4, longitude: 3 })[0].points, [{ latitude: 4, longitude: 3 }, q])
})

test('完整恢复只接受无损解析的本系统备份', async () => {
  const row = event()
  const snapshot = data.parseEventFile(data.serializeBackup([row]))
  assert.deepEqual(snapshot, { events: [row], invalid: 0, duplicates: 0, isBackup: true })
  await assert.rejects(() => data.restoreImport(data.parseEventFile(JSON.stringify([row]))), /本系统导出/)
  const duplicatedBackup = data.parseEventFile(data.serializeBackup([row, row]))
  await assert.rejects(() => data.restoreImport(duplicatedBackup), /无效或重复记录/)
})

test('旧记录的标签、空地点及异常原坐标可以完整往返，普通导入指出无效地点', () => {
  const { tags, ...old } = event({ locations: [] })
  const deferred = { name: '原书中的地点', latitude: 92, longitude: 200 }
  const oldBad = { ...old, id: 'old-coordinates', locations: [deferred] }
  const expected = [{ ...old, tags: [] }, { ...oldBad, locations: [], pendingLocations: [deferred], tags: [] }]
  for (const json of [data.serializeBackup([old, oldBad], undefined, []),
    JSON.stringify({ app: 'historical-map', version: 1, events: [old, oldBad] })]) {
    const parsed = data.parseEventFile(json)
    assert.equal(parsed.invalid, 0)
    assert.deepEqual(parsed.events, expected)
    assert.equal(parsed.locationWarnings.length, 2)
  }
  const result = data.parseEventFile(JSON.stringify([event({ locations: [] }), event({ locations: [deferred] }), event()]))
  assert.equal(result.invalid, 2)
  assert.equal(result.locationWarnings.length, 2)
  assert.equal(result.events.length, 1)
})

test('聚合按缩放拆分、跨经线吸附、同点保留，大集合成员完整', async () => {
  const { clusterLevels } = await server.ssrLoadModule('/src/services/pointClusters.ts')
  const points = [0.9999, 0.0001, 0.0001, 0.3].map((x, member) => ({ x, y: .5, member }))
  const levels = clusterLevels(points, 13)
  assert.deepEqual(levels[0].map((g) => g.members), [[0, 1, 2], [3]])
  assert.deepEqual(levels[13].map((g) => g.members), [[0], [1, 2], [3]])
  const dense = Array.from({ length: 5000 }, (_, member) => ({ x: .5 + member / 1e7, y: .4, member }))
  const groups = clusterLevels(dense, 13)
  assert.equal(groups[0][0].members.length, 5000)
  for (let z = 1; z < groups.length; z++) {
    assert.ok(groups[z].length >= groups[z - 1].length)
    assert.equal(new Set(groups[z].flatMap((g) => g.members)).size, 5000)
  }
})

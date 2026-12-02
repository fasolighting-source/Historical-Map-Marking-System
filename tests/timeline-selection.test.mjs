import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server, selection, calendar
before(async () => {
  server = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, hmr: false } })
  selection = await server.ssrLoadModule('/src/services/timelineSelection.ts')
  calendar = await server.ssrLoadModule('/src/services/calendar.ts')
})
after(async () => { await server?.close() })

test('时间柱、当前日期与轨道点击采用同一比例，边界点击不会超出视窗', () => {
  const view = { min: 100, max: 500 }
  assert.deepEqual(selection.projectTimelineSelection(view, { min: 200, max: 400 }, 300), {
    point: 50, start: 25, end: 75, clippedStart: false, clippedEnd: false, visible: true,
  })
  assert.equal(selection.railDayAt(.25, view), 200)
  assert.equal(selection.railDayAt(.75, view), 400)
  assert.equal(selection.railDayAt(-1, view), 100)
  assert.equal(selection.railDayAt(2, view), 500)
  const start = calendar.dayNumber({ year: -1, month: 12, day: 30 })
  const end = calendar.dayNumber({ year: 1, month: 1, day: 2 })
  assert.equal(end - start, 3, '跨公元前后没有零年空档')
  const bce = selection.projectTimelineSelection({ min: start, max: end }, { min: start + 1, max: start + 2 }, start + 2)
  assert(Math.abs(bce.start - 100 / 3) < 1e-10)
  assert(Math.abs(bce.end - 200 / 3) < 1e-10)
  assert.equal(bce.point, bce.end)
})

test('手动缩放时柱体裁剪到可见范围，并保留两端延伸与不可见状态', () => {
  const view = { min: 0, max: 100 }
  assert.deepEqual(selection.projectTimelineSelection(view, { min: -25, max: 125 }, 50), {
    point: 50, start: 0, end: 100, clippedStart: true, clippedEnd: true, visible: true,
  })
  const left = selection.projectTimelineSelection(view, { min: -25, max: 40 }, 10)
  assert.deepEqual([left.start, left.end, left.clippedStart, left.clippedEnd], [0, 40, true, false])
  assert.equal(selection.projectTimelineSelection(view, { min: 101, max: 150 }, 120).visible, false)
  assert.equal(selection.projectTimelineSelection(view, { min: -50, max: -1 }, -20).visible, false)
  assert.equal(selection.projectTimelineSelection(view, { min: -50, max: 0 }, 0).visible, true, '选择范围包含可见边界')
})

test('进入时间段时补足两端留白，已能容纳选择的视窗保持不变', () => {
  const fitted = selection.fitTimelinePeriod({ min: 40, max: 60 }, { min: 0, max: 100 })
  assert.deepEqual(fitted, { min: -10, max: 110 })
  const view = { min: -20, max: 120 }
  assert.equal(selection.fitTimelinePeriod(view, { min: 0, max: 100 }), view)
  assert.deepEqual(selection.fitTimelinePeriod({ min: 0, max: 0 }, { min: 10, max: 10 }), { min: 9, max: 11 })
  const extreme = selection.fitTimelinePeriod({ min: 0, max: 1 }, { min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER })
  assert(Number.isSafeInteger(extreme.min) && Number.isSafeInteger(extreme.max))
  assert.equal(extreme.min, -Number.MAX_SAFE_INTEGER)
  assert.equal(extreme.max, Number.MAX_SAFE_INTEGER)
})

test('单日刻度视窗不产生 NaN，时间点居中，覆盖当天的时间柱占满轨道', () => {
  const view = { min: 42, max: 42 }
  const projected = selection.projectTimelineSelection(view, { min: 40, max: 44 }, 42)
  assert.deepEqual(projected, { point: 50, start: 0, end: 100, clippedStart: true, clippedEnd: true, visible: true })
  assert.equal(selection.railDayAt(.9, view), 42)
  assert.equal(selection.projectTimelineSelection(view, { min: 43, max: 44 }, 42).visible, false)
  assert.equal(selection.projectTimelineSelection(view, { min: 40, max: 41 }, 42).visible, false)
})

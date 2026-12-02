import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import { chromium, _electron } from 'playwright'

const executable = process.argv[2] ? path.resolve(process.argv[2]) : null
const output = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-map-timeline-'))
let server, browser, application
const errors = []
const MS_PER_DAY = 86400000
function utcDay({ year, month, day }) {
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(year < 0 ? year + 1 : year, month - 1, day)
  return date.getTime() / MS_PER_DAY
}
let epoch
function historicalDate(index) {
  const date = new Date((index - epoch) * MS_PER_DAY), year = date.getUTCFullYear()
  return { year: year <= 0 ? year - 1 : year, month: date.getUTCMonth() + 1, day: date.getUTCDate() }
}
function shiftYear(date, offset) {
  const astronomical = (date.year < 0 ? date.year + 1 : date.year) + offset
  const probe = new Date(0)
  probe.setUTCFullYear(astronomical, date.month, 0)
  return { year: astronomical <= 0 ? astronomical - 1 : astronomical, month: date.month, day: Math.min(date.day, probe.getUTCDate()) }
}
function ordinal(date) { return utcDay(date) + epoch }

try {
  let page
  if (executable) {
    const env = { ...process.env, HISTORY_MAP_USER_DATA: path.join(output, 'profile') }
    for (const name of ['ELECTRON_RUN_AS_NODE', 'HISTORY_MAP_ARCHIVE_JOB', 'HISTORY_MAP_ARCHIVE_RESULT', 'HISTORY_MAP_MIGRATION_LEASE']) delete env[name]
    application = await _electron.launch({ executablePath: executable, env, timeout: 40000 })
    page = await application.firstWindow({ timeout: 40000 })
  } else {
    server = await createServer({ server: { host: '127.0.0.1', port: 0 } })
    await server.listen()
    browser = await chromium.launch({ channel: process.env.HISTORY_TEST_BROWSER || 'msedge' })
    page = await browser.newPage()
    await page.goto(server.resolvedUrls.local[0])
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  await page.locator('.app-shell').waitFor()
  const slider = page.getByRole('slider', { name: '时间轴日期', exact: true })
  const lens = page.locator('.timeline-glass-lens')
  const surface = page.locator('.timeline-lens-surface')
  await lens.waitFor()
  epoch = Number(await slider.inputValue()) - utcDay({ year: 1789, month: 1, day: 1 })
  const state = () => page.evaluate(() => {
    const input = document.querySelector('[aria-label="时间轴日期"]')
    const rail = document.querySelector('.timeline-lens-surface'), glass = document.querySelector('.timeline-glass-lens')
    const railBox = rail.getBoundingClientRect(), glassBox = glass.getBoundingClientRect()
    return { value: Number(input.value), min: Number(input.min), max: Number(input.max), mode: glass.dataset.mode,
      start: Number(glass.dataset.start), end: Number(glass.dataset.end),
      clippedStart: glass.dataset.clippedStart, clippedEnd: glass.dataset.clippedEnd,
      rail: { x: railBox.x, y: railBox.y, width: railBox.width, height: railBox.height },
      glass: { x: glassBox.x, y: glassBox.y, width: glassBox.width, height: glassBox.height },
      inputOpacity: getComputedStyle(input).opacity,
      background: getComputedStyle(glass).backgroundImage,
      transition: getComputedStyle(glass).transitionDuration,
    }
  })
  async function geometry(mode, years = 20) {
    let latest
    for (let attempt = 0; attempt < 35; attempt++) {
      latest = await state()
      const current = historicalDate(latest.value)
      const start = mode === 'period' ? ordinal(shiftYear(current, -years)) : latest.value
      const end = mode === 'period' ? ordinal(shiftYear(current, years)) : latest.value
      const fraction = value => (Math.max(latest.min, Math.min(latest.max, value)) - latest.min) / (latest.max - latest.min)
      const left = latest.rail.x + fraction(start) * latest.rail.width
      const right = latest.rail.x + fraction(end) * latest.rail.width
      const valid = latest.mode === mode && latest.start === start && latest.end === end
        && (mode === 'point' ? Math.abs(latest.glass.x + latest.glass.width / 2 - left) < 2
          : Math.abs(latest.glass.x - left) < 2 && Math.abs(latest.glass.x + latest.glass.width - right) < 2)
      if (valid) return latest
      await page.waitForTimeout(40)
    }
    assert.fail(`时间柱与实际选择日期的映射不一致：${JSON.stringify(latest)}`)
  }
  let point = await geometry('point')
  assert.equal(point.inputOpacity, '0', '原生滑块需隐藏，避免时间柱中仍出现点')
  assert(point.background.includes('gradient'), '玻璃指示需有折射高光层')
  assert(point.transition.split(',').some(value => parseFloat(value) > 0), '正常动效模式应有液态过渡')
  await page.screenshot({ path: path.join(output, 'point.png') })
  await page.getByRole('button', { name: '时间段', exact: true }).click()
  let period = await geometry('period')
  assert(period.min < period.start && period.max > period.end, '首次切换应让时间柱及两端边界可见')
  assert.equal(await page.locator('.timeline-glass-lens[data-mode="point"]').count(), 0)
  await page.screenshot({ path: path.join(output, 'period.png') })
  await lens.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {}))))
  period = await state()
  // Grab near a bar edge: pressing must not teleport the center to that edge.
  const grab = { x: period.glass.x + 14, y: period.glass.y + period.glass.height / 2 }
  await page.mouse.move(grab.x, grab.y)
  await page.mouse.down()
  assert.equal(Number(await slider.inputValue()), period.value, '按住时间柱边缘时中心不能跳到鼠标位置')
  await page.waitForFunction(() => {
    const rail = document.querySelector('.timeline-lens-surface'), glass = document.querySelector('.timeline-glass-lens')
    return rail.dataset.dragging === 'true' && glass.getBoundingClientRect().height > 25
  })
  await page.screenshot({ path: path.join(output, 'period-pressed.png') })
  await page.mouse.move(grab.x + 42, grab.y, { steps: 8 })
  await page.mouse.up()
  let dragged = await geometry('period')
  const expectedShift = Math.round(42 / period.rail.width * (period.max - period.min))
  assert(Math.abs(dragged.value - period.value - expectedShift) <= 1, '拖动整根时间柱应保留抓取偏移')
  assert.equal(await page.getByRole('spinbutton', { name: '前后各多少年', exact: true }).inputValue(), '20')
  await slider.focus()
  const beforeKey = Number(await slider.inputValue())
  await slider.press('ArrowRight')
  assert.equal(Number(await slider.inputValue()), beforeKey + 1)
  await slider.press('ArrowLeft')
  assert.equal(Number(await slider.inputValue()), beforeKey)
  // Manual zoom should clip to the viewport, without moving the selected dates.
  const beforeZoom = Number(await slider.inputValue())
  await page.getByRole('button', { name: '放大时间轴', exact: true }).click()
  const clipped = await geometry('period')
  assert.equal(clipped.value, beforeZoom)
  assert(clipped.start < clipped.min || clipped.end > clipped.max)
  assert(clipped.clippedStart === 'true' || clipped.clippedEnd === 'true')
  await page.screenshot({ path: path.join(output, 'period-clipped.png') })
  await page.getByRole('spinbutton', { name: '前后各多少年', exact: true }).fill('5')
  await page.getByRole('button', { name: '应用时间段', exact: true }).click()
  await geometry('period', 5)
  // Reset a concrete viewport to check clicks and tick panning independently.
  await page.getByRole('button', { name: '刻度范围', exact: true }).click()
  await page.getByLabel('范围起始日期', { exact: true }).fill('1750-01-01')
  await page.getByLabel('范围结束日期', { exact: true }).fill('1850-12-31')
  await page.getByRole('button', { name: '应用范围', exact: true }).click()
  let viewport = await geometry('period', 5)
  const railTarget = viewport.rail.x + viewport.rail.width * .82
  await page.mouse.click(railTarget, viewport.rail.y + viewport.rail.height / 2)
  const clicked = await geometry('period', 5)
  assert(Math.abs(clicked.value - Math.round(viewport.min + (viewport.max - viewport.min) * .82)) <= 1)
  const ticks = await page.locator('.ticks').boundingBox()
  const tickStart = { x: ticks.x + ticks.width * .6, y: ticks.y + 9 }
  await page.mouse.move(tickStart.x, tickStart.y)
  await page.mouse.down()
  await page.mouse.move(tickStart.x + 60, tickStart.y, { steps: 6 })
  await page.mouse.up()
  const panned = await geometry('period', 5)
  assert(panned.min < clicked.min && panned.value < clicked.value, '拖动刻度应同时平移视窗和当前中心日期')
  const spanBeforeWheel = panned.max - panned.min
  await surface.hover()
  await page.mouse.wheel(0, -300)
  await page.waitForFunction(span => { const input = document.querySelector('[aria-label="时间轴日期"]'); return Number(input.max) - Number(input.min) < span }, spanBeforeWheel)
  await geometry('period', 5)
  // BCE crossing uses astronomical year internally, but the UI has no year zero.
  await page.getByLabel('跳转日期', { exact: true }).fill('-1-12-31')
  await page.getByRole('button', { name: '跳转', exact: true }).click()
  assert.equal(Number(await slider.inputValue()), ordinal({ year: -1, month: 12, day: 31 }))
  await page.getByRole('button', { name: '后一天', exact: true }).click()
  assert.equal(Number(await slider.inputValue()), ordinal({ year: 1, month: 1, day: 1 }))
  const bce = await geometry('period', 5)
  assert.equal(bce.start, ordinal({ year: -5, month: 1, day: 1 }))
  await page.getByRole('button', { name: '时间点', exact: true }).click()
  point = await geometry('point')
  assert(point.glass.width < 40 && point.glass.height >= 12)
  const pointGrab = { x: point.glass.x + point.glass.width / 2, y: point.glass.y + point.glass.height / 2 }
  await page.mouse.move(pointGrab.x, pointGrab.y)
  await page.mouse.down()
  await page.mouse.move(pointGrab.x + 35, pointGrab.y, { steps: 6 })
  await page.mouse.up()
  assert(Number(await slider.inputValue()) > point.value)
  await geometry('point')
  await page.setViewportSize({ width: 1024, height: 720 })
  await geometry('point')
  await page.getByRole('button', { name: '时间段', exact: true }).click()
  await geometry('period', 5)
  await page.screenshot({ path: path.join(output, 'period-minimum.png') })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('button', { name: '时间点', exact: true }).click()
  await geometry('point')
  const reduced = await lens.evaluate(element => {
    const style = getComputedStyle(element)
    return { transition: style.transitionDuration.split(',').map(value => parseFloat(value)),
      running: element.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').length }
  })
  assert(reduced.transition.every(duration => duration === 0), '减少动态效果时禁用玻璃过渡')
  assert.equal(reduced.running, 0)
  assert.deepEqual(errors, [])
  console.log('PASS: point/period geometry, native dot hidden, edge grab and drag, keyboard, clipped zoom, years, rail click, ticks and wheel')
  console.log('PASS: BCE zero-year crossing, minimum window, liquid-glass visual layers and reduced-motion fallback; no page errors')
  console.log(`Timeline ${executable ? 'packaged EXE' : 'browser'} smoke passed. Screenshots: ${output}`)
} finally {
  await application?.close().catch(() => {})
  await browser?.close()
  await server?.close()
}

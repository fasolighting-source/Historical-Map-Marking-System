import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import lease from '../desktop/migration-lease.cjs'

let directory, helper
before(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-map-lease-'))
  helper = path.join(directory, 'helper.cjs')
  const modulePath = fileURLToPath(new URL('../desktop/migration-lease.cjs', import.meta.url))
  await fs.writeFile(helper, `
    const fs = require('node:fs')
    const path = require('node:path')
    const { runMigrationLease } = require(${JSON.stringify(modulePath)})
    const configuration = JSON.parse(process.env.HISTORY_MAP_MIGRATION_LEASE)
    const app = {
      setPath() {}, on() {}, releaseSingleInstanceLock() {},
      requestSingleInstanceLock() { return !fs.existsSync(path.join(configuration.sourceDirectory, 'busy')) },
      exit(code) { process.exit(code) },
    }
    runMigrationLease(app)
    if (fs.existsSync(path.join(configuration.sourceDirectory, 'die'))) setTimeout(() => process.exit(2), 200)
  `)
})
after(async () => {
  const resolved = await fs.realpath(directory)
  const relative = path.relative(await fs.realpath(os.tmpdir()), resolved)
  assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  await fs.rm(resolved, { recursive: true, force: true })
})

const app = { isPackaged: false, getPath: () => process.execPath, getAppPath: () => helper }
async function locations() {
  const root = await fs.mkdtemp(path.join(directory, 'case-'))
  const source = path.join(root, 'old-profile')
  const target = path.join(root, 'data')
  await fs.mkdir(source)
  await fs.mkdir(target)
  return { source, target }
}

test('普通启动不进入迁移锁辅助模式', () => {
  assert.equal(lease.runMigrationLease(null), false)
})

test('辅助锁就绪后运行迁移，并在结束后退出与清理控制文件', async () => {
  const { source, target } = await locations()
  const result = await lease.withMigrationLease(app, source, target, async ({ assertHeld, signal }) => {
    assertHeld()
    assert.equal(signal.aborted, false)
    return 'copied'
  })
  assert.equal(result, 'copied')
  assert.deepEqual(await fs.readdir(target), [])
  assert.deepEqual(await fs.readdir(source), [])
})

test('旧程序占用数据目录时拒绝迁移，迁移回调不会执行', async () => {
  const { source, target } = await locations()
  await fs.writeFile(path.join(source, 'busy'), '')
  let called = false
  await assert.rejects(lease.withMigrationLease(app, source, target, async () => { called = true }), /关闭旧版程序后/)
  assert.equal(called, false)
  assert.deepEqual(await fs.readdir(target), [])
})

test('迁移操作失败也会释放辅助锁并清理控制文件', async () => {
  const { source, target } = await locations()
  await assert.rejects(lease.withMigrationLease(app, source, target, async () => {
    throw new Error('copy failed')
  }), /copy failed/)
  assert.deepEqual(await fs.readdir(target), [])
})

test('辅助进程意外退出会中止信号，并阻止提交检查通过', async () => {
  const { source, target } = await locations()
  await fs.writeFile(path.join(source, 'die'), '')
  await assert.rejects(lease.withMigrationLease(app, source, target, async ({ assertHeld, signal }) => {
    await new Promise((resolve) => setTimeout(resolve, 500))
    assert.equal(signal.aborted, true)
    assertHeld()
  }), /迁移锁意外退出/)
  assert.deepEqual(await fs.readdir(target), [])
})

test('拒绝新旧数据目录相互包含，且不留下控制文件', async () => {
  const { source } = await locations()
  await assert.rejects(lease.withMigrationLease(app, source, source, async () => {}), /相互独立/)
  assert.deepEqual(await fs.readdir(source), [])
})

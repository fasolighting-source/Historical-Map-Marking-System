const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { prepareInstanceDirectory } = require('./full-backup.cjs')

const LEASE_ARGUMENT = '--history-map-migration-lease'
const LEASE_ENVIRONMENT = 'HISTORY_MAP_MIGRATION_LEASE'
const CONTROL_PREFIX = '.migration-lease-'
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

function contains(parent, child) {
  const relative = path.relative(parent, child)
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
}

function validateConfiguration(configuration) {
  if (!configuration || !path.isAbsolute(configuration.sourceDirectory || '')
      || !path.isAbsolute(configuration.controlDirectory || '')
      || !Number.isSafeInteger(configuration.parentPid) || configuration.parentPid <= 0
      || !path.basename(configuration.controlDirectory).startsWith(CONTROL_PREFIX)) {
    throw new Error('旧数据迁移锁参数无效')
  }
  for (const directory of [configuration.sourceDirectory, configuration.controlDirectory]) {
    const info = fs.lstatSync(directory)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`迁移锁目录必须是普通文件夹：${directory}`)
  }
  const source = fs.realpathSync(configuration.sourceDirectory)
  const control = fs.realpathSync(configuration.controlDirectory)
  if (contains(source, control) || contains(path.dirname(control), source)) {
    throw new Error('旧数据目录与新数据目录必须相互独立')
  }
}

// This process never opens a session or a window. The real Electron singleton
// lock prevents an old copy from opening its database while it is being copied.
function runMigrationLease(app) {
  if (!process.argv.includes(LEASE_ARGUMENT)) return false
  let configuration
  let timer
  let finished = false
  function finish(code = 0) {
    if (finished) return
    finished = true
    clearInterval(timer)
    app.releaseSingleInstanceLock()
    app.exit(code)
  }
  function status(state, message) {
    const temporary = path.join(configuration.controlDirectory, 'status.tmp')
    fs.writeFileSync(temporary, JSON.stringify({ state, message }), { flag: 'wx' })
    fs.renameSync(temporary, path.join(configuration.controlDirectory, 'status.json'))
  }
  try {
    configuration = JSON.parse(process.env[LEASE_ENVIRONMENT] || 'null')
    validateConfiguration(configuration)
    app.setPath('userData', configuration.sourceDirectory)
    app.setPath('sessionData', configuration.sourceDirectory)
    if (!app.requestSingleInstanceLock({ migrationLease: true })) {
      status('busy', '旧版程序仍在使用原数据，请关闭旧版程序后重新启动并迁移。')
      finish()
      return true
    }
    app.on('second-instance', () => {})
    status('ready')
    timer = setInterval(() => {
      try {
        if (!fs.existsSync(configuration.controlDirectory)
            || fs.existsSync(path.join(configuration.controlDirectory, 'release'))) return finish()
        process.kill(configuration.parentPid, 0)
      } catch (error) {
        if (error.code === 'ESRCH') finish()
      }
    }, 200)
  } catch (error) {
    // Invalid configurations must not create files at an unvalidated location.
    try {
      validateConfiguration(configuration)
      status('error', error.message)
    } catch { /* The parent also observes early process termination. */ }
    finish(1)
  }
  return true
}

async function withSingleLease(app, sourceDirectory, targetDirectory, operation) {
  const controlDirectory = await fsp.mkdtemp(path.join(path.resolve(targetDirectory), CONTROL_PREFIX))
  const originalControl = await fsp.realpath(controlDirectory)
  const configuration = { sourceDirectory: path.resolve(sourceDirectory), controlDirectory, parentPid: process.pid }
  let child
  let exited = false
  let spawnError
  let stopping = false
  const controller = new AbortController()
  function controlIsUnchanged() {
    try {
      const info = fs.lstatSync(controlDirectory)
      return info.isDirectory() && !info.isSymbolicLink() && fs.realpathSync(controlDirectory) === originalControl
    } catch { return false }
  }
  try {
    validateConfiguration(configuration)
    const environment = { ...process.env, [LEASE_ENVIRONMENT]: JSON.stringify(configuration) }
    delete environment.ELECTRON_RUN_AS_NODE
    const arguments_ = app.isPackaged ? [] : [app.getAppPath()]
    child = spawn(app.getPath('exe'), [...arguments_, LEASE_ARGUMENT], {
      env: environment, stdio: 'ignore', windowsHide: true,
    })
    child.on('error', (error) => {
      spawnError = error
      exited = true
      controller.abort(error)
    })
    child.on('exit', () => {
      exited = true
      if (!stopping) controller.abort(new Error('旧数据迁移锁意外退出，迁移已停止，请重试。'))
    })
    let ready = false
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      try {
        const status = JSON.parse(await fsp.readFile(path.join(controlDirectory, 'status.json'), 'utf8'))
        if (status.state === 'busy' || status.state === 'error') throw new Error(status.message || '无法锁定旧数据目录')
        if (status.state !== 'ready') throw new Error('旧数据迁移锁返回了无效状态')
        ready = true
        break
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      if (exited) throw new Error(`无法启动旧数据迁移锁${spawnError ? `：${spawnError.message}` : '，请关闭旧版程序后重试。'}`)
      await pause(100)
    }
    if (!ready) throw new Error('启动旧数据迁移锁超时，请关闭旧版程序后重试。')
    const assertHeld = () => {
      if (exited || controller.signal.aborted) throw controller.signal.reason || new Error('旧数据迁移锁已失效')
    }
    assertHeld()
    const result = await operation({ assertHeld, signal: controller.signal })
    assertHeld()
    return result
  } finally {
    stopping = true
    if (child && !exited) {
      try {
        if (controlIsUnchanged()) await fsp.writeFile(path.join(controlDirectory, 'release'), '', { flag: 'wx' })
      } catch { /* Terminate below if the directory cannot be written. */ }
      const deadline = Date.now() + 3000
      while (!exited && Date.now() < deadline) await pause(50)
      if (!exited) {
        child.kill()
        const killDeadline = Date.now() + 3000
        while (!exited && Date.now() < killDeadline) await pause(50)
      }
    }
    // Only remove our known control files, never recursively follow a replaced
    // directory or any user data. A surviving helper releases on parent exit.
    try {
      if (!controlIsUnchanged()) throw new Error('迁移锁控制目录发生变化')
      for (const filename of ['status.tmp', 'status.json', 'release']) {
        await fsp.unlink(path.join(controlDirectory, filename)).catch((error) => { if (error.code !== 'ENOENT') throw error })
      }
      await fsp.rmdir(controlDirectory)
    } catch { /* Keep unexpected control contents for diagnosis. */ }
  }
}

// New profiles lock a stable sibling directory, allowing the data directory
// itself to be replaced. Probe both that lock and legacy in-profile instances.
async function withMigrationLease(app, sourceDirectory, targetDirectory, operation, { guardHeld = false } = {}) {
  if (guardHeld) return withSingleLease(app, sourceDirectory, targetDirectory, operation)
  const guard = prepareInstanceDirectory(sourceDirectory)
  return withSingleLease(app, guard, targetDirectory, async outer =>
    withSingleLease(app, sourceDirectory, targetDirectory, async inner => operation({
      assertHeld: () => { outer.assertHeld(); inner.assertHeld() }, signal: inner.signal,
    })))
}

module.exports = { runMigrationLease, withMigrationLease }

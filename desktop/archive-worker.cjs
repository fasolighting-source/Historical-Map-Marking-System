const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const backup = require('./full-backup.cjs')
const { withMigrationLease } = require('./migration-lease.cjs')

const ARGUMENT = '--history-map-archive-worker'
const ENVIRONMENT = 'HISTORY_MAP_ARCHIVE_JOB'
function launchArguments(app) { return app.isPackaged ? [] : [app.getAppPath()] }
function cleanEnvironment() {
  const environment = { ...process.env }
  for (const name of [ENVIRONMENT, 'ELECTRON_RUN_AS_NODE', 'HISTORY_MAP_MIGRATION_LEASE', 'HISTORY_MAP_ARCHIVE_RESULT']) delete environment[name]
  return environment
}
function validateJob(job, jobFile) {
  if (job?.format !== 1 || !['backup', 'restore', 'rollback'].includes(job.kind)
      || !path.isAbsolute(job.profile || '') || !path.isAbsolute(job.archive || '')
      || !path.isAbsolute(job.executable || '') || !Number.isSafeInteger(job.parentPid) || job.parentPid <= 0
      || !Array.isArray(job.arguments) || !job.arguments.every(arg => typeof arg === 'string')
      || !/^\d+\.\d+\.\d+$/.test(job.version || '')) throw new Error('完整备份作业参数无效')
  backup.validateTask(job.profile, job.task)
  if (jobFile !== path.join(job.task, 'job.json') || backup.contains(job.profile, job.archive)) throw new Error('完整备份作业路径无效')
}
async function schedule(app, profile, kind, archive, task) {
  task ||= await backup.makeTask(profile)
  const jobFile = path.join(task, 'job.json')
  const job = { format: 1, profile: path.resolve(profile), kind, archive: path.resolve(archive), task, parentPid: process.pid,
    executable: app.getPath('exe'), arguments: launchArguments(app), version: app.getVersion() }
  validateJob(job, jobFile)
  await backup.writeJSON(jobFile, job)
  const child = spawn(job.executable, [...job.arguments, ARGUMENT], {
    env: { ...cleanEnvironment(), [ENVIRONMENT]: jobFile }, stdio: 'ignore', windowsHide: true, detached: true,
  })
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
  child.unref()
  setTimeout(() => app.quit(), 250)
  return { cancelled: false, scheduled: true }
}
function runArchiveWorker(app) {
  if (!process.argv.includes(ARGUMENT)) return false
  let job, jobFile, locked = false
  try {
    jobFile = process.env[ENVIRONMENT]
    if (!path.isAbsolute(jobFile || '')) throw new Error('完整备份作业文件无效')
    backup.ordinary(jobFile, false)
    job = JSON.parse(fs.readFileSync(jobFile, 'utf8'))
    validateJob(job, jobFile)
    // Set paths before Electron's ready event. This process never creates a
    // window or opens defaultSession, and waits for the profile owner to exit.
    const guard = backup.prepareInstanceDirectory(job.profile)
    app.setPath('userData', guard)
    app.setPath('sessionData', guard)
  } catch { app.exit(1); return true }
  async function execute() {
    let result
    try {
      const deadline = Date.now() + 45000
      while (true) {
        try { process.kill(job.parentPid, 0) } catch (error) { if (error.code === 'ESRCH') break; throw error }
        if (Date.now() >= deadline) throw new Error('等待主程序退出超时，原数据未更改')
        await backup.pause(100)
      }
      locked = app.requestSingleInstanceLock({ archiveWorker: true })
      if (!locked) throw new Error('数据目录正在使用中，请关闭其他实例后重试')
      app.on('second-instance', () => {})
      const probeLegacy = operation => withMigrationLease(app, job.profile, job.task, operation, { guardHeld: true })
      if (job.kind === 'backup') {
        await probeLegacy(() => backup.createArchive(job.profile, job.archive, job.version, job.task))
        result = { success: true, message: '完整备份已保存：\n' + job.archive, cleanup: true }
      } else if (job.kind === 'restore') {
        await probeLegacy(async () => {})
        // Validate again after exit; the source archive could have changed
        // since the preflight shown to the user.
        const verified = path.join(job.task, 'verified')
        await fs.promises.mkdir(verified)
        const checked = await backup.inspectArchive(job.archive, verified, job.version)
        await fs.promises.rename(checked.data, path.join(job.task, 'extracted', 'data-ready'))
        const initial = path.join(job.task, 'extracted', 'data')
        if (fs.existsSync(initial)) {
          // The preflight remains evidence, but must not be mistaken for the
          // newly verified payload. Keep it under a separate known path.
          await fs.promises.rename(initial, path.join(job.task, 'preflight-data'))
        }
        await fs.promises.rename(path.join(job.task, 'extracted', 'data-ready'), initial)
        await backup.installRestoredProfile(job.profile, job.task)
        result = { success: true, message: '完整备份已切换，正在验证恢复后的资料。', pending: true }
      } else {
        await probeLegacy(async () => {})
        await backup.rollbackRestore(job.profile)
        result = { success: false, message: '恢复后的资料未通过启动检查，已回退到恢复前的数据。' }
      }
    } catch (error) {
      let message = error.message
      if (job && fs.existsSync(backup.journalPath(job.profile))) {
        try { await backup.rollbackRestore(job.profile); message += '\n已回退到恢复前的数据。' }
        catch (rollbackError) { message += '\n回退未完成，请保留所有数据目录：' + rollbackError.message }
      }
      result = { success: false, message }
    }
    if (job) {
      try {
        const resultFile = path.join(job.task, 'result.json')
        await backup.writeJSON(resultFile, result)
        if (locked) { app.releaseSingleInstanceLock(); locked = false }
        const child = spawn(job.executable, job.arguments, { env: { ...cleanEnvironment(), HISTORY_MAP_ARCHIVE_RESULT: resultFile }, stdio: 'ignore', windowsHide: true, detached: true })
        child.unref()
      } catch { /* Keep job and result files for manual recovery. */ }
    }
    if (locked) app.releaseSingleInstanceLock()
    app.exit(result?.success ? 0 : 1)
  }
  void execute()
  return true
}

module.exports = { ARGUMENT, ENVIRONMENT, schedule, runArchiveWorker, validateJob }

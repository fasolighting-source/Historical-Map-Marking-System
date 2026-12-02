const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { APP_ORIGIN, isAppURL, createAssetResponse } = require('./resources.cjs')
const { createBackupWriter } = require('./backups.cjs')
const { storagePaths, prepareDataDirectory, hasProfileData, markStorageInitialized,
  migrateLegacyData, recoverInterruptedMigration, MIGRATION_JOURNAL } = require('./storage.cjs')
const { runMigrationLease, withMigrationLease } = require('./migration-lease.cjs')
const fullBackup = require('./full-backup.cjs')
const { runArchiveWorker, schedule: scheduleArchive } = require('./archive-worker.cjs')

const TITLE = '历史地图标记系统'
app.setName('HistoricalMap')
app.setAppUserModelId('org.historicalmap.desktop')
// The lease child owns the legacy profile lock without opening any database.
if (runMigrationLease(app)) return
if (runArchiveWorker(app)) return
const storage = storagePaths({ isPackaged: app.isPackaged, executablePath: app.getPath('exe'),
  projectDirectory: path.join(__dirname, '..'), appData: app.getPath('appData') })
const { dataDirectory, legacyDirectory } = storage
let profileLocked = false
try {
  // The stable singleton directory stays in place while complete restore swaps
  // data. Acquire it before creating/opening anything in the user profile.
  const instanceDirectory = fullBackup.prepareInstanceDirectory(dataDirectory)
  app.setPath('userData', instanceDirectory)
  app.setPath('sessionData', instanceDirectory)
  profileLocked = app.requestSingleInstanceLock()
  if (!profileLocked) { app.quit(); return }
  prepareDataDirectory(dataDirectory)
  // Both overrides must precede ready/defaultSession and the instance lock.
  app.setPath('userData', dataDirectory)
  app.setPath('sessionData', dataDirectory)
  app.setAppLogsPath(path.join(dataDirectory, 'logs'))
  fs.mkdirSync(path.join(dataDirectory, 'Crashpad'), { recursive: true })
  app.setPath('crashDumps', path.join(dataDirectory, 'Crashpad'))
} catch (error) {
  dialog.showErrorBox('无法启动历史地图标记系统', error.message)
  app.quit()
  return
}

protocol.registerSchemesAsPrivileged([{
  scheme: 'history', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}])

let mainWindow
let archiveBusy = false
let restorePending = false
let rollbackRequest
const stateFile = path.join(dataDirectory, 'window-state.json')
const backupDirectory = path.join(dataDirectory, 'backups')
const saveDailyBackup = createBackupWriter(backupDirectory)

function logError(error) {
  try {
    // Recovery diagnostics must not conflict with the legacy log in staging.
    const filename = fs.existsSync(path.join(dataDirectory, MIGRATION_JOURNAL)) ? 'startup-errors.log' : 'desktop.log'
    fs.appendFileSync(path.join(dataDirectory, filename), `${new Date().toISOString()} ${error?.stack || error}\n`)
  }
  catch { /* A full or unwritable disk must not hide the original error. */ }
}

async function openDirectory(directory) {
  try {
    await fs.promises.mkdir(directory, { recursive: true })
    const error = await shell.openPath(directory)
    if (error) throw new Error(error)
  } catch (error) { logError(error); dialog.showErrorBox('无法打开文件夹', error.message) }
}

function openSourceURL(value) {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) return
    void shell.openExternal(url.href).catch(logError)
  } catch { /* Only ordinary web links can leave the application. */ }
}

async function initializeStorage() {
  const probe = await fullBackup.makeTask(dataDirectory)
  try { await withMigrationLease(app, dataDirectory, probe, async () => {}, { guardHeld: true }) }
  finally { await fullBackup.removeTask(dataDirectory, probe) }
  const restore = await fullBackup.prepareRestoreStartup(dataDirectory)
  restorePending = restore.pending
  if (restore.rolledBack) {
    await dialog.showMessageBox({ type: 'warning', title: '完整恢复已回退',
      message: '上次完整恢复未完成验证，已恢复原有数据。', buttons: ['确定'] })
  }
  await recoverInterruptedMigration(dataDirectory)
  if (hasProfileData(dataDirectory)) {
    await markStorageInitialized(dataDirectory, { mode: 'existing' })
    return true
  }
  if (storage.offerLegacyMigration && hasProfileData(legacyDirectory)) {
    const { response } = await dialog.showMessageBox({ type: 'question', title: '迁移旧版数据',
      message: '是否将旧版资料复制到当前应用文件夹？',
      detail: `旧版数据：${legacyDirectory}\n新数据位置：${dataDirectory}\n\n请先关闭旧版程序。复制后会校验数据，旧目录仍会保留。不同程序副本之后独立保存。`,
      buttons: ['复制旧版数据', '使用新数据库', '取消启动'], defaultId: 0, cancelId: 2, noLink: true })
    if (response === 2) { app.quit(); return false }
    if (response === 0) {
      await withMigrationLease(app, legacyDirectory, dataDirectory, async ({ assertHeld }) => {
        await migrateLegacyData(legacyDirectory, dataDirectory, { assertHeld })
      })
      return true
    }
  }
  await markStorageInitialized(dataDirectory, { mode: 'new' })
  return true
}

function trustedRequest(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame
      || !isAppURL(event.senderFrame.url)) throw new Error('无效的桌面操作请求')
}

function requestRollback(reason) {
  if (!restorePending) return Promise.resolve()
  if (rollbackRequest) return rollbackRequest
  // All failure paths (including StrictMode startup retries) share one worker.
  archiveBusy = true
  logError(new Error('完整恢复启动检查失败：' + String(reason).slice(0, 1000)))
  rollbackRequest = scheduleArchive(app, dataDirectory, 'rollback', path.join(path.dirname(dataDirectory), 'rollback.zip'))
    .then(() => undefined)
    .catch(error => {
      logError(error)
      app.quit() // The unacknowledged journal rolls back on the next launch.
    })
  return rollbackRequest
}

async function fullArchiveOperation(kind) {
  if (archiveBusy || restorePending) throw new Error('完整备份或恢复正在处理中，请稍候')
  archiveBusy = true
  let task
  let scheduled = false
  try {
    let archive
    if (kind === 'backup') {
      const selected = await dialog.showSaveDialog(mainWindow, { title: '保存完整备份',
        defaultPath: path.join(app.getPath('documents'), `历史地图-完整备份-${new Date().toISOString().slice(0, 10)}.zip`),
        filters: [{ name: '完整数据备份', extensions: ['zip'] }] })
      if (selected.canceled || !selected.filePath) return { cancelled: true }
      archive = path.resolve(selected.filePath)
      const targetParent = await fs.promises.realpath(path.dirname(archive))
      if (fullBackup.contains(await fs.promises.realpath(dataDirectory), path.join(targetParent, path.basename(archive)))) throw new Error('请选择 data 文件夹以外的位置保存完整备份')
    } else {
      const selected = await dialog.showOpenDialog(mainWindow, { title: '选择完整备份', properties: ['openFile'],
        filters: [{ name: '完整数据备份', extensions: ['zip'] }] })
      if (selected.canceled || !selected.filePaths[0]) return { cancelled: true }
      archive = path.resolve(selected.filePaths[0])
      task = await fullBackup.makeTask(dataDirectory)
      await fullBackup.inspectArchive(archive, task, app.getVersion())
    }
    const selected = await dialog.showMessageBox(mainWindow, { type: kind === 'backup' ? 'info' : 'warning',
      title: kind === 'backup' ? '完整备份' : '完整恢复',
      message: kind === 'backup' ? '程序将短暂关闭，完成完整备份后重新启动。' : '将使用此备份替换全部用户资料、设置和历史备份。',
      detail: kind === 'backup' ? '已保存的资料会完整打包。请先保存尚未完成的编辑。' : '程序将关闭并恢复，原数据保留为回退副本。请先保存尚未完成的编辑。',
      buttons: [kind === 'backup' ? '开始备份并重启' : '恢复并重启', '取消'], defaultId: 1, cancelId: 1, noLink: true })
    if (selected.response !== 0) {
      if (task) await fullBackup.removeTask(dataDirectory, task)
      return { cancelled: true }
    }
    const result = await scheduleArchive(app, dataDirectory, kind, archive, task)
    scheduled = true
    return result
  } catch (error) {
    if (task && !fs.existsSync(fullBackup.journalPath(dataDirectory))) await fullBackup.removeTask(dataDirectory, task).catch(() => {})
    throw error
  } finally { if (!scheduled) archiveBusy = false }
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '文件', submenu: [
      { label: '导出数据…', accelerator: 'CmdOrCtrl+Shift+S', click: () => mainWindow?.webContents.send('history:export') },
      { label: '打开备份文件夹', click: () => void openDirectory(backupDirectory) },
      { label: '打开数据文件夹', click: () => void openDirectory(dataDirectory) },
      { type: 'separator' }, { label: '退出', role: 'quit' },
    ] },
    { label: '编辑', submenu: [
      { label: '撤销', role: 'undo' }, { label: '重做', role: 'redo' }, { type: 'separator' },
      { label: '剪切', role: 'cut' }, { label: '复制', role: 'copy' }, { label: '粘贴', role: 'paste' },
      { label: '全选', role: 'selectAll' },
    ] },
    { label: '视图', submenu: [
      { label: '重新载入', role: 'reload' }, { type: 'separator' },
      { label: '实际大小', role: 'resetZoom' }, { label: '放大', role: 'zoomIn' },
      { label: '缩小', role: 'zoomOut' }, { label: '全屏', role: 'togglefullscreen' },
    ] },
    { label: '帮助', submenu: [{ label: '关于历史地图标记系统', click: () => {
      void dialog.showMessageBox(mainWindow, { type: 'info', title: TITLE, message: TITLE,
        detail: `桌面版 ${app.getVersion()}\n\n数据位置：${dataDirectory}\n关闭程序后，复制完整程序文件夹即可同时带走资料与备份。\n地图与事件数据在本机使用，可离线运行。`, buttons: ['确定'] })
    } }] },
  ]))
}

async function createWindow() {
  const webRoot = path.join(app.getAppPath(), 'dist')
  const mapPath = app.isPackaged
    ? path.join(process.resourcesPath, 'maps', 'world_z8.pmtiles')
    : path.join(__dirname, '..', 'public', 'world_z8.pmtiles')
  for (const file of [path.join(webRoot, 'index.html'), mapPath]) {
    if (!fs.existsSync(file)) throw new Error(`缺少程序资源：${file}\n请保留完整的程序文件夹，或重新安装。`)
  }
  protocol.handle('history', async (request) => {
    try { return await createAssetResponse(request, { webRoot, mapPath }) }
    catch (error) { logError(error); return new Response('Resource unavailable', { status: 500 }) }
  })

  const appSession = session.defaultSession
  appSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  appSession.setPermissionCheckHandler(() => false)
  // Runtime functionality is entirely local. Source hyperlinks are opened by
  // the OS browser instead of loading remote pages inside this window.
  appSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, callback) => callback({ cancel: true }))
  appSession.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({ title: '导出历史数据',
      defaultPath: path.join(app.getPath('documents'), path.basename(item.getFilename())),
      filters: [{ name: '历史数据备份', extensions: ['json'] }],
    })
  })

  let saved = {}
  try { saved = JSON.parse(fs.readFileSync(stateFile, 'utf8')) } catch { /* Use the default window size. */ }
  mainWindow = new BrowserWindow({
    title: TITLE, width: Math.max(1024, Math.min(2560, Number(saved.width) || 1440)),
    height: Math.max(720, Math.min(1600, Number(saved.height) || 900)),
    minWidth: 1024, minHeight: 720, show: false, backgroundColor: '#f4f5f7',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true },
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => { openSourceURL(url); return { action: 'deny' } })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAppURL(url)) { event.preventDefault(); openSourceURL(url) }
  })
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault())
  mainWindow.webContents.on('did-fail-load', (_event, code, description) => {
    if (code === -3) return
    logError(new Error(`Page load failed: ${code} ${description}`))
    dialog.showErrorBox('程序页面加载失败', `请重新启动程序。\n${description}\n\n日志位置：${dataDirectory}`)
    if (restorePending) void requestRollback('页面加载失败：' + description)
  })
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return
    logError(new Error(`Renderer exited: ${JSON.stringify(details)}`))
    dialog.showErrorBox('程序窗口意外退出', '请重新打开程序。已保存的数据会保留。')
    if (restorePending) void requestRollback('程序窗口意外退出')
  })
  mainWindow.once('ready-to-show', () => { if (saved.maximized) mainWindow.maximize(); mainWindow.show() })
  mainWindow.on('close', () => {
    try {
      const { width, height } = mainWindow.getNormalBounds()
      fs.writeFileSync(stateFile, JSON.stringify({ width, height, maximized: mainWindow.isMaximized() }))
    } catch (error) { logError(error) }
  })
  mainWindow.on('closed', () => { mainWindow = null })
  ipcMain.handle('history:daily-backup', async (event, json) => {
    trustedRequest(event)
    return saveDailyBackup(json)
  })
  ipcMain.handle('history:storage-info', event => { trustedRequest(event); return { version: app.getVersion(), dataDirectory, backupDirectory, pendingRestore: restorePending } })
  ipcMain.handle('history:full-backup', event => { trustedRequest(event); return fullArchiveOperation('backup') })
  ipcMain.handle('history:full-restore', event => { trustedRequest(event); return fullArchiveOperation('restore') })
  ipcMain.handle('history:restore-ready', async event => {
    trustedRequest(event)
    const result = await fullBackup.acknowledgeRestore(dataDirectory)
    restorePending = false
    if (result.restored) await dialog.showMessageBox(mainWindow, { type: 'info', title: '完整恢复成功', message: '资料和设置已完整恢复。', detail: `恢复前的数据保留在：\n${result.rollbackDirectory}`, buttons: ['确定'] })
    return { restored: result.restored }
  })
  ipcMain.handle('history:restore-failed', async (event, reason) => {
    trustedRequest(event)
    if (!restorePending) return
    await requestRollback(reason)
  })
  buildMenu()
  await mainWindow.loadURL(`${APP_ORIGIN}/index.html`)
  if (restorePending) {
    const watchdog = setTimeout(() => {
      if (restorePending && !archiveBusy) {
        void requestRollback('启动验证超时')
      }
    }, 120000)
    watchdog.unref()
  }
  const resultFile = process.env.HISTORY_MAP_ARCHIVE_RESULT
  delete process.env.HISTORY_MAP_ARCHIVE_RESULT
  if (resultFile) {
    try {
      const task = path.dirname(resultFile)
      fullBackup.validateTask(dataDirectory, task)
      if (path.basename(resultFile) !== 'result.json') throw new Error('备份结果路径无效')
      const result = await fullBackup.readJSON(resultFile)
      if (!result.pending) await dialog.showMessageBox(mainWindow, { type: result.success ? 'info' : 'error', title: result.success ? '完整备份完成' : '完整备份／恢复结果', message: String(result.message), buttons: ['确定'] })
      if (result.cleanup) await fullBackup.removeTask(dataDirectory, task)
    } catch (error) { logError(error) }
  }
}

if (!profileLocked) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show(); mainWindow.focus()
  })
  app.whenReady().then(async () => {
    if (await initializeStorage()) await createWindow()
  }).catch((error) => {
    logError(error)
    dialog.showErrorBox('无法启动历史地图标记系统', error.message)
    app.quit()
  })
  app.on('window-all-closed', () => app.quit())
}

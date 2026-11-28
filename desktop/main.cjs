const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { APP_ORIGIN, isAppURL, createAssetResponse } = require('./resources.cjs')
const { createBackupWriter } = require('./backups.cjs')

const TITLE = '历史地图标记系统'
app.setName('HistoricalMap')
// An explicit override is useful for isolated QA; normal launches use a fixed,
// per-user directory, independent of the installation folder and its version.
const dataDirectory = process.env.HISTORY_MAP_USER_DATA
  || path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'HistoricalMap')
fs.mkdirSync(dataDirectory, { recursive: true })
app.setPath('userData', dataDirectory)
app.setAppUserModelId('org.historicalmap.desktop')

protocol.registerSchemesAsPrivileged([{
  scheme: 'history', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}])

let mainWindow
const stateFile = path.join(dataDirectory, 'window-state.json')
const backupDirectory = path.join(dataDirectory, 'backups')
const saveDailyBackup = createBackupWriter(backupDirectory)

function logError(error) {
  try { fs.appendFileSync(path.join(dataDirectory, 'desktop.log'), `${new Date().toISOString()} ${error?.stack || error}\n`) }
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
        detail: `桌面版 ${app.getVersion()}\n\n地图与事件数据在本机使用，可离线运行。\n从网页版迁移时，请先导出 JSON，再在本程序中导入。`, buttons: ['确定'] })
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
  })
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return
    logError(new Error(`Renderer exited: ${JSON.stringify(details)}`))
    dialog.showErrorBox('程序窗口意外退出', '请重新打开程序。已保存的数据会保留。')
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
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame
      || !isAppURL(event.senderFrame.url)) throw new Error('Invalid backup request')
    return saveDailyBackup(json)
  })
  buildMenu()
  await mainWindow.loadURL(`${APP_ORIGIN}/index.html`)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show(); mainWindow.focus()
  })
  app.whenReady().then(createWindow).catch((error) => {
    logError(error)
    dialog.showErrorBox('无法启动历史地图标记系统', error.message)
    app.quit()
  })
  app.on('window-all-closed', () => app.quit())
}

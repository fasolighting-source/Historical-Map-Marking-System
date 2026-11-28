const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('historyDesktop', {
  saveDailyBackup: (json) => ipcRenderer.invoke('history:daily-backup', json),
})

ipcRenderer.on('history:export', () => {
  window.dispatchEvent(new Event('history-desktop-export'))
})

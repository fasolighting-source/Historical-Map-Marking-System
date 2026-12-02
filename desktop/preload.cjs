const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('historyDesktop', {
  saveDailyBackup: (json) => ipcRenderer.invoke('history:daily-backup', json),
  fullBackup: () => ipcRenderer.invoke('history:full-backup'),
  fullRestore: () => ipcRenderer.invoke('history:full-restore'),
  storageInfo: () => ipcRenderer.invoke('history:storage-info'),
  completeRestore: () => ipcRenderer.invoke('history:restore-ready'),
  failRestore: (reason) => ipcRenderer.invoke('history:restore-failed', String(reason)),
})

ipcRenderer.on('history:export', () => {
  window.dispatchEvent(new Event('history-desktop-export'))
})

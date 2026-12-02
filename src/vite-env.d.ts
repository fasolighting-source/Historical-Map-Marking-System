/// <reference types="vite/client" />

interface Window {
  historyDesktop?: {
    saveDailyBackup(json: string): Promise<{ created: boolean }>
    fullBackup(): Promise<{ cancelled: boolean; scheduled?: boolean }>
    fullRestore(): Promise<{ cancelled: boolean; scheduled?: boolean }>
    storageInfo(): Promise<{ version: string; dataDirectory: string; backupDirectory: string; pendingRestore: boolean }>
    completeRestore(): Promise<{ restored: boolean }>
    failRestore(reason: string): Promise<void>
  }
}

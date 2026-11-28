/// <reference types="vite/client" />

interface Window {
  historyDesktop?: {
    saveDailyBackup(json: string): Promise<{ created: boolean }>
  }
}

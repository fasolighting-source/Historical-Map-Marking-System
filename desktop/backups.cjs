const fs = require('node:fs/promises')
const path = require('node:path')

function validateBackup(json) {
  if (typeof json !== 'string') throw new Error('备份内容必须为 JSON 文本')
  const data = JSON.parse(json)
  if (!data || data.app !== 'historical-map' || (data.version !== 2 && !([3, 4].includes(data.version) && data.scope === 'all' && Array.isArray(data.notebooks) && data.notebooks.length))
      || !Array.isArray(data.events) || !Array.isArray(data.annotations)) {
    throw new Error('备份内容不是有效的历史地图数据')
  }
}

function localDay(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function createBackupWriter(directory) {
  let queue = Promise.resolve()
  return (json, now = new Date()) => {
    // Serialize focus/interval/React StrictMode requests to prevent races.
    const operation = queue.then(async () => {
      validateBackup(json)
      await fs.mkdir(directory, { recursive: true })
      const filename = `history-auto-${localDay(now)}.json`
      const destination = path.join(directory, filename)
      try {
        await fs.access(destination)
        return { created: false }
      } catch (error) { if (error.code !== 'ENOENT') throw error }
      const temporary = destination + '.tmp'
      await fs.writeFile(temporary, json, { encoding: 'utf8', flag: 'w' })
      await fs.rename(temporary, destination)
      const snapshots = (await fs.readdir(directory)).filter((name) => /^history-auto-\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort()
      for (const expired of snapshots.slice(0, -7)) await fs.unlink(path.join(directory, expired))
      return { created: true }
    })
    queue = operation.catch(() => {})
    return operation
  }
}

module.exports = { createBackupWriter }

const fs = require('node:fs/promises')
const path = require('node:path')

// Runs before NSIS archives the app, so an accidentally reused staging profile
// fails the build rather than becoming part of a distributed installer.
module.exports = async function verifyPackage({ appOutDir }) {
  const entries = await fs.readdir(appOutDir)
  for (const name of entries.filter(name => ['data', '.dev-data', '.data.instance-lock'].includes(name.toLowerCase()) || /^\.(history-full-|data\.full-)/i.test(name))) {
    try {
      await fs.lstat(path.join(appOutDir, name))
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    throw new Error(`发行构建目录包含用户数据，已停止打包：${path.join(appOutDir, name)}`)
  }
}

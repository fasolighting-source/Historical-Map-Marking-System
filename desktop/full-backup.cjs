const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const { PROFILE_ENTRIES, STORAGE_MARKER, profileManifest } = require('./storage.cjs')

const ENTRIES = [...PROFILE_ENTRIES, STORAGE_MARKER]
const PREFIX = '.history-full-'
const MANIFEST = 'backup-manifest.json'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
function contains(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
}
function ordinary(filename, directory) {
  const info = fs.lstatSync(filename)
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile())) throw new Error('数据路径必须是普通文件或文件夹：' + filename)
}
function journalPath(profile) { return path.join(path.dirname(profile), '.' + path.basename(profile) + '.full-restore.json') }
function instanceDirectory(profile) { return path.join(path.dirname(path.resolve(profile)), '.' + path.basename(profile) + '.instance-lock') }
function prepareInstanceDirectory(profile) {
  const directory = instanceDirectory(profile)
  fs.mkdirSync(directory, { recursive: true })
  ordinary(directory, true)
  return directory
}
async function writeJSON(filename, value) {
  const temporary = filename + '.tmp-' + randomUUID()
  const handle = await fsp.open(temporary, 'wx')
  try { await handle.writeFile(JSON.stringify(value)); await handle.sync() } finally { await handle.close() }
  await fsp.rename(temporary, filename)
}
async function readJSON(filename) { return JSON.parse(await fsp.readFile(filename, 'utf8')) }
async function makeTask(profile) {
  ordinary(profile, true)
  return fsp.mkdtemp(path.join(path.dirname(path.resolve(profile)), PREFIX))
}
function validateTask(profile, task) {
  const parent = path.dirname(path.resolve(profile))
  if (path.dirname(path.resolve(task)) !== parent || !/^\.history-full-[\w-]+$/.test(path.basename(task))) throw new Error('完整备份临时目录无效')
  ordinary(task, true)
  if (fs.realpathSync(path.dirname(task)) !== fs.realpathSync(parent)) throw new Error('完整备份目录超出预期位置')
}
async function removeTask(profile, task) {
  validateTask(profile, task)
  await fsp.rm(task, { recursive: true, force: true })
}

// Windows supplies .NET ZipArchive. Values are passed as JSON in the child
// environment; neither filenames nor user content become PowerShell source.
const ZIP_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
  Add-Type -AssemblyName System.IO.Compression
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $job = $env:HISTORY_MAP_ZIP_TASK | ConvertFrom-Json
  if ($job.mode -eq 'create') {
    [System.IO.Compression.ZipFile]::CreateFromDirectory($job.source, $job.destination, [System.IO.Compression.CompressionLevel]::Optimal, $false, [System.Text.Encoding]::UTF8)
  } elseif ($job.mode -eq 'extract') {
    $archive = [System.IO.Compression.ZipFile]::OpenRead($job.source)
    try {
      $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
      if ($archive.Entries.Count -gt 100000) { throw '压缩包文件数量过多' }
      $total = [long]0
      foreach ($entry in $archive.Entries) {
        $name = $entry.FullName.Replace('\\', '/')
        if ([string]::IsNullOrWhiteSpace($name) -or $name.StartsWith('/') -or $name -match '[:\\x00-\\x1f]' -or ($name.Split('/') -contains '..') -or ($name.Split('/') -contains '.') -or -not $seen.Add($name.TrimEnd('/'))) { throw '压缩包含无效或重复路径' }
        $unixType = ($entry.ExternalAttributes -shr 16) -band 61440
        if ($unixType -eq 40960 -or ($entry.ExternalAttributes -band 1024) -ne 0) { throw '压缩包不能包含链接' }
        if ($name -ne 'backup-manifest.json' -and -not $name.StartsWith('data/')) { throw '压缩包目录不受支持' }
        $total += $entry.Length
        if ($entry.Length -gt 21474836480 -or $total -gt 21474836480) { throw '压缩包解压大小超过 20 GiB' }
        $target = [IO.Path]::GetFullPath([IO.Path]::Combine($job.destination, $name))
        $root = [IO.Path]::GetFullPath($job.destination).TrimEnd('\\') + '\\'
        if (-not $target.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { throw '压缩包路径越界' }
        if ($name.EndsWith('/')) { [IO.Directory]::CreateDirectory($target) | Out-Null; continue }
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
        $inputStream = $entry.Open()
        $outputStream = New-Object IO.FileStream($target, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
        try {
          $buffer = New-Object byte[] 65536
          $actual = [long]0
          while (($read = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $actual += $read
            if ($actual -gt $entry.Length) { throw '压缩包文件长度不一致' }
            $outputStream.Write($buffer, 0, $read)
          }
          if ($actual -ne $entry.Length) { throw '压缩包文件不完整' }
          $outputStream.Flush($true)
        } finally { $outputStream.Dispose(); $inputStream.Dispose() }
      }
    } finally { $archive.Dispose() }
  } else { throw '压缩包操作无效' }
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
`
function zip(mode, source, destination) {
  return new Promise((resolve, reject) => {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ZIP_SCRIPT, 'utf16le').toString('base64')], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HISTORY_MAP_ZIP_TASK: JSON.stringify({ mode, source, destination }) },
    })
    let errors = ''
    child.stderr.on('data', bytes => { if (errors.length < 10000) errors += bytes.toString('utf8') })
    child.stdout.resume()
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolve() : reject(new Error('ZIP 操作失败：' + errors.trim())))
  })
}
async function manifestFor(directory, entries) {
  return (await profileManifest(directory, entries)).map(entry => ({ ...entry, path: entry.path.split(path.sep).join('/') }))
}
function compareVersion(left, right) {
  const a = left.split('.').map(Number), b = right.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1
  return 0
}
function validateManifest(manifest, version) {
  if (manifest?.app !== 'historical-map' || manifest.format !== 1 || !/^\d+\.\d+\.\d+$/.test(manifest.version || '')
    || !Number.isSafeInteger(manifest.databaseVersion) || manifest.databaseVersion < 1 || manifest.databaseVersion > 5
    || compareVersion(manifest.version, version) > 0 || !Array.isArray(manifest.entries) || !manifest.entries.length
    || manifest.entries.some(name => !ENTRIES.includes(name)) || new Set(manifest.entries).size !== manifest.entries.length
    || !manifest.entries.includes('IndexedDB') || !Array.isArray(manifest.files)) throw new Error('完整备份的应用、版本或文件清单不受支持')
}
async function inspectArchive(archive, task, version) {
  ordinary(archive, false)
  const extracted = path.join(task, 'extracted')
  await fsp.mkdir(extracted)
  await zip('extract', archive, extracted)
  const manifest = await readJSON(path.join(extracted, MANIFEST))
  validateManifest(manifest, version)
  const data = path.join(extracted, 'data')
  ordinary(data, true)
  const actualEntries = (await fsp.readdir(data)).sort()
  if (JSON.stringify(actualEntries) !== JSON.stringify([...manifest.entries].sort())) throw new Error('完整备份含未登记或缺失的目录')
  const actual = await manifestFor(data, manifest.entries)
  if (JSON.stringify(actual) !== JSON.stringify(manifest.files)) throw new Error('完整备份文件校验失败')
  return { manifest, data }
}
async function createArchive(profile, archive, version, task) {
  profile = path.resolve(profile); archive = path.resolve(archive)
  validateTask(profile, task)
  if (contains(profile, archive) || contains(task, archive)) throw new Error('完整备份须保存到数据目录及临时目录之外')
  ordinary(profile, true)
  const entries = ENTRIES.filter(name => fs.existsSync(path.join(profile, name)))
  if (!entries.includes('IndexedDB')) throw new Error('没有可备份的事件数据库')
  const sourceManifest = await manifestFor(profile, entries)
  const payload = path.join(task, 'payload'), data = path.join(payload, 'data')
  await fsp.mkdir(data, { recursive: true })
  for (const name of entries) await fsp.cp(path.join(profile, name), path.join(data, name), { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
  const copied = await manifestFor(data, entries)
  if (JSON.stringify(copied) !== JSON.stringify(sourceManifest) || JSON.stringify(await manifestFor(profile, entries)) !== JSON.stringify(sourceManifest)) throw new Error('备份期间数据发生变化，未生成备份')
  await writeJSON(path.join(payload, MANIFEST), { app: 'historical-map', format: 1, version, databaseVersion: 5, createdAt: new Date().toISOString(), entries, files: copied })
  const temporary = archive + '.partial-' + randomUUID()
  try {
    await zip('create', payload, temporary)
    await inspectArchive(temporary, task, version)
    await fsp.rename(temporary, archive)
  } finally { await fsp.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error }) }
  return archive
}
function validateJournal(profile, journal) {
  if (journal?.format !== 1 || path.resolve(journal.profile || '') !== path.resolve(profile) || !['prepared', 'old-moved', 'installed', 'booting'].includes(journal.state)) throw new Error('完整恢复记录无效')
  validateTask(profile, journal.task)
  if (journal.rollback !== path.join(journal.task, 'previous-data') || journal.data !== path.join(journal.task, 'extracted', 'data')) throw new Error('完整恢复记录路径无效')
}
async function installRestoredProfile(profile, task) {
  validateTask(profile, task)
  const journal = { format: 1, profile: path.resolve(profile), task, rollback: path.join(task, 'previous-data'), data: path.join(task, 'extracted', 'data'), state: 'prepared' }
  ordinary(profile, true); ordinary(journal.data, true)
  const filename = journalPath(profile)
  if (fs.existsSync(filename)) throw new Error('已有尚未完成的完整恢复，请重新启动处理')
  await writeJSON(filename, journal)
  await fsp.rename(profile, journal.rollback)
  journal.state = 'old-moved'; await writeJSON(filename, journal)
  await fsp.rename(journal.data, profile)
  journal.state = 'installed'; await writeJSON(filename, journal)
}
async function rollbackRestore(profile) {
  const filename = journalPath(profile)
  if (!fs.existsSync(filename)) return false
  const journal = await readJSON(filename)
  validateJournal(profile, journal)
  if (fs.existsSync(journal.rollback)) {
    ordinary(journal.rollback, true)
    if (fs.existsSync(profile)) {
      ordinary(profile, true)
      const failed = path.join(journal.task, 'failed-data-' + randomUUID())
      await fsp.rename(profile, failed)
    }
    await fsp.rename(journal.rollback, profile)
  } else if (journal.state !== 'prepared') throw new Error('原数据回退目录缺失，已停止启动，请保留数据目录')
  await fsp.unlink(filename)
  // Preserve failed data and job history for diagnosis; never discard either
  // database automatically during recovery.
  return true
}
async function prepareRestoreStartup(profile) {
  const filename = journalPath(profile)
  if (!fs.existsSync(filename)) return { pending: false }
  const journal = await readJSON(filename)
  validateJournal(profile, journal)
  if (journal.state !== 'installed') return { pending: false, rolledBack: await rollbackRestore(profile) }
  journal.state = 'booting'; await writeJSON(filename, journal)
  return { pending: true }
}
async function acknowledgeRestore(profile) {
  const filename = journalPath(profile)
  if (!fs.existsSync(filename)) return { restored: false }
  const journal = await readJSON(filename)
  validateJournal(profile, journal)
  if (journal.state !== 'booting') throw new Error('完整恢复尚未进入验证阶段')
  await fsp.unlink(filename)
  return { restored: true, rollbackDirectory: journal.rollback }
}

module.exports = { ENTRIES, PREFIX, contains, ordinary, journalPath, instanceDirectory, prepareInstanceDirectory, writeJSON, readJSON, makeTask, validateTask, removeTask,
  zip, manifestFor, validateManifest, inspectArchive, createArchive, installRestoredProfile,
  rollbackRestore, prepareRestoreStartup, acknowledgeRestore, pause }

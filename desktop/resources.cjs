const { open, stat } = require('node:fs/promises')
const path = require('node:path')
const { Readable } = require('node:stream')

const APP_ORIGIN = 'history://app'
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.pmtiles': 'application/octet-stream',
}
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'none'"

function isAppURL(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'history:' && url.host === 'app' && !url.username && !url.password
  } catch { return false }
}

function parseRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value)
  if (!match || (!match[1] && !match[2]) || size === 0) return null
  let start, end
  if (!match[1]) {
    const suffix = Number(match[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) return null
  return { start, end }
}

// A standard, secure local protocol avoids a localhost server and keeps the
// IndexedDB origin stable across installations, upgrades and directory moves.
async function createAssetResponse(request, { webRoot, mapPath }) {
  if (!isAppURL(request.url)) return new Response('Forbidden', { status: 403 })
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } })
  }
  let pathname
  try { pathname = decodeURIComponent(new URL(request.url).pathname) }
  catch { return new Response('Bad path', { status: 400 }) }
  if (pathname.includes('\\') || pathname.includes('\0') || pathname.split('/').some((part) => part === '..' || part === '.')) {
    return new Response('Forbidden', { status: 403 })
  }
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '')
  // Only built web assets and the map are public; desktop code is never served.
  if (relative !== 'index.html' && relative !== 'world_z8.pmtiles' && !relative.startsWith('assets/')) {
    return new Response('Not found', { status: 404 })
  }
  const filename = relative === 'world_z8.pmtiles' ? mapPath : path.resolve(webRoot, relative)
  if (relative !== 'world_z8.pmtiles' && !filename.startsWith(path.resolve(webRoot) + path.sep)) {
    return new Response('Forbidden', { status: 403 })
  }
  let info
  try { info = await stat(filename) }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return new Response('Not found', { status: 404 })
    throw error
  }
  if (!info.isFile()) return new Response('Not found', { status: 404 })
  const headers = {
    'Content-Type': CONTENT_TYPES[path.extname(filename)] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': CSP,
    ETag: `"${info.size}-${Math.trunc(info.mtimeMs)}"`,
  }
  const rangeHeader = request.headers.get('range')
  const range = rangeHeader ? parseRange(rangeHeader, info.size) : undefined
  if (rangeHeader && !range) {
    return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${info.size}` } })
  }
  const start = range?.start ?? 0
  const end = range?.end ?? info.size - 1
  headers['Content-Length'] = String(range ? end - start + 1 : info.size)
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`
  const status = range ? 206 : 200
  if (request.method === 'HEAD' || info.size === 0) return new Response(null, { status, headers })
  // Stream only the requested bytes, including for the 556 MB PMTiles file.
  const handle = await open(filename, 'r')
  return new Response(Readable.toWeb(handle.createReadStream({ start, end, autoClose: true })), { status, headers })
}

module.exports = { APP_ORIGIN, isAppURL, parseRange, createAssetResponse }

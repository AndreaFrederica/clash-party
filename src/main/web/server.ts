import { randomBytes, scryptSync, timingSafeEqual } from 'crypto'
import fs, { promises as fsp } from 'fs'
import http, { type IncomingMessage, type ServerResponse } from 'http'
import path from 'path'
import { app, ipcMain } from 'electron'
import WebSocket, { WebSocketServer } from 'ws'
import { dataDir } from '../utils/dirs'
import { invokeWebHandler } from '../utils/ipc'
import { createLogger } from '../utils/logger'
import { WEB_SHIM_SOURCE } from './shim'

const logger = createLogger('WebMode')
const SESSION_COOKIE = 'cp_web_session'
const SESSION_TTL = 12 * 60 * 60 * 1000
const MAX_BODY = 1024 * 1024
let server: http.Server | null = null
let wss: WebSocketServer | null = null
let eventForwarder:
  ((event: Electron.IpcMainEvent, channel: string, args: unknown[]) => void) | null = null
const clients = new Set<WebSocket>()
const sessions = new Map<string, { username: string; csrf: string; expires: number }>()
const loginFailures = new Map<string, { count: number; resetAt: number }>()
let auth: { username: string; salt: string; hash: string }

class WebHttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

const envFlag = (...names: string[]): boolean => names.some((name) => process.env[name] === '1')
const trustProxy = (): boolean => envFlag('CLASH_PARTY_WEB_TRUST_PROXY', 'PARTY_WEB_TRUST_PROXY')
const cookieSecure = (): boolean =>
  envFlag('CLASH_PARTY_WEB_COOKIE_SECURE', 'PARTY_WEB_COOKIE_SECURE')
const webHost = (): string =>
  process.env.CLASH_PARTY_WEB_HOST || process.env.PARTY_WEB_HOST || '127.0.0.1'
const webPort = (): number =>
  Number(process.env.CLASH_PARTY_WEB_PORT || process.env.PARTY_WEB_PORT || 8790)
const authFile = (): string => path.join(dataDir(), 'web-mode-auth.json')

const randomToken = (): string => randomBytes(32).toString('base64url')
const hashPassword = (password: string, salt: string): string =>
  scryptSync(password, salt, 64).toString('hex')
const safeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

async function prepareAuth(): Promise<void> {
  let stored: { username?: string; salt?: string; hash?: string } | null = null
  try {
    stored = JSON.parse(await fsp.readFile(authFile(), 'utf8'))
  } catch {
    stored = null
  }
  if (!stored || envFlag('CLASH_PARTY_WEB_RESET_PASSWORD', 'PARTY_WEB_RESET_PASSWORD')) {
    const password =
      process.env.CLASH_PARTY_WEB_PASSWORD || process.env.PARTY_WEB_ADMIN_PASSWORD || ''
    if (password.length < 12) {
      throw new Error(
        'Web 模式首次启动需要在环境变量 PARTY_WEB_ADMIN_PASSWORD（或 CLASH_PARTY_WEB_PASSWORD）设置至少 12 位密码。'
      )
    }
    const salt = randomBytes(16).toString('hex')
    stored = {
      username:
        process.env.CLASH_PARTY_WEB_USERNAME || process.env.PARTY_WEB_ADMIN_USERNAME || 'admin',
      salt,
      hash: hashPassword(password, salt)
    }
    await fsp.writeFile(authFile(), `${JSON.stringify(stored)}\n`, { mode: 0o600 })
    logger.info('Web 模式管理员凭据已初始化')
  }
  auth = {
    username: stored.username || 'admin',
    salt: stored.salt || '',
    hash: stored.hash || ''
  }
}

function parseCookies(header = ''): Record<string, string> {
  const result: Record<string, string> = {}
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index > 0)
      result[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim())
  }
  return result
}

function getSession(
  req: IncomingMessage
): { username: string; csrf: string; expires: number } | null {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE]
  if (!token) return null
  const session = sessions.get(token)
  if (!session) return null
  if (session.expires < Date.now()) {
    sessions.delete(token)
    return null
  }
  session.expires = Date.now() + SESSION_TTL
  return session
}

function setCookie(req: IncomingMessage, token: string, maxAge: number): string {
  const secure = cookieSecure() || (trustProxy() && req.headers['x-forwarded-proto'] === 'https')
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`
}

function checkOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  const proto = trustProxy() ? req.headers['x-forwarded-proto'] || 'http' : 'http'
  const host = (trustProxy() ? req.headers['x-forwarded-host'] : undefined) || req.headers.host
  return origin === `${proto}://${host}`
}

function clientIp(req: IncomingMessage): string {
  return trustProxy()
    ? String(req.headers['x-forwarded-for'] || '')
        .split(',')[0]
        .trim() ||
        req.socket.remoteAddress ||
        'unknown'
    : req.socket.remoteAddress || 'unknown'
}

function baseHeaders(contentType: string): Record<string, string> {
  return {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
  }
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    ...baseHeaders('application/json; charset=utf-8'),
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  })
  res.end(body)
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new WebHttpError(413, '请求体过大')
    chunks.push(Buffer.from(chunk))
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad')
    return parsed as Record<string, unknown>
  } catch {
    throw new WebHttpError(400, 'JSON 请求体格式错误')
  }
}

function requireSession(
  req: IncomingMessage,
  write = false
): { username: string; csrf: string; expires: number } {
  const session = getSession(req)
  if (!session) throw new WebHttpError(401, '未登录或会话已过期')
  if (write) {
    if (!checkOrigin(req)) throw new WebHttpError(403, 'Origin 校验失败')
    const csrf = req.headers['x-csrf-token']
    if (typeof csrf !== 'string' || !safeEqual(csrf, session.csrf)) {
      throw new WebHttpError(403, 'CSRF token 无效')
    }
  }
  return session
}

const loginPage = String.raw`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Clash Party 登录</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(circle at 20% -10%,#122541,#0b0d10 40%);color:#edf2f7;font-family:Inter,"Segoe UI","Microsoft YaHei",sans-serif}
form{width:min(380px,calc(100vw - 32px));padding:30px;border:1px solid #29313c;border-radius:18px;background:#14181df2;box-shadow:0 30px 80px #000a;display:flex;flex-direction:column;gap:14px}
.mark{width:48px;height:48px;display:grid;place-items:center;border-radius:14px;font-weight:800;background:linear-gradient(135deg,#3b82f6,#06b6d4)}
h1{margin:0;font-size:25px}p{margin:0;color:#8f9bab;font-size:13px}
label{display:flex;flex-direction:column;gap:6px;color:#cbd5e1;font-size:13px}
input{padding:10px;border-radius:8px;border:1px solid #29313c;background:#0f1318;color:#edf2f7;font:inherit}
button{margin-top:5px;padding:11px;border:0;border-radius:9px;background:linear-gradient(135deg,#2563eb,#0891b2);color:#fff;font-weight:700;font-size:15px;cursor:pointer}
#err{min-height:18px;color:#fca5a5;font-size:13px}
</style></head><body><form id="f"><div class="mark">CP</div><h1>Clash Party</h1><p>Web UI · 管理员登录</p>
<label>用户名<input id="u" value="admin" autocomplete="username" required></label>
<label>密码<input id="p" type="password" autocomplete="current-password" required></label>
<div id="err"></div><button id="b" type="submit">登录</button>
<p>首次密码由 PARTY_WEB_ADMIN_PASSWORD 设置；登录后可访问完整 Web UI。</p></form>
<script>
document.getElementById('f').addEventListener('submit',async function(e){e.preventDefault();var b=document.getElementById('b');var err=document.getElementById('err');b.disabled=true;err.textContent='';try{var r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({username:document.getElementById('u').value,password:document.getElementById('p').value})});var j=await r.json();if(!r.ok)throw new Error(j.error||('HTTP '+r.status));location.reload()}catch(x){err.textContent=x.message;b.disabled=false}})
</script></body></html>`

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8'
}

function loginResponse(res: ServerResponse): void {
  res.writeHead(200, {
    ...baseHeaders('text/html; charset=utf-8'),
    'Content-Security-Policy':
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'Cache-Control': 'no-store'
  })
  res.end(loginPage)
}

async function serveRenderer(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD')
    throw new WebHttpError(405, 'Method not allowed')
  const session = getSession(req)
  if (!session) {
    if (url.pathname === '/' || url.pathname === '/index.html') return loginResponse(res)
    throw new WebHttpError(401, '未登录')
  }
  if (url.pathname === '/web-shim.js') {
    const shim = WEB_SHIM_SOURCE.replace('__PLATFORM__', JSON.stringify(process.platform))
    res.writeHead(200, {
      ...baseHeaders('text/javascript; charset=utf-8'),
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(shim)
    })
    res.end(shim)
    return
  }
  const rendererRoot = path.join(app.getAppPath(), 'out', 'renderer')
  const requested = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)
  const file = path.resolve(rendererRoot, `.${requested}`)
  if (!(file === rendererRoot || file.startsWith(`${rendererRoot}${path.sep}`))) {
    throw new WebHttpError(404, 'Not found')
  }
  let stat: fs.Stats
  try {
    stat = await fsp.stat(file)
  } catch {
    throw new WebHttpError(404, 'Not found')
  }
  if (!stat.isFile()) throw new WebHttpError(404, 'Not found')
  const ext = path.extname(file).toLowerCase()
  const contentType = MIME[ext] || 'application/octet-stream'
  if (requested === '/index.html') {
    let html = await fsp.readFile(file, 'utf8')
    html = html.replace(
      '<script type="module"',
      '<script src="/web-shim.js"></script>\n    <script type="module"'
    )
    html = html.replace(
      'frame-src http://127.0.0.1:*;',
      "frame-src http://127.0.0.1:*; connect-src 'self' ws: wss:; worker-src 'self' blob:;"
    )
    res.writeHead(200, {
      ...baseHeaders(contentType),
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(html)
    })
    res.end(html)
    return
  }
  res.writeHead(200, {
    ...baseHeaders(contentType),
    'Cache-Control': requested.includes('/assets/') ? 'public, max-age=3600' : 'no-cache',
    'Content-Length': stat.size
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  fs.createReadStream(file).pipe(res)
}

async function handleHttpApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const route = `${req.method} ${url.pathname}`
  if (route === 'GET /api/health') return sendJson(res, 200, { ok: true, mode: 'electron-web' })
  if (route === 'POST /api/login') {
    if (!checkOrigin(req)) throw new WebHttpError(403, 'Origin 校验失败')
    const ip = clientIp(req)
    const failures = loginFailures.get(ip)
    if (failures && failures.resetAt > Date.now() && failures.count >= 8) {
      throw new WebHttpError(429, '登录失败次数过多，请稍后重试')
    }
    const body = await readJson(req)
    const supplied = hashPassword(String(body.password || ''), auth.salt)
    if (String(body.username || '') !== auth.username || !safeEqual(supplied, auth.hash)) {
      const next =
        failures && failures.resetAt > Date.now()
          ? failures
          : { count: 0, resetAt: Date.now() + 15 * 60 * 1000 }
      next.count++
      loginFailures.set(ip, next)
      await new Promise((resolve) => setTimeout(resolve, 300))
      throw new WebHttpError(401, '用户名或密码错误')
    }
    loginFailures.delete(ip)
    for (const [token, item] of sessions) if (item.expires < Date.now()) sessions.delete(token)
    const token = randomToken()
    const session = {
      username: auth.username,
      csrf: randomToken(),
      expires: Date.now() + SESSION_TTL
    }
    sessions.set(token, session)
    res.setHeader('Set-Cookie', setCookie(req, token, Math.floor(SESSION_TTL / 1000)))
    return sendJson(res, 200, {
      authenticated: true,
      username: session.username,
      csrfToken: session.csrf
    })
  }
  if (route === 'GET /api/session') {
    const session = requireSession(req)
    return sendJson(res, 200, {
      authenticated: true,
      username: session.username,
      csrfToken: session.csrf
    })
  }
  if (route === 'POST /api/logout') {
    requireSession(req, true)
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE]
    if (token) sessions.delete(token)
    res.setHeader('Set-Cookie', setCookie(req, '', 0))
    return sendJson(res, 200, { ok: true })
  }
  throw new WebHttpError(404, 'API 不存在')
}

function forwardEvent(channel: string, args: unknown[]): void {
  const text = JSON.stringify({ type: 'event', channel, args })
  for (const client of clients) {
    if (client.readyState !== WebSocket.OPEN) continue
    if (client.bufferedAmount > 1024 * 1024) continue
    client.send(text)
  }
}

async function handleSocket(
  socket: WebSocket,
  session: { username: string; csrf: string; expires: number }
): Promise<void> {
  socket.on('close', () => clients.delete(socket))
  socket.on('error', () => clients.delete(socket))
  socket.on('message', async (raw) => {
    let message: {
      type?: string
      id?: number
      channel?: string
      args?: unknown[]
      csrf?: string
    }
    try {
      message = JSON.parse(raw.toString()) as typeof message
    } catch {
      return
    }
    if (!message || message.type !== 'invoke' || typeof message.id !== 'number') return
    if (typeof message.channel !== 'string') return
    if (!message.csrf || !safeEqual(message.csrf, session.csrf)) {
      socket.send(
        JSON.stringify({ type: 'result', id: message.id, ok: false, error: 'CSRF token 无效' })
      )
      return
    }
    try {
      const value = await invokeWebHandler(
        message.channel,
        Array.isArray(message.args) ? message.args : []
      )
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({
            type: 'result',
            id: message.id,
            ok: true,
            value: value === undefined ? null : value
          })
        )
      }
    } catch (error) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({
            type: 'result',
            id: message.id,
            ok: false,
            error: `${message.channel}: ${error instanceof Error ? error.message : String(error)}`
          })
        )
      }
    }
  })
}

export function isWebMode(): boolean {
  return process.env.CLASH_PARTY_WEB_MODE === '1'
}

export async function startWebServer(): Promise<void> {
  if (server) return
  await prepareAuth()
  const rendererHandler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
      if (url.pathname === '/api/health' || url.pathname.startsWith('/api/')) {
        await handleHttpApi(req, res, url)
      } else {
        await serveRenderer(req, res, url)
      }
    } catch (error) {
      if (res.headersSent) {
        res.end()
        return
      }
      const status = error instanceof WebHttpError ? error.status : 500
      const message = error instanceof Error ? error.message : String(error)
      if (status >= 500) logger.warn('Web request failed', message)
      sendJson(res, status, { error: message })
    }
  }
  server = http.createServer((req, res) => void rendererHandler(req, res))
  wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
      if (url.pathname !== '/ws' || !checkOrigin(req) || !getSession(req)) {
        socket.destroy()
        return
      }
      const session = getSession(req)
      if (!session) {
        socket.destroy()
        return
      }
      wss?.handleUpgrade(req, socket, head, (ws) => {
        void handleSocket(ws, session)
      })
    } catch {
      socket.destroy()
    }
  })
  eventForwarder = (_event, channel, args) => forwardEvent(channel, args)
  ipcMain.on('web-bridge-event', eventForwarder)
  await new Promise<void>((resolve, reject) => {
    server?.once('error', reject)
    server?.listen(webPort(), webHost(), resolve)
  })
  logger.info(`完整 Web UI 模式已监听 http://${webHost()}:${webPort()}`)
}

export async function stopWebServer(): Promise<void> {
  if (eventForwarder) ipcMain.removeListener('web-bridge-event', eventForwarder)
  eventForwarder = null
  for (const client of clients) client.terminate()
  clients.clear()
  wss?.close()
  wss = null
  if (server) {
    const current = server
    server = null
    await new Promise<void>((resolve) => current.close(() => resolve()))
  }
}

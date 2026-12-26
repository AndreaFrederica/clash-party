import { randomUUID } from 'crypto'
import { promises as fsp } from 'fs'
import { isIP } from 'net'
import path from 'path'
import { dataDir } from '../utils/dirs'
import { createLogger } from '../utils/logger'
import type { IManagedListener, ManagedListenerType } from '../../shared/listeners'

const logger = createLogger('Listeners')
const configPath = (): string => path.join(dataDir(), 'listeners.json')
const TYPES: ManagedListenerType[] = ['mixed', 'http', 'socks']

function normalizeListener(raw: IManagedListener, index: number): IManagedListener {
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : randomUUID(),
    name: typeof raw.name === 'string' ? raw.name.trim() : `listener-${index + 1}`,
    enabled: raw.enabled !== false,
    type: TYPES.includes(raw.type) ? raw.type : 'mixed',
    listen: typeof raw.listen === 'string' && raw.listen.trim() ? raw.listen.trim() : '127.0.0.1',
    port: Number(raw.port),
    proxy: typeof raw.proxy === 'string' ? raw.proxy.trim() : '',
    username: typeof raw.username === 'string' ? raw.username : '',
    password: typeof raw.password === 'string' ? raw.password : '',
    udp: raw.udp !== false
  }
}

function validateListeners(listeners: IManagedListener[]): void {
  const names = new Set<string>()
  const ports = new Set<number>()
  for (const listener of listeners) {
    if (!listener.enabled) continue
    if (!listener.name || !/^[a-zA-Z0-9][a-zA-Z0-9_. -]*$/.test(listener.name)) {
      throw new Error(`监听器名称无效：${listener.name || '(空)'}`)
    }
    if (names.has(listener.name)) throw new Error(`监听器名称重复：${listener.name}`)
    names.add(listener.name)
    if (!isIP(listener.listen)) throw new Error(`${listener.name}: 监听地址必须是 IP 地址`)
    if (!Number.isInteger(listener.port) || listener.port < 1 || listener.port > 65535) {
      throw new Error(`${listener.name}: 端口必须在 1–65535 之间`)
    }
    if (ports.has(listener.port)) throw new Error(`监听端口重复：${listener.port}`)
    ports.add(listener.port)
    if (!listener.proxy) throw new Error(`${listener.name}: 必须选择出口代理组或节点`)
    if (Boolean(listener.username) !== Boolean(listener.password)) {
      throw new Error(`${listener.name}: 用户名和密码必须同时填写或同时留空`)
    }
  }
}

export async function getManagedListeners(): Promise<IManagedListener[]> {
  try {
    const raw = JSON.parse(await fsp.readFile(configPath(), 'utf8')) as unknown
    if (!Array.isArray(raw)) return []
    return raw.map((item, index) => normalizeListener(item as IManagedListener, index))
  } catch {
    return []
  }
}

export async function saveManagedListeners(
  listeners: IManagedListener[]
): Promise<IManagedListener[]> {
  const normalized = listeners.map((listener, index) => normalizeListener(listener, index))
  validateListeners(normalized)
  await fsp.mkdir(path.dirname(configPath()), { recursive: true })
  await fsp.writeFile(configPath(), `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')
  return normalized
}

/**
 * Merge managed standard HTTP/SOCKS inbound listeners into the generated
 * runtime config. Each listener pins `proxy` to a Mihomo node or group.
 */
export async function applyManagedListenersToMihomoConfig(profile: IMihomoConfig): Promise<void> {
  const listeners = (await getManagedListeners()).filter((listener) => listener.enabled)
  if (listeners.length === 0) return
  const profileRecord = profile as unknown as Record<string, unknown>
  const names = new Set<string>(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS'])
  for (const collectionName of ['proxies', 'proxy-groups']) {
    const collection = profileRecord[collectionName]
    if (!Array.isArray(collection)) continue
    for (const item of collection) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as { name?: unknown }).name === 'string'
      ) {
        names.add((item as { name: string }).name)
      }
    }
  }
  const valid = listeners.filter((listener) => {
    if (names.has(listener.proxy)) return true
    logger.warn(`Listener ${listener.name} skipped: unknown proxy target ${listener.proxy}`)
    return false
  })
  if (valid.length === 0) return
  const managedNames = new Set(valid.map((listener) => listener.name))
  const managedPorts = new Set(valid.map((listener) => listener.port))
  const existing = Array.isArray(profileRecord.listeners)
    ? (profileRecord.listeners as Array<Record<string, unknown>>)
    : []
  const preserved = existing.filter((item) => {
    const name = typeof item?.name === 'string' ? item.name : ''
    const port = Number(item?.port)
    return !managedNames.has(name) && !managedPorts.has(port)
  })
  const generated = valid.map((listener) => {
    const item: Record<string, unknown> = {
      name: listener.name,
      type: listener.type,
      listen: listener.listen,
      port: listener.port,
      proxy: listener.proxy
    }
    if (listener.type !== 'http') item.udp = listener.udp
    if (listener.username && listener.password) {
      item.users = [{ username: listener.username, password: listener.password }]
    }
    return item
  })
  profileRecord.listeners = [...preserved, ...generated]
}

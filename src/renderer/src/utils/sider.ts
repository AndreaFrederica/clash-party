import { DEFAULT_SIDER_ORDER } from '../../../shared/appConfig'

export const SIDER_CARD_KEYS: SiderCardKey[] = DEFAULT_SIDER_ORDER

export const SIDER_CARD_ROUTES: Record<SiderCardKey, string> = {
  sysproxy: '/sysproxy',
  tun: '/tun',
  profile: '/profiles',
  proxy: '/proxies',
  listeners: '/listeners',
  rule: '/rules',
  resource: '/resources',
  override: '/override',
  connection: '/connections',
  dnsrecord: '/dns-records',
  mihomo: '/mihomo',
  dns: '/dns',
  sniff: '/sniffer',
  log: '/logs',
  substore: '/substore',
  network: '/network',
  usage: '/traffic'
}

export function mergeSiderOrder(saved: string[] = []): SiderCardKey[] {
  const valid = saved.filter((key): key is SiderCardKey =>
    SIDER_CARD_KEYS.includes(key as SiderCardKey)
  )
  const missing = SIDER_CARD_KEYS.filter((key) => !valid.includes(key))
  const merged = [...valid, ...missing]
  // Upgrade existing saved sidebars: place the new DNS record card directly
  // below Connections (once the user reorders it explicitly, it is in saved).
  if (!saved.includes('dnsrecord')) {
    const from = merged.indexOf('dnsrecord')
    const to = merged.indexOf('connection')
    if (from >= 0 && to >= 0) {
      merged.splice(from, 1)
      merged.splice(to + 1, 0, 'dnsrecord')
    }
  }
  if (!saved.includes('listeners')) {
    const from = merged.indexOf('listeners')
    const to = merged.indexOf('proxy')
    if (from >= 0 && to >= 0) {
      merged.splice(from, 1)
      merged.splice(to + 1, 0, 'listeners')
    }
  }
  return merged
}

export function getSiderCardRoute(card?: string): string {
  if (!card || !SIDER_CARD_KEYS.includes(card as SiderCardKey)) {
    return SIDER_CARD_ROUTES.proxy
  }
  return SIDER_CARD_ROUTES[card as SiderCardKey]
}

export function getSiderCardByPath(pathname: string): SiderCardKey | undefined {
  return SIDER_CARD_KEYS.find((key) => SIDER_CARD_ROUTES[key] === pathname)
}

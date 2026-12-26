export interface UnboundDomainRule {
  id: string
  domain: string
  /** IP, IP@port, udp://, tcp://, tls:// or https:// URL. */
  upstream: string
  enabled: boolean
}

export interface IUnboundConfig {
  enabled: boolean
  dnsMode: 'fake-ip' | 'real-ip'
  remoteDnsViaProxy: boolean
  dnsProxyGroup: string
  bootstrapPort: number
  port: number
  controlPort: number
  logQueries: boolean
  forwardHttpsPath: string
  upstreams: string[]
  connectTimeoutMs: number
  idleTimeoutMs: number
  applyToMihomo: boolean
  cacheMinTtl: number
  cacheMaxTtl: number
  cacheNegativeTtl: number
  msgCacheSizeMb: number
  rrsetCacheSizeMb: number
  prefetch: boolean
  verbosity: number
  domainRules: UnboundDomainRule[]
  nativeConfig: string
}

export interface IUnboundStatus {
  platform: string
  supported: boolean
  binaryPath: string | null
  configPath: string
  running: boolean
  pid: number | null
  lastError: string | null
  logTail: string
  bootstrapRunning?: boolean
  bootstrapPid?: number | null
}

export const DEFAULT_UNBOUND_CONFIG: IUnboundConfig = {
  enabled: false,
  dnsMode: 'fake-ip',
  remoteDnsViaProxy: false,
  dnsProxyGroup: '',
  bootstrapPort: 15354,
  port: 15353,
  controlPort: 15454,
  logQueries: true,
  forwardHttpsPath: '/dns-query',
  upstreams: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'],
  connectTimeoutMs: 5000,
  idleTimeoutMs: 30000,
  applyToMihomo: true,
  cacheMinTtl: 0,
  cacheMaxTtl: 86400,
  cacheNegativeTtl: 3600,
  msgCacheSizeMb: 64,
  rrsetCacheSizeMb: 64,
  prefetch: false,
  verbosity: 1,
  domainRules: [],
  nativeConfig: ''
}

export function normalizeUnboundConfig(raw: Partial<IUnboundConfig> | null): IUnboundConfig {
  const port = Number(raw?.port)
  const controlPort = Number(raw?.controlPort)
  const bootstrapPort = Number(raw?.bootstrapPort)
  const numberInRange = (value: unknown, fallback: number, min: number, max: number): number => {
    const number = Number(value)
    return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.floor(number))) : fallback
  }
  return {
    enabled: raw?.enabled === true,
    dnsMode: raw?.dnsMode === 'real-ip' ? 'real-ip' : 'fake-ip',
    remoteDnsViaProxy: raw?.remoteDnsViaProxy === true,
    dnsProxyGroup: typeof raw?.dnsProxyGroup === 'string' ? raw.dnsProxyGroup.trim() : '',
    bootstrapPort:
      Number.isInteger(bootstrapPort) && bootstrapPort >= 1024 && bootstrapPort <= 65535
        ? bootstrapPort
        : DEFAULT_UNBOUND_CONFIG.bootstrapPort,
    port:
      Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_UNBOUND_CONFIG.port,
    controlPort:
      Number.isInteger(controlPort) && controlPort >= 1024 && controlPort <= 65535
        ? controlPort
        : DEFAULT_UNBOUND_CONFIG.controlPort,
    logQueries: raw?.logQueries !== false,
    forwardHttpsPath:
      typeof raw?.forwardHttpsPath === 'string' && /^\/[^\s]*$/.test(raw.forwardHttpsPath)
        ? raw.forwardHttpsPath
        : DEFAULT_UNBOUND_CONFIG.forwardHttpsPath,
    upstreams: Array.isArray(raw?.upstreams)
      ? raw.upstreams.filter(
          (u): u is string => typeof u === 'string' && u.trim().startsWith('https://')
        )
      : [...DEFAULT_UNBOUND_CONFIG.upstreams],
    connectTimeoutMs:
      Number.isFinite(raw?.connectTimeoutMs) && Number(raw?.connectTimeoutMs) >= 1000
        ? Number(raw?.connectTimeoutMs)
        : DEFAULT_UNBOUND_CONFIG.connectTimeoutMs,
    idleTimeoutMs:
      Number.isFinite(raw?.idleTimeoutMs) && Number(raw?.idleTimeoutMs) >= 1000
        ? Number(raw?.idleTimeoutMs)
        : DEFAULT_UNBOUND_CONFIG.idleTimeoutMs,
    applyToMihomo: raw?.applyToMihomo !== false,
    cacheMinTtl: numberInRange(raw?.cacheMinTtl, DEFAULT_UNBOUND_CONFIG.cacheMinTtl, 0, 31536000),
    cacheMaxTtl: numberInRange(raw?.cacheMaxTtl, DEFAULT_UNBOUND_CONFIG.cacheMaxTtl, 0, 31536000),
    cacheNegativeTtl: numberInRange(
      raw?.cacheNegativeTtl,
      DEFAULT_UNBOUND_CONFIG.cacheNegativeTtl,
      0,
      31536000
    ),
    msgCacheSizeMb: numberInRange(
      raw?.msgCacheSizeMb,
      DEFAULT_UNBOUND_CONFIG.msgCacheSizeMb,
      1,
      4096
    ),
    rrsetCacheSizeMb: numberInRange(
      raw?.rrsetCacheSizeMb,
      DEFAULT_UNBOUND_CONFIG.rrsetCacheSizeMb,
      1,
      4096
    ),
    prefetch: raw?.prefetch === true,
    verbosity: numberInRange(raw?.verbosity, DEFAULT_UNBOUND_CONFIG.verbosity, 0, 5),
    domainRules: Array.isArray(raw?.domainRules)
      ? raw.domainRules
          .filter(
            (rule): rule is UnboundDomainRule =>
              !!rule &&
              typeof rule === 'object' &&
              typeof rule.domain === 'string' &&
              typeof rule.upstream === 'string'
          )
          .map((rule, index) => ({
            id: typeof rule.id === 'string' && rule.id ? rule.id : `rule-${index + 1}`,
            domain: rule.domain.trim(),
            upstream: rule.upstream.trim(),
            enabled: rule.enabled !== false
          }))
          .filter((rule) => rule.domain && rule.upstream)
      : [],
    nativeConfig: typeof raw?.nativeConfig === 'string' ? raw.nativeConfig : ''
  }
}

/**
 * Mihomo uses these values as default TLS authentication names when a DoH URL
 * is written with an IP literal.  Unbound needs an explicit IP#authname.
 */
export const DOH_AUTHNAME_BY_IP: Record<string, string> = {
  '223.5.5.5': 'dns.alidns.com',
  '223.6.6.6': 'dns.alidns.com',
  '1.1.1.1': 'cloudflare-dns.com',
  '1.0.0.1': 'cloudflare-dns.com',
  '8.8.8.8': 'dns.google',
  '8.8.4.4': 'dns.google',
  '9.9.9.9': 'dns.quad9.net',
  '149.112.112.112': 'dns.quad9.net'
}

export interface UnboundEndpoint {
  ip: string
  authName: string
  path: string
}

export interface UnboundLocalData {
  domain: string
  value: string
}

export interface UnboundResolvedRule {
  domain: string
  mode: 'udp' | 'tcp' | 'tls' | 'https'
  forwardAddrs: string[]
  path?: string
}

export interface UnboundConfigInput {
  port: number
  controlPort?: number
  controlSocket?: string
  logQueries?: boolean
  /** When set, ordinary domains are forwarded to Mihomo's Fake-IP DNS listener. */
  fakeIPUpstream?: string
  /** Domains excluded from Fake-IP; they are sent to the real DoH upstream. */
  realDomains?: string[]
  path: string
  endpoints: UnboundEndpoint[]
  bootstrapNameservers: string[]
  localData: UnboundLocalData[]
  caBundle: string
  connectTimeoutMs: number
  idleTimeoutMs: number
  cacheMinTtl?: number
  cacheMaxTtl?: number
  cacheNegativeTtl?: number
  msgCacheSizeMb?: number
  rrsetCacheSizeMb?: number
  prefetch?: boolean
  verbosity?: number
  customRules?: UnboundResolvedRule[]
  nativeConfig?: string
}

/** Quote a scalar for the Unbound configuration parser. */
export function unboundQuote(value: string): string {
  return `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n]/g, '')}"`
}

/** Generate a complete unbound.conf for a loopback DoH forwarder. */
export function buildUnboundConfig(input: UnboundConfigInput): string {
  const lines = [
    '# Generated by Clash Party. Changes are overwritten when the profile reloads.',
    'server:',
    '  interface: 127.0.0.1',
    `  port: ${input.port}`,
    ...(input.logQueries !== false ? ['  log-queries: yes', '  log-replies: yes'] : []),
    '  do-daemonize: no',
    '  username: ""',
    '  chroot: ""',
    '  pidfile: ""',
    '  logfile: ""',
    '  use-syslog: no',
    `  verbosity: ${input.verbosity ?? 1}`,
    '  access-control: 127.0.0.0/8 allow',
    `  tls-cert-bundle: ${unboundQuote(input.caBundle)}`,
    `  https-upstream-connect-timeout: ${input.connectTimeoutMs}`,
    `  https-upstream-idle-timeout: ${input.idleTimeoutMs}`,
    ...(input.cacheMinTtl !== undefined ? [`  cache-min-ttl: ${input.cacheMinTtl}`] : []),
    ...(input.cacheMaxTtl !== undefined ? [`  cache-max-ttl: ${input.cacheMaxTtl}`] : []),
    ...(input.cacheNegativeTtl !== undefined
      ? [`  cache-max-negative-ttl: ${input.cacheNegativeTtl}`]
      : []),
    ...(input.msgCacheSizeMb !== undefined ? [`  msg-cache-size: ${input.msgCacheSizeMb}m`] : []),
    ...(input.rrsetCacheSizeMb !== undefined
      ? [`  rrset-cache-size: ${input.rrsetCacheSizeMb}m`]
      : []),
    ...(input.prefetch !== undefined ? [`  prefetch: ${input.prefetch ? 'yes' : 'no'}`] : [])
  ]
  if (input.fakeIPUpstream) lines.push('  do-not-query-localhost: no')
  for (const ns of input.bootstrapNameservers) {
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ns)) {
      lines.push(`  do-not-query-localhost: no`)
      break
    }
  }
  for (const entry of input.localData) {
    if (!/^[a-zA-Z0-9._-]+$/.test(entry.domain)) continue
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(entry.value)) {
      lines.push(`  local-data: "${entry.domain}. 60 IN A ${entry.value}"`)
    } else if (/^[0-9a-fA-F:]+$/.test(entry.value) && entry.value.includes(':')) {
      lines.push(`  local-data: "${entry.domain}. 60 IN AAAA ${entry.value}"`)
    }
  }
  const endpoints = input.endpoints.filter(
    (e) => e.ip && e.authName && /^\/(?!\/)[^\s]*$/.test(e.path)
  )
  const customRules: UnboundResolvedRule[] = []
  const customDomains = new Set<string>()
  for (const rule of input.customRules ?? []) {
    const domain = rule.domain
      .trim()
      .toLowerCase()
      .replace(/^(\+\.|\*\.)/, '')
      .replace(/^\.+|\.+$/g, '')
    if (!domain || domain.includes('*') || domain.includes('/') || domain === '.') continue
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(domain) || customDomains.has(domain)) continue
    if (!rule.forwardAddrs.some((address) => /^[0-9a-fA-F:.]+(@\d+)?(#\S+)?$/.test(address)))
      continue
    customDomains.add(domain)
    customRules.push({ ...rule, domain })
  }
  if (input.fakeIPUpstream) {
    // Ordinary client DNS is answered by Mihomo's existing Fake-IP DNS
    // middleware. Unbound is the client-facing DNS front-end and decides
    // which names must get real answers.
    lines.push('', 'forward-zone:', '  name: "."', `  forward-addr: ${input.fakeIPUpstream}`)
    if (endpoints.length > 0) {
      const seen = new Set<string>()
      for (const rawDomain of input.realDomains ?? []) {
        const domain = rawDomain
          .trim()
          .toLowerCase()
          .replace(/^(\+\.|\*\.)/, '')
          .replace(/\.$/, '')
        if (!domain || domain.includes('*') || domain.includes('/')) continue
        if (customDomains.has(domain)) continue
        if (!/^[a-z0-9][a-z0-9._-]*$/.test(domain) || seen.has(domain)) continue
        seen.add(domain)
        const path = endpoints[0].path
        lines.push(
          '',
          'forward-zone:',
          `  name: ${unboundQuote(`${domain}.`)}`,
          '  forward-https-upstream: yes',
          `  forward-https-path: ${unboundQuote(path)}`
        )
        for (const ep of endpoints) lines.push(`  forward-addr: ${ep.ip}#${ep.authName}`)
      }
    }
  } else if (endpoints.length > 0) {
    const path = endpoints[0].path
    lines.push(
      '',
      'forward-zone:',
      '  name: "."',
      '  forward-https-upstream: yes',
      `  forward-https-path: ${unboundQuote(path)}`
    )
    for (const ep of endpoints) {
      lines.push(`  forward-addr: ${ep.ip}#${ep.authName}`)
    }
  }
  for (const rule of customRules) {
    lines.push('', 'forward-zone:', `  name: ${unboundQuote(`${rule.domain}.`)}`)
    if (rule.mode === 'tcp') lines.push('  forward-tcp-upstream: yes')
    if (rule.mode === 'tls') lines.push('  forward-tls-upstream: yes')
    if (rule.mode === 'https') {
      lines.push(
        '  forward-https-upstream: yes',
        `  forward-https-path: ${unboundQuote(rule.path || '/dns-query')}`
      )
    }
    for (const address of rule.forwardAddrs) lines.push(`  forward-addr: ${address}`)
  }
  if (input.controlPort) {
    lines.push(
      '',
      'remote-control:',
      '  control-enable: yes',
      ...(input.controlSocket
        ? [`  control-interface: ${unboundQuote(input.controlSocket)}`]
        : ['  control-interface: 127.0.0.1', `  control-port: ${input.controlPort}`]),
      '  control-use-cert: no'
    )
  }
  if (input.nativeConfig?.trim()) {
    lines.push(
      '',
      '# --- User supplied native Unbound configuration ---',
      input.nativeConfig.trimEnd()
    )
  }
  return `${lines.join('\n')}\n`
}

/**
 * Find DoH upstreams in a Mihomo DNS config and normalize well-known IP
 * endpoints to their TLS names. Other URL forms stay for the caller to reject.
 */
export function collectDohUpstreams(dns: Record<string, unknown> | undefined): string[] {
  if (!dns) return []
  const result: string[] = []
  const add = (value: unknown): void => {
    if (typeof value !== 'string') return
    const raw = value.trim()
    if (!raw.startsWith('https://')) return
    try {
      const url = new URL(raw)
      if (!DOH_AUTHNAME_BY_IP[url.hostname]) {
        result.push(url.toString())
        return
      }
      url.hostname = DOH_AUTHNAME_BY_IP[url.hostname]
      result.push(url.toString())
    } catch {
      // Ignore malformed entries; the caller falls back to configured values.
    }
  }
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(add)
    else add(value)
  }
  collect(dns.nameserver)
  collect(dns['proxy-server-nameserver'])
  collect(dns['direct-nameserver'])
  if (result.length === 0) collect(dns.fallback)
  return [...new Set(result)]
}

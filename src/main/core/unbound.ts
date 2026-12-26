import { execFile, spawn, type ChildProcess } from 'child_process'
import {
  existsSync,
  readFileSync,
  appendFileSync,
  mkdirSync,
  writeFileSync,
  promises as fsp
} from 'fs'
import { isIP } from 'net'
import path from 'path'
import { promisify } from 'util'
import { randomBytes } from 'crypto'
import { app } from 'electron'
import { dataDir, resourcesDir } from '../utils/dirs'
import {
  buildUnboundConfig,
  collectDohUpstreams,
  DEFAULT_UNBOUND_CONFIG,
  DOH_AUTHNAME_BY_IP,
  normalizeUnboundConfig,
  type IUnboundConfig,
  type IUnboundStatus,
  type UnboundDomainRule,
  type UnboundEndpoint,
  type UnboundLocalData,
  type UnboundResolvedRule
} from '../../shared/unbound'

const linux = process.platform === 'linux'
const supported = linux || process.platform === 'win32'
const executable = (name: string): string => (linux ? name : name + '.exe')
const UNBOUND_HOST = '127.0.0.1'
const unboundDir = (): string => path.join(dataDir(), 'unbound')
const controlSocket = (): string => path.join(unboundDir(), 'control.sock')
const configJsonPath = (): string => path.join(unboundDir(), 'config.json')
const generatedConfigPath = (): string => path.join(unboundDir(), 'unbound.conf')
const logPath = (): string => path.join(unboundDir(), 'unbound.log')
const bootstrapConfigPath = (): string => path.join(unboundDir(), 'unbound-bootstrap.conf')
const bootstrapLogPath = (): string => path.join(unboundDir(), 'unbound-bootstrap.log')

let child: ChildProcess | null = null
let bootstrapChild: ChildProcess | null = null
let lastError: string | null = null
let lastGenerated = ''
let lastBootstrapGenerated = ''
let lastBinaryPath: string | null = null
let startPromise: Promise<void> | null = null
const MIHOMO_MONITOR_PORT = 15455
const mihomoMonitorSecret = randomBytes(24).toString('hex')

export async function getUnboundConfig(): Promise<IUnboundConfig> {
  try {
    const parsed = JSON.parse(
      await fsp.readFile(configJsonPath(), 'utf8')
    ) as Partial<IUnboundConfig>
    return normalizeUnboundConfig(parsed)
  } catch {
    return normalizeUnboundConfig(DEFAULT_UNBOUND_CONFIG)
  }
}

export async function patchUnboundConfig(patch: Partial<IUnboundConfig>): Promise<IUnboundConfig> {
  const next = normalizeUnboundConfig({ ...(await getUnboundConfig()), ...patch })
  await fsp.mkdir(unboundDir(), { recursive: true })
  await fsp.writeFile(configJsonPath(), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}

export function resolveUnboundBinary(): string | null {
  const candidates = [
    process.env.CLASH_PARTY_UNBOUND_BIN,
    path.join(resourcesDir(), 'unbound', executable('unbound')),
    path.join(app.getAppPath(), 'resources', 'unbound', executable('unbound')),
    path.join(app.getAppPath(), '..', 'unbound', executable('unbound'))
  ].filter((p): p is string => Boolean(p))
  for (const candidate of candidates) {
    if (existsSync(candidate)) return path.resolve(candidate)
  }
  return null
}

function resolveCaBundle(binaryPath: string): string | null {
  const candidates = [
    process.env.CLASH_PARTY_UNBOUND_CA,
    ...(linux
      ? [
          '/etc/pki/tls/certs/ca-bundle.crt',
          '/etc/ssl/certs/ca-certificates.crt',
          '/etc/ssl/cert.pem'
        ]
      : []),
    path.join(path.dirname(binaryPath), 'ca-bundle.crt'),
    path.join(resourcesDir(), 'unbound', 'ca-bundle.crt'),
    path.join(app.getAppPath(), 'resources', 'unbound', 'ca-bundle.crt'),
    'C:/bin/msys64/ucrt64/etc/ssl/certs/ca-bundle.crt'
  ].filter((p): p is string => Boolean(p))
  return candidates.find((p) => existsSync(p)) ?? null
}

function dnsSourceUrls(dns: Record<string, unknown> | undefined): string[] {
  const collected = collectDohUpstreams(dns)
  // collectDohUpstreams maps well-known IPs to their TLS host names. Keep the
  // original URLs here so 223.5.5.5 and 223.6.6.6 remain separate nodes.
  if (!dns) return collected
  const raw: string[] = []
  for (const field of ['nameserver', 'proxy-server-nameserver', 'direct-nameserver']) {
    const list = dns[field]
    if (!Array.isArray(list)) continue
    for (const item of list) {
      if (typeof item !== 'string') continue
      const value = item.trim()
      if (value.startsWith('https://')) raw.push(value)
      else if (value.startsWith('tls://')) {
        const host = value.slice('tls://'.length).split('#')[0].replace(/:\d+$/, '')
        if (host) raw.push(`https://${host}/dns-query`)
      }
    }
  }
  return raw.length > 0 ? [...new Set([...raw, ...collected])] : collected
}

async function resolveEndpoints(urls: string[]): Promise<UnboundEndpoint[]> {
  const endpoints: UnboundEndpoint[] = []
  const seen = new Set<string>()
  for (const raw of urls) {
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      continue
    }
    if (url.protocol !== 'https:') continue
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const authName = DOH_AUTHNAME_BY_IP[host] ?? host
    const pathAndQuery = `${url.pathname || '/dns-query'}${url.search}`
    let ips: string[] = []
    if (isIP(host) === 4) ips = [host]
    else {
      try {
        const looked = await import('node:dns/promises').then((m) =>
          m.lookup(host, { family: 4, all: true })
        )
        ips = looked.map((entry) => entry.address)
      } catch (e) {
        lastError = `DoH 上游 ${host} 解析失败: ${e instanceof Error ? e.message : String(e)}`
        continue
      }
    }
    for (const ip of ips.slice(0, 2)) {
      const key = `${ip}#${authName}${pathAndQuery}`
      if (seen.has(key) || isIP(ip) !== 4) continue
      seen.add(key)
      endpoints.push({ ip, authName, path: pathAndQuery })
    }
  }
  return endpoints
}

async function resolveDomainRules(
  domainRules: UnboundDomainRule[]
): Promise<{ rules: UnboundResolvedRule[]; errors: string[] }> {
  const rules: UnboundResolvedRule[] = []
  const errors: string[] = []
  const dnsPromises = await import('node:dns/promises')
  const lookupIPv4 = async (host: string): Promise<string[]> => {
    if (isIP(host) === 6) return [host]
    if (isIP(host) === 4) return [host]
    try {
      const entries = await dnsPromises.lookup(host, { family: 4, all: true })
      return entries.map((entry) => entry.address).slice(0, 2)
    } catch {
      return []
    }
  }
  for (const rule of domainRules) {
    if (!rule.enabled) continue
    const domain = rule.domain
      .trim()
      .toLowerCase()
      .replace(/^(\+\.|\*\.)/, '')
      .replace(/^\.+|\.+$/g, '')
    if (!domain || domain.includes('*') || !/^[a-z0-9][a-z0-9._-]*$/.test(domain)) {
      errors.push(`无效域名规则: ${rule.domain}`)
      continue
    }
    const upstream = rule.upstream.trim()
    try {
      if (/^https:\/\//i.test(upstream)) {
        const endpoints = await resolveEndpoints([upstream])
        if (endpoints.length === 0) {
          errors.push(`${domain} 的 DoH 上游不可用: ${upstream}`)
          continue
        }
        rules.push({
          domain,
          mode: 'https',
          path: endpoints[0].path,
          forwardAddrs: endpoints.map((endpoint) => `${endpoint.ip}#${endpoint.authName}`)
        })
        continue
      }
      if (/^(tls|udp|tcp):\/\//i.test(upstream)) {
        const url = new URL(upstream)
        const mode = url.protocol.replace(':', '').toLowerCase() as 'tls' | 'udp' | 'tcp'
        const host = url.hostname.replace(/^\[|\]$/g, '')
        const port = url.port || (mode === 'tls' ? '853' : '53')
        if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
          errors.push(`${domain} 的端口无效: ${upstream}`)
          continue
        }
        const ips = await lookupIPv4(host)
        if (ips.length === 0) {
          errors.push(`${domain} 的上游主机无法解析: ${upstream}`)
          continue
        }
        if (mode === 'tls') {
          const hashName = url.hash.replace(/^#/, '')
          if (isIP(host)) {
            const authName = hashName || DOH_AUTHNAME_BY_IP[host] || host
            rules.push({
              domain,
              mode,
              forwardAddrs: [`${host}@${port}#${authName}`]
            })
          } else {
            const authName = hashName || host
            rules.push({
              domain,
              mode,
              forwardAddrs: ips.map((ip) => `${ip}@${port}#${authName}`)
            })
          }
        } else {
          rules.push({ domain, mode, forwardAddrs: ips.map((ip) => `${ip}@${port}`) })
        }
        continue
      }
      // Plain DNS: IP, IP@port or IP:port. A bare hostname uses UDP/53.
      let host = upstream
      let port = '53'
      const colonPort = upstream.match(/^([^:#@]+)[:@](\d+)$/)
      if (colonPort) {
        host = colonPort[1]
        port = colonPort[2]
      }
      if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
        errors.push(`${domain} 的端口无效: ${upstream}`)
        continue
      }
      const ips = await lookupIPv4(host)
      if (ips.length === 0) {
        errors.push(`${domain} 的上游 DNS 无效: ${upstream}`)
        continue
      }
      rules.push({ domain, mode: 'udp', forwardAddrs: ips.map((ip) => `${ip}@${port}`) })
    } catch (error) {
      errors.push(
        `${domain} 的上游 DNS 无效: ${upstream}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  return { rules, errors }
}

function resolveRemoteDnsGroup(
  profile: IMihomoConfig,
  requested: string
): { name?: string; error?: string } {
  const groups = Array.isArray(profile['proxy-groups'])
    ? (profile['proxy-groups'] as Array<{ name?: unknown }>)
    : []
  const proxies = Array.isArray(profile.proxies)
    ? (profile.proxies as Array<{ name?: unknown }>)
    : []
  const names = new Set<string>(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS'])
  for (const item of [...groups, ...proxies]) {
    if (typeof item?.name === 'string' && item.name) names.add(item.name)
  }
  const wanted = requested.trim()
  if (wanted) {
    if (names.has(wanted)) return { name: wanted }
    return { error: `远程 DNS 代理出口不存在：${wanted}` }
  }
  const firstGroup = groups.find((item) => {
    if (typeof item?.name !== 'string' || !item.name) return false
    return !['GLOBAL', 'DIRECT', 'REJECT', 'REJECT-DROP', 'PASS'].includes(item.name.toUpperCase())
  })
  if (firstGroup && typeof firstGroup.name === 'string') return { name: firstGroup.name }
  return { error: '找不到可用的代理组作为远程 DNS 出口；请在 Unbound 设置中填写出口代理组名称。' }
}

async function resolveLocalData(
  hosts: Record<string, string | string[]> | undefined
): Promise<UnboundLocalData[]> {
  const records: UnboundLocalData[] = []
  if (!hosts) return records
  const seen = new Set<string>()
  const push = (domain: string, value: string): void => {
    const key = `${domain}|${value}`
    if (seen.has(key)) return
    seen.add(key)
    records.push({ domain, value })
  }
  for (const [domain, rawValues] of Object.entries(hosts)) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(domain)) continue
    const values = Array.isArray(rawValues) ? rawValues : [rawValues]
    for (const initial of values) {
      if (typeof initial !== 'string') continue
      let value = initial.trim()
      if (isIP(value)) {
        push(domain, value)
        continue
      }
      // A subscription can map node.example to a front domain. Follow those
      // aliases here and write the final real addresses into Unbound local-data.
      const visited = new Set<string>()
      for (let depth = 0; depth < 8 && value && !isIP(value); depth++) {
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value) || visited.has(value)) break
        visited.add(value)
        const alias = hosts[value]
        const next = Array.isArray(alias) ? alias[0] : alias
        if (typeof next !== 'string') break
        value = next.trim()
      }
      if (isIP(value)) {
        push(domain, value)
        continue
      }
      try {
        const looked = await import('node:dns/promises').then((m) =>
          m.lookup(value, { all: true, family: 4 })
        )
        for (const entry of looked.slice(0, 4)) push(domain, entry.address)
      } catch {
        // Leave this name to the DoH forwarder's normal recursive resolution.
      }
    }
  }
  return records
}

/**
 * Unbound selects a forward-zone for every name independently. If an
 * excluded (real-IP) name is a CNAME, the target is outside that zone and
 * would otherwise fall back to the Fake-IP forward-zone. Discover the CNAME
 * targets now and add them to the real-IP allow list as well.
 */
async function expandRealDomains(domains: string[]): Promise<string[]> {
  const result = new Set(domains)
  const queue: string[] = []
  for (const raw of domains) {
    if (raw.includes('*') || raw.startsWith('+.')) continue
    const host = raw.trim().toLowerCase().replace(/\.$/, '')
    if (/^[a-z0-9][a-z0-9._-]*$/.test(host)) queue.push(host)
  }
  const dnsPromises = await import('node:dns/promises')
  const visited = new Set<string>()
  let inspected = 0
  while (queue.length > 0 && inspected < 128) {
    const host = queue.shift() as string
    if (visited.has(host)) continue
    visited.add(host)
    inspected++
    try {
      const targets = await dnsPromises.resolveCname(host)
      for (const rawTarget of targets) {
        const target = rawTarget.toLowerCase().replace(/\.$/, '')
        if (!/^[a-z0-9][a-z0-9._-]*$/.test(target)) continue
        if (!result.has(target)) {
          result.add(target)
          queue.push(target)
        }
      }
    } catch {
      // No CNAME (or lookup unavailable): the zone itself is enough.
    }
  }
  return [...result]
}

/**
 * Generate unbound.conf from the Mihomo config that is about to be written,
 * start the sidecar, then rewrite only Mihomo's real-DNS paths to the local
 * forwarder. Mihomo keeps its Fake-IP inbound and routing map unchanged.
 */
export async function applyUnboundToMihomoConfig(profile: IMihomoConfig): Promise<boolean> {
  if (!supported) return false
  const config = await getUnboundConfig()
  if (!config.enabled || !config.applyToMihomo) {
    await stopProcess()
    return false
  }
  const binaryPath = resolveUnboundBinary()
  const caBundle = binaryPath ? resolveCaBundle(binaryPath) : null
  if (!binaryPath || !caBundle) {
    lastError = !binaryPath
      ? '未找到 Unbound 可执行文件。请设置 CLASH_PARTY_UNBOUND_BIN 指向支持 DoH 的 Unbound。'
      : '未找到 ca-bundle.crt，无法验证 DoH TLS 证书。'
    return false
  }
  lastError = null
  const rawDns = profile.dns as unknown as Record<string, unknown> | undefined
  const rawUrls = config.upstreams.length > 0 ? config.upstreams : dnsSourceUrls(rawDns)
  const fromClash = dnsSourceUrls(rawDns)
  const urls = fromClash.length > 0 ? fromClash : rawUrls
  const endpoints = await resolveEndpoints(urls)
  if (endpoints.length === 0) {
    if (!lastError) lastError = '当前 Clash 配置里没有可用的 DoH 上游，且 UI 备用列表为空。'
    return false
  }
  const localData = await resolveLocalData(profile.hosts)
  const realIPMode = config.dnsMode === 'real-ip'
  const remoteDnsViaProxy = config.remoteDnsViaProxy
  let remoteDnsGroup = ''
  if (remoteDnsViaProxy) {
    const selectedGroup = resolveRemoteDnsGroup(profile, config.dnsProxyGroup)
    if (!selectedGroup.name) {
      lastError = selectedGroup.error ?? '无法选择远程 DNS 代理出口'
      return false
    }
    remoteDnsGroup = selectedGroup.name
  }
  const fakeIPMode = !realIPMode && rawDns?.['enhanced-mode'] === 'fake-ip'
  const mihomoListen = String(rawDns?.listen ?? '').trim()
  const fakeIPUpstream =
    (fakeIPMode || remoteDnsViaProxy) && mihomoListen
      ? mihomoListen.replace(/:(\d+)$/, '@$1')
      : undefined
  const filterDomains = Array.isArray(rawDns?.['fake-ip-filter'])
    ? rawDns['fake-ip-filter'].filter((v): v is string => typeof v === 'string')
    : []
  const expandedFilterDomains = fakeIPMode ? await expandRealDomains(filterDomains) : filterDomains
  const realDomains = remoteDnsViaProxy ? [] : expandedFilterDomains
  const { rules: customRules, errors: ruleErrors } = await resolveDomainRules(config.domainRules)
  if (ruleErrors.length > 0) {
    lastError = ruleErrors.join('; ')
    return false
  }
  const generated = buildUnboundConfig({
    port: config.port,
    controlPort: config.controlPort,
    controlSocket: linux ? controlSocket() : undefined,
    logQueries: config.logQueries,
    fakeIPUpstream,
    realDomains,
    path: config.forwardHttpsPath,
    endpoints,
    bootstrapNameservers: [],
    localData,
    caBundle: caBundle.replace(/\\/g, '/'),
    connectTimeoutMs: config.connectTimeoutMs,
    idleTimeoutMs: config.idleTimeoutMs,
    cacheMinTtl: config.cacheMinTtl,
    cacheMaxTtl: Math.max(config.cacheMinTtl, config.cacheMaxTtl),
    cacheNegativeTtl: config.cacheNegativeTtl,
    msgCacheSizeMb: config.msgCacheSizeMb,
    rrsetCacheSizeMb: config.rrsetCacheSizeMb,
    prefetch: config.prefetch,
    verbosity: config.verbosity,
    customRules,
    nativeConfig: config.nativeConfig
  })
  // In Fake-IP mode the front resolver forwards to Mihomo. Give Mihomo
  // a separate real resolver so its outbound lookups cannot loop back.
  const separateResolver = linux && Boolean(fakeIPUpstream) && !remoteDnsViaProxy
  const bootstrapGenerated =
    remoteDnsViaProxy || separateResolver
      ? buildUnboundConfig({
          port: config.bootstrapPort,
          logQueries: false,
          path: config.forwardHttpsPath,
          endpoints,
          bootstrapNameservers: [],
          localData,
          caBundle: caBundle.replace(/\\/g, '/'),
          connectTimeoutMs: config.connectTimeoutMs,
          idleTimeoutMs: config.idleTimeoutMs,
          customRules: separateResolver ? customRules : undefined,
          verbosity: 0
        })
      : ''
  await fsp.mkdir(unboundDir(), { recursive: true })
  const checkconf = path.join(path.dirname(binaryPath), executable('unbound-checkconf'))
  if (linux && !existsSync(checkconf)) {
    lastError = '缺少 unbound-checkconf，保留原 DNS 配置'
    return false
  }
  if (existsSync(checkconf)) {
    const candidatePath = `${generatedConfigPath()}.candidate`
    await fsp.writeFile(candidatePath, generated, 'utf8')
    try {
      await execFileAsync(checkconf, [candidatePath], {
        timeout: 5000,
        windowsHide: true,
        env: {
          ...process.env,
          PATH: `${path.dirname(binaryPath)}${path.delimiter}${process.env.PATH ?? ''}`
        }
      })
    } catch (error) {
      const failure = error as { stderr?: string; message?: string }
      const raw = (failure.stderr || failure.message || String(error)).trim()
      lastError = `Unbound 配置校验失败: ${raw.split(/\r?\n/).slice(-5).join(' ')}`
      await fsp.rm(candidatePath, { force: true }).catch(() => {})
      return false
    }
    await fsp.rm(candidatePath, { force: true }).catch(() => {})
    lastError = null
  }
  if (bootstrapGenerated) {
    const bootstrapCandidate = `${bootstrapConfigPath()}.candidate`
    await fsp.writeFile(bootstrapCandidate, bootstrapGenerated, 'utf8')
    if (existsSync(checkconf)) {
      try {
        await execFileAsync(checkconf, [bootstrapCandidate], {
          timeout: 5000,
          windowsHide: true,
          env: {
            ...process.env,
            PATH: `${path.dirname(binaryPath)}${path.delimiter}${process.env.PATH ?? ''}`
          }
        })
      } catch (error) {
        const failure = error as { stderr?: string; message?: string }
        const raw = (failure.stderr || failure.message || String(error)).trim()
        lastError = `Unbound Bootstrap 配置校验失败: ${raw.split(/\r?\n/).slice(-5).join(' ')}`
        await fsp.rm(bootstrapCandidate, { force: true }).catch(() => {})
        return false
      }
    }
    await fsp.writeFile(bootstrapConfigPath(), bootstrapGenerated, 'utf8')
    await fsp.rm(bootstrapCandidate, { force: true }).catch(() => {})
  } else {
    await fsp.rm(bootstrapConfigPath(), { force: true }).catch(() => {})
  }
  await fsp.writeFile(generatedConfigPath(), generated, 'utf8')
  lastBinaryPath = binaryPath

  await ensureUnboundRunning(binaryPath, generated, bootstrapGenerated)
  if (!child || (bootstrapGenerated && !bootstrapChild)) {
    await stopProcess()
    lastError ||= 'Unbound 启动失败，保留原 DNS 配置'
    return false
  }
  const dns = profile.dns as IMihomoDNSConfig & Record<string, unknown>
  const localDns = `udp://${UNBOUND_HOST}:${separateResolver ? config.bootstrapPort : config.port}`
  dns.enable = true
  if (realIPMode) {
    // Real-IP mode: Unbound resolves every ordinary domain through DoH and
    // Mihomo uses redir-host mapping instead of issuing synthetic addresses.
    dns['enhanced-mode'] = 'redir-host'
  }
  if (remoteDnsViaProxy) {
    // Remote real-IP mode: ordinary DNS is resolved by Mihomo through the
    // selected proxy exit. Proxy-node hostnames use a separate bootstrap
    // Unbound instance on a dedicated loopback port to avoid a resolution
    // cycle. DIRECT destinations keep using that local bootstrap resolver.
    const suffix = `#${encodeURIComponent(remoteDnsGroup)}`
    const remoteNameservers = [
      ...new Set(
        endpoints.map((endpoint) => `https://${endpoint.authName}${endpoint.path}${suffix}`)
      )
    ]
    const bootstrapDns = `udp://${UNBOUND_HOST}:${config.bootstrapPort}`
    dns.nameserver = remoteNameservers
    dns['proxy-server-nameserver'] = [bootstrapDns]
    dns['direct-nameserver'] = [bootstrapDns]
    if (fakeIPMode && rawDns?.['fake-ip-filter-mode'] !== 'whitelist') {
      // Mihomo must also skip Fake-IP for CNAME targets of fake-ip-filter
      // names, otherwise the target would be assigned a Fake-IP even though
      // its source name is excluded. Its resolver now uses the remote DoH
      // nameserver above, so these real replies also leave through the proxy.
      const existing = Array.isArray(dns['fake-ip-filter'])
        ? (dns['fake-ip-filter'] as unknown[]).filter((v): v is string => typeof v === 'string')
        : []
      dns['fake-ip-filter'] = [...new Set([...existing, ...expandedFilterDomains])]
    }
  } else {
    dns.nameserver = [localDns]
    dns['proxy-server-nameserver'] = [localDns]
    dns['direct-nameserver'] = [localDns]
  }
  dns.fallback = []
  dns['respect-rules'] = false
  delete dns['default-nameserver']
  delete dns['nameserver-policy']
  delete dns['proxy-server-nameserver-policy']
  delete profile.hosts

  // Dedicated loopback controller used by the Party monitor panels. The
  // renderer never receives the secret; main process queries it and returns
  // only the aggregated snapshot.
  profile['external-controller'] = `${UNBOUND_HOST}:${MIHOMO_MONITOR_PORT}`
  profile.secret = mihomoMonitorSecret

  return true
}

function stopChildProcess(current: ChildProcess | null): Promise<void> {
  if (!current || current.exitCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        current.kill()
      } catch {
        // already gone
      }
      resolve()
    }, 2500)
    current.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    try {
      current.kill()
    } catch {
      clearTimeout(timer)
      resolve()
    }
  })
}

async function stopProcess(): Promise<void> {
  const current = child
  child = null
  const bootstrap = bootstrapChild
  bootstrapChild = null
  await Promise.all([stopChildProcess(current), stopChildProcess(bootstrap)])
}

async function ensureUnboundRunning(
  binaryPath: string,
  generated: string,
  bootstrapGenerated = ''
): Promise<void> {
  if (
    lastGenerated !== generated ||
    lastBootstrapGenerated !== bootstrapGenerated ||
    (bootstrapGenerated && !bootstrapChild) ||
    (!child && bootstrapChild)
  ) {
    await stopProcess()
  }
  lastGenerated = generated
  lastBootstrapGenerated = bootstrapGenerated
  if (child && child.exitCode === null) return
  if (!supported) return
  if (startPromise) return startPromise
  startPromise = (async (): Promise<void> => {
    mkdirSync(unboundDir(), { recursive: true })
    try {
      writeFileSync(logPath(), '')
    } catch {
      // A logfile is diagnostic only.
    }
    // GNOME can move Electron into a separate systemd scope. Have Linux
    // terminate both resolvers even when the parent exits without will-quit.
    const spawnResolver = (file: string): ChildProcess => {
      const guard = linux && existsSync('/usr/bin/setpriv')
      const args = ['-d', '-c', file]
      return spawn(
        guard ? '/usr/bin/setpriv' : binaryPath,
        guard ? ['--pdeathsig', 'TERM', '--', binaryPath, ...args] : args,
        {
          cwd: path.dirname(binaryPath),
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            PATH: `${path.dirname(binaryPath)}${path.delimiter}${process.env.PATH ?? ''}`
          }
        }
      )
    }
    const proc = spawnResolver(generatedConfigPath())
    child = proc
    const appendLog = (chunk: Buffer): void => {
      try {
        appendFileSync(logPath(), chunk)
      } catch {
        // ignore
      }
    }
    proc.stdout?.on('data', appendLog)
    proc.stderr?.on('data', appendLog)
    proc.once('error', (error) => {
      lastError = error.message
      if (child === proc) child = null
    })
    proc.once('exit', (code) => {
      if (child === proc) child = null
      if (code !== 0 && code !== null) lastError = `Unbound 退出，代码 ${code}`
    })
    if (bootstrapGenerated && (!bootstrapChild || bootstrapChild.exitCode !== null)) {
      try {
        writeFileSync(bootstrapLogPath(), '')
      } catch {
        // A logfile is diagnostic only.
      }
      const boot = spawnResolver(bootstrapConfigPath())
      bootstrapChild = boot
      const appendBootstrapLog = (chunk: Buffer): void => {
        try {
          appendFileSync(bootstrapLogPath(), chunk)
        } catch {
          // ignore
        }
      }
      boot.stdout?.on('data', appendBootstrapLog)
      boot.stderr?.on('data', appendBootstrapLog)
      boot.once('error', (error) => {
        lastError = `Unbound Bootstrap 启动失败: ${error.message}`
        if (bootstrapChild === boot) bootstrapChild = null
      })
      boot.once('exit', (code) => {
        if (bootstrapChild === boot) bootstrapChild = null
        if (code !== 0 && code !== null) lastError = `Unbound Bootstrap 退出，代码 ${code}`
      })
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 350))
    if (child === proc && proc.exitCode !== null) {
      const err = readLogTail()
      if (err) lastError = err
    }
  })()
  try {
    await startPromise
  } finally {
    startPromise = null
  }
}

function readLogTail(): string {
  try {
    const text = readFileSync(logPath(), 'utf8')
    return text.slice(-4000)
  } catch {
    return ''
  }
}

export async function startUnbound(): Promise<void> {
  const binaryPath = resolveUnboundBinary()
  if (!binaryPath) {
    lastError = '未找到 Unbound 可执行文件。'
    return
  }
  lastBinaryPath = binaryPath
  if (!existsSync(generatedConfigPath())) {
    lastError = '尚无生成的配置。请先启用 Unbound 并重新加载核心。'
    return
  }
  const generated = await fsp.readFile(generatedConfigPath(), 'utf8')
  const config = await getUnboundConfig()
  let bootstrapGenerated = ''
  if (config.remoteDnsViaProxy || (linux && existsSync(bootstrapConfigPath()))) {
    try {
      bootstrapGenerated = await fsp.readFile(bootstrapConfigPath(), 'utf8')
    } catch {
      bootstrapGenerated = ''
    }
  }
  await ensureUnboundRunning(binaryPath, generated, bootstrapGenerated)
}

export async function stopUnbound(): Promise<void> {
  await stopProcess()
}

export async function restartUnbound(): Promise<void> {
  await stopProcess()
  await startUnbound()
}

export async function getUnboundStatus(): Promise<IUnboundStatus> {
  const binaryPath = resolveUnboundBinary() ?? lastBinaryPath
  return {
    platform: process.platform,
    supported,
    binaryPath,
    configPath: generatedConfigPath(),
    running: Boolean(child && child.exitCode === null),
    pid: child && child.exitCode === null ? (child.pid ?? null) : null,
    bootstrapRunning: Boolean(bootstrapChild && bootstrapChild.exitCode === null),
    bootstrapPid:
      bootstrapChild && bootstrapChild.exitCode === null ? (bootstrapChild.pid ?? null) : null,
    lastError,
    logTail: readLogTail()
  }
}

export async function getUnboundGeneratedConfig(): Promise<string> {
  try {
    return await fsp.readFile(generatedConfigPath(), 'utf8')
  } catch {
    return ''
  }
}

const execFileAsync = promisify(execFile)

/** Query Unbound's built-in local control interface for live counters. */
export async function getUnboundStats(): Promise<Record<string, string>> {
  const config = await getUnboundConfig()
  const binaryPath = resolveUnboundBinary()
  if (!binaryPath) return {}
  const control = path.join(path.dirname(binaryPath), executable('unbound-control'))
  if (!existsSync(control)) return {}
  try {
    const { stdout } = await execFileAsync(
      control,
      [
        '-c',
        generatedConfigPath(),
        '-s',
        linux ? controlSocket() : `${UNBOUND_HOST}@${config.controlPort}`,
        'stats_noreset'
      ],
      {
        timeout: 4000,
        windowsHide: true,
        env: {
          ...process.env,
          PATH: `${path.dirname(binaryPath)}${path.delimiter}${process.env.PATH ?? ''}`
        }
      }
    )
    const stats: Record<string, string> = {}
    for (const line of stdout.split(/\r?\n/)) {
      const index = line.indexOf('=')
      if (index > 0) stats[line.slice(0, index)] = line.slice(index + 1).trim()
    }
    return stats
  } catch {
    return {}
  }
}

/** Tail structured Unbound query/reply lines captured from its stderr log. */
export async function getUnboundQueryLog(limit = 200): Promise<string[]> {
  let text = ''
  try {
    text = readFileSync(logPath(), 'utf8').slice(-500000)
  } catch {
    return []
  }
  return text
    .split(/\r?\n/)
    .filter(
      (line) =>
        /query:|reply:/.test(line) ||
        / info: \S+ \S+\. (A|AAAA|CNAME|HTTPS|SVCB|TXT|MX|NS|SOA|PTR) IN /.test(line)
    )
    .slice(-Math.max(1, Math.min(limit, 1000)))
}

export interface IMihomoMonitorSnapshot {
  online: boolean
  connections: number
  uploadTotal: number
  downloadTotal: number
  memoryInuse: number
  activeChains: Array<{
    host: string
    sniffHost: string
    process: string
    processPath: string
    sourceIP: string
    sourcePort: string
    chains: string[]
    upload: number
    download: number
  }>
}

/** Read Mihomo's existing controller metrics for the unified monitor page. */
export async function getMihomoMonitorStats(): Promise<IMihomoMonitorSnapshot> {
  const empty: IMihomoMonitorSnapshot = {
    online: false,
    connections: 0,
    uploadTotal: 0,
    downloadTotal: 0,
    memoryInuse: 0,
    activeChains: []
  }
  try {
    const headers = { Authorization: `Bearer ${mihomoMonitorSecret}` }
    // /connections is a one-shot JSON snapshot. /memory is a long-lived
    // streaming endpoint on this Mihomo build, so awaiting its JSON body
    // would keep the whole monitor snapshot pending forever.
    const connectionsRes = await fetch(
      `http://${UNBOUND_HOST}:${MIHOMO_MONITOR_PORT}/connections`,
      {
        headers,
        signal: AbortSignal.timeout(3000)
      }
    )
    if (!connectionsRes.ok) return empty
    const body = (await connectionsRes.json()) as {
      downloadTotal?: number
      uploadTotal?: number
      connections?: Array<{
        metadata?: {
          host?: string
          sniffHost?: string
          destinationIP?: string
          process?: string
          processPath?: string
          sourceIP?: string
          sourcePort?: string
        }
        chains?: string[]
        download?: number
        upload?: number
      }>
    }
    const connections = body.connections ?? []
    return {
      online: true,
      connections: connections.length,
      uploadTotal: body.uploadTotal ?? 0,
      downloadTotal: body.downloadTotal ?? 0,
      memoryInuse: 0,
      activeChains: connections.slice(0, 500).map((item) => ({
        host: item.metadata?.host ?? item.metadata?.sniffHost ?? item.metadata?.destinationIP ?? '',
        sniffHost: item.metadata?.sniffHost ?? '',
        process: item.metadata?.process ?? '',
        processPath: item.metadata?.processPath ?? '',
        sourceIP: item.metadata?.sourceIP ?? '',
        sourcePort: item.metadata?.sourcePort ?? '',
        chains: item.chains ?? [],
        upload: item.upload ?? 0,
        download: item.download ?? 0
      }))
    }
  } catch {
    return empty
  }
}

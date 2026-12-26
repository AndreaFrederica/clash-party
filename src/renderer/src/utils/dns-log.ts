import type { IUnboundConfig } from '../../../shared/unbound'

export interface DnsRecord {
  timestamp: number | null
  client: string
  domain: string
  qtype: string
  rcode: string
  latencyMs: number | null
}

interface ForwardZoneView {
  name: string
  addrs: string[]
  https: boolean
  tls: boolean
}

const authLabel = (authName: string): string => {
  if (authName === 'dns.alidns.com') return 'AliDNS'
  if (authName === 'doh.pub' || authName === 'dot.pub') return 'DNSPod'
  if (authName === 'dns.google') return 'Google DNS'
  if (authName === 'cloudflare-dns.com') return 'Cloudflare DNS'
  if (authName === 'dns.quad9.net') return 'Quad9'
  return authName
}

const formatZoneUpstream = (zone: ForwardZoneView, config: IUnboundConfig): string => {
  if (zone.addrs.length === 1 && /^127\.0\.0\.1@\d+$/.test(zone.addrs[0])) {
    if (config.remoteDnsViaProxy) {
      const via = config.dnsProxyGroup ? ` (${config.dnsProxyGroup})` : ''
      return config.dnsMode === 'real-ip'
        ? `Mihomo 远程代理 DNS${via}`
        : `Mihomo DNS${via}（Fake-IP 本地 / 真实解析经远程代理）`
    }
    return 'Mihomo Fake-IP'
  }
  const labels = zone.addrs.map((address) => {
    const [ipAndPort, authName] = address.split('#')
    const ip = ipAndPort.replace(/@\d+$/, '')
    const label = authName ? authLabel(authName) : 'DNS'
    return `${label} (${ip})`
  })
  const suffix = zone.https ? ' DoH' : zone.tls ? ' DoT' : ' UDP'
  return [...new Set(labels)].join(' / ') + suffix
}

/**
 * Build a rule-derived upstream label for each log record. Unbound's reply log
 * does not contain the selected upstream address, so this describes the most
 * specific configured forward-zone / custom rule used for that domain.
 */
export function createDnsUpstreamResolver(
  generatedConfig: string,
  config: IUnboundConfig
): (record: DnsRecord) => string {
  const zones: ForwardZoneView[] = []
  const localDomains = new Set<string>()
  let current: ForwardZoneView | null = null
  for (const line of generatedConfig.split(/\r?\n/)) {
    const trimmed = line.trim()
    const indented = /^\s/.test(line)
    if (trimmed === 'forward-zone:') {
      current = { name: '', addrs: [], https: false, tls: false }
      zones.push(current)
      continue
    }
    if (!indented && trimmed) current = null
    if (!current || !indented) continue
    if (trimmed.startsWith('name:')) {
      current.name = trimmed.slice('name:'.length).trim().replace(/^"|"$/g, '').replace(/\.$/, '')
    } else if (trimmed.startsWith('forward-addr:')) {
      current.addrs.push(trimmed.slice('forward-addr:'.length).trim())
    } else if (trimmed === 'forward-https-upstream: yes') {
      current.https = true
    } else if (trimmed === 'forward-tls-upstream: yes') {
      current.tls = true
    }
  }
  for (const line of generatedConfig.split(/\r?\n/)) {
    const dataMatch = line.match(/^\s*local-data:\s*"([^\s]+)\s/)
    if (dataMatch) localDomains.add(dataMatch[1].toLowerCase().replace(/\.$/, ''))
    const staticMatch = line.match(/^\s*local-zone:\s*"([^\s]+)"\s+static\b/)
    if (staticMatch) localDomains.add(staticMatch[1].toLowerCase().replace(/\.$/, ''))
  }
  const rules = config.domainRules
    .filter((rule) => rule.enabled)
    .map((rule) => ({
      ...rule,
      domain: rule.domain
        .trim()
        .toLowerCase()
        .replace(/^(\+\.|\*\.)/, '')
        .replace(/^\.+|\.+$/g, '')
    }))
    .filter((rule) => rule.domain)
    .sort((a, b) => b.domain.length - a.domain.length)
  zones.sort((a, b) => b.name.length - a.name.length)

  return (record: DnsRecord): string => {
    const domain = record.domain.toLowerCase().replace(/\.$/, '')
    if (localDomains.has(domain)) return '本地 local-data'
    const rule = rules.find((item) => domain === item.domain || domain.endsWith(`.${item.domain}`))
    if (rule) return `规则 → ${rule.upstream}`
    const zone = zones.find(
      (item) => item.name === '' || domain === item.name || domain.endsWith(`.${item.name}`)
    )
    return zone ? formatZoneUpstream(zone, config) : '未知'
  }
}

/**
 * Parse Unbound's log-replies lines, for example:
 * [1798146164] ... info: 127.0.0.1 example.com. A IN NOERROR 0.012345 1 70
 */
export function parseUnboundDnsRecords(lines: string[]): DnsRecord[] {
  const records: DnsRecord[] = []
  for (const line of lines) {
    const match = line.match(
      / info: (\S+) (\S+) (A|AAAA|CNAME|HTTPS|SVCB|TXT|MX|NS|SOA|PTR|ANY) IN (\S+)(?: ([0-9.]+))?/
    )
    if (!match) continue
    const timestampMatch = line.match(/^\[(\d+)\]/)
    records.push({
      timestamp: timestampMatch ? Number(timestampMatch[1]) : null,
      client: match[1],
      domain: match[2].replace(/\.$/, ''),
      qtype: match[3],
      rcode: match[4],
      latencyMs: match[5] ? Number(match[5]) * 1000 : null
    })
  }
  return records
}

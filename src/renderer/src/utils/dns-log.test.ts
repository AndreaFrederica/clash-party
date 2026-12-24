import { describe, expect, it } from 'vitest'
import { normalizeUnboundConfig } from '../../../shared/unbound'
import { createDnsUpstreamResolver, parseUnboundDnsRecords } from './dns-log'

describe('DNS record attribution', () => {
  it('parses Unbound reply lines including timestamp and latency', () => {
    const records = parseUnboundDnsRecords([
      '[1798146164] C:\\unbound.exe[1:0] info: 127.0.0.1 example.com. A IN NOERROR 0.012345 1 61',
      '[1798146165] C:\\unbound.exe[1:0] info: 127.0.0.1 Node.Example.com. AAAA IN NXDOMAIN 0.000000 0 61'
    ])
    expect(records).toHaveLength(2)
    expect(records[0]).toMatchObject({
      timestamp: 1798146164,
      domain: 'example.com',
      qtype: 'A',
      rcode: 'NOERROR',
      latencyMs: 12.345
    })
    expect(records[1]).toMatchObject({ domain: 'Node.Example.com', rcode: 'NXDOMAIN' })
  })

  it('selects longest custom rule, local data, specific real zone and default Fake-IP route', () => {
    const generated = [
      'server:',
      '  local-data: "node.example.com. 60 IN A 203.0.113.8"',
      'forward-zone:',
      '  name: "."',
      '  forward-addr: 127.0.0.1@7874',
      'forward-zone:',
      '  name: "time.apple.com."',
      '  forward-https-upstream: yes',
      '  forward-https-path: "/dns-query"',
      '  forward-addr: 223.5.5.5#dns.alidns.com',
      '  forward-addr: 223.6.6.6#dns.alidns.com',
      'remote-control:',
      '  control-enable: yes'
    ].join('\n')
    const config = normalizeUnboundConfig({
      domainRules: [
        { id: 'r1', domain: 'example.com', upstream: '223.5.5.5', enabled: true },
        {
          id: 'r2',
          domain: 'http.example.com',
          upstream: 'https://dns.google/dns-query',
          enabled: true
        }
      ]
    })
    const resolve = createDnsUpstreamResolver(generated, config)
    const record = (domain: string) => ({
      timestamp: 1,
      client: '127.0.0.1',
      domain,
      qtype: 'A',
      rcode: 'NOERROR',
      latencyMs: 1
    })
    expect(resolve(record('www.http.example.com'))).toContain('https://dns.google/dns-query')
    expect(resolve(record('other.example.com'))).toBe('规则 → 223.5.5.5')
    expect(resolve(record('node.example.com'))).toBe('本地 local-data')
    expect(resolve(record('time.apple.com'))).toContain('AliDNS (223.5.5.5)')
    expect(resolve(record('other.test'))).toBe('Mihomo Fake-IP')
  })
})
